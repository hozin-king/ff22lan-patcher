'use strict';

const eventsConfig = require('../../config/events.json');
const {
  resolveRankSeason,
  normalizeAccountRank,
  todayUtcKey,
  BR_RANK_TIERS,
  computeRankFromPoints,
  ensureAccountRankSeason
} = require('../db/rank');
const { MAX_LEVEL, minExpForLevel, levelForExp, ensureProgressiveLevel } = require('../db/level');
const player = require('../db/player');
const accountsDb = require('../db/accounts');
const {
  itemCount,
  removeItem,
  grantRewards,
  withAccountLock,
  pushSystemMail,
  publishWalletUpdate,
  publishBackpackItems,
  publishPlayerUpdated
} = require('../handlers/_economy');
const { AVATAR_SPECS, BLOCKED_AVATARS, ensureAvatarProfile } = require('../db/avatars');
const { syncAllLinkedAvatarSkillSlots } = require('../handlers/_avatarSkills');
const { normalizeAccountLoadout } = require('../handlers/_skillLoadout');

const STATE_ONGOING = 0;
const STATE_REACHED = 1;
const STATE_CLAIMED = 2;

const ACT_BY_ID = new Map(
  (eventsConfig.activities || []).map((a) => [Number(a.activity_id), a])
);

function isoWeekKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/**
 * Weekend Booyah Boost runs every Friday 00:00 -> Sunday 23:59 UTC
 * (5 = Fri, 6 = Sat, 0 = Sun). Supports FF_WEEKEND_BOOST=1 override for testing.
 */
function isWeekendBoost(nowMs = Date.now()) {
  if (process.env.FF_WEEKEND_BOOST === '1') return true;
  if (process.env.FF_WEEKEND_BOOST === '0') return false;
  const dow = new Date(nowMs).getUTCDay();
  return dow === 5 || dow === 6 || dow === 0;
}

/**
 * Monthly Discount Shop calendar window:
 * Days 1..14 -> Lucky Wheel; Days 15..end of month -> Mystery Shop.
 * Supports FF_EVENT_WINDOW=lucky_wheel|mystery_shop|all for testing.
 */
function getActiveDiscountWindow(nowMs = Date.now()) {
  const override = String(process.env.FF_EVENT_WINDOW || '').toLowerCase();
  if (override === 'all') return { luckyWheelOpen: true, mysteryShopOpen: true, label: 'Lucky Wheel & Mystery Shop' };
  if (override === 'lucky_wheel') return { luckyWheelOpen: true, mysteryShopOpen: false, label: 'Lucky Wheel' };
  if (override === 'mystery_shop') return { luckyWheelOpen: false, mysteryShopOpen: true, label: 'Mystery Shop' };
  const dom = new Date(nowMs).getUTCDate();
  const luckyWheelOpen = dom <= 14;
  const mysteryShopOpen = dom >= 15;
  return {
    luckyWheelOpen,
    mysteryShopOpen,
    label: luckyWheelOpen ? 'Lucky Wheel (Days 1-14)' : 'Mystery Shop (Days 15-31)'
  };
}

function resolveMonthlyEventTheme(nowMs = Date.now()) {
  const themes = Array.isArray(eventsConfig.monthlyThemes) ? eventsConfig.monthlyThemes : [];
  if (!themes.length) return { code: 'DEFAULT', name: 'Festival', backpackId: 904000028, boardId: 905000012, crateId: 407202504, gunId: 907102001 };
  const monthIdx = new Date(nowMs).getUTCMonth(); // 0=Jan..11=Dec
  // Dec -> index 0, Jan -> 1, ..., Nov -> 11
  const mappedIdx = (monthIdx + 1) % themes.length;
  return themes[mappedIdx];
}

function resolveActivityAwards(act, nowMs = Date.now()) {
  const theme = resolveMonthlyEventTheme(nowMs);
  return (act.awards || []).map((aw, idx) => {
    const resolvedId = idx === 0 && act.themeSlot && theme[act.themeSlot]
      ? Number(theme[act.themeSlot])
      : Number(aw.award_id || 0);
    return {
      award_type: Number(aw.award_type || 1),
      award_id: resolvedId,
      award_num: Number(aw.award_num || 1),
      award_max_num: Number(aw.award_num || 1),
      award_expire_time: 0
    };
  });
}

function emptyCycleCounters() {
  return {
    login: 1,
    matches: 0,
    ranked_matches: 0,
    squad_matches: 0,
    squad_wins: 0,
    kills: 0,
    wins: 0,
    damage: 0,
    lottery: 0
  };
}

function emptyLifetimeCounters() {
  return {
    matches: 0,
    wins: 0,
    kills: 0,
    damage: 0,
    squad_matches: 0,
    squad_wins: 0,
    max_single_kills: 0,
    max_single_damage: 0
  };
}

/**
 * Normalize and roll over daily, weekly, seasonal, weekend, and lifetime Event progress on `account`.
 */
function ensureEventState(account, nowMs = Date.now()) {
  if (!account) return null;
  const dayKey = todayUtcKey(nowMs);
  const weekKey = isoWeekKey(nowMs);
  const season = resolveRankSeason(nowMs);
  const weekend = isWeekendBoost(nowMs);

  if (!account.events || typeof account.events !== 'object') {
    account.events = {};
  }
  const ev = account.events;
  let changed = false;

  if (ev.daily_key !== dayKey) {
    ev.daily_key = dayKey;
    ev.daily_counters = { ...emptyCycleCounters(), weekend_login: weekend ? 1 : 0 };
    ev.daily_claimed = {};
    ev.weekend_shield_used = 0;
    changed = true;
  } else {
    ev.daily_counters = { ...emptyCycleCounters(), ...(ev.daily_counters || {}) };
    ev.daily_counters.login = Math.max(1, Number(ev.daily_counters.login || 1));
    if (weekend && !ev.daily_counters.weekend_login) {
      ev.daily_counters.weekend_login = 1;
      changed = true;
    }
    ev.daily_claimed = ev.daily_claimed && typeof ev.daily_claimed === 'object' ? ev.daily_claimed : {};
    ev.weekend_shield_used = Math.max(0, Math.trunc(Number(ev.weekend_shield_used || 0)));
  }

  if (ev.weekly_key !== weekKey) {
    ev.weekly_key = weekKey;
    ev.weekly_counters = { ...emptyCycleCounters(), weekend_login: weekend ? 1 : 0 };
    ev.weekly_claimed = {};
    changed = true;
  } else {
    ev.weekly_counters = { ...emptyCycleCounters(), ...(ev.weekly_counters || {}) };
    if (weekend && !ev.weekly_counters.weekend_login) {
      ev.weekly_counters.weekend_login = 1;
      changed = true;
    }
    ev.weekly_claimed = ev.weekly_claimed && typeof ev.weekly_claimed === 'object' ? ev.weekly_claimed : {};
  }

  if (ev.rank_season_key !== season.seasonKey) {
    ev.rank_season_key = season.seasonKey;
    ev.rank_claimed = {};
    ev.season_exchange_counts = {};
    changed = true;
  } else {
    ev.rank_claimed = ev.rank_claimed && typeof ev.rank_claimed === 'object' ? ev.rank_claimed : {};
    ev.season_exchange_counts = ev.season_exchange_counts && typeof ev.season_exchange_counts === 'object'
      ? ev.season_exchange_counts
      : {};
  }

  ev.lifetime_counters = { ...emptyLifetimeCounters(), ...(ev.lifetime_counters || {}) };
  ev.lifetime_claimed = ev.lifetime_claimed && typeof ev.lifetime_claimed === 'object' ? ev.lifetime_claimed : {};

  return { ev, changed, season, weekend };
}

function recordMatchProgress(account, stats = {}, nowMs = Date.now()) {
  if (!account) return false;
  const { ev } = ensureEventState(account, nowMs);
  const kills = Math.max(0, Math.trunc(Number(stats.kills || 0)));
  const damage = Math.max(0, Math.trunc(Number(stats.damage || 0)));
  const wins = stats.win ? 1 : 0;
  const ranked = stats.isRanked ? 1 : 0;
  const squad = stats.isSquad ? 1 : 0;
  const squadWin = squad && wins ? 1 : 0;

  for (const bag of [ev.daily_counters, ev.weekly_counters]) {
    bag.matches = (bag.matches | 0) + 1;
    bag.ranked_matches = (bag.ranked_matches | 0) + ranked;
    bag.squad_matches = (bag.squad_matches | 0) + squad;
    bag.squad_wins = (bag.squad_wins | 0) + squadWin;
    bag.kills = (bag.kills | 0) + kills;
    bag.wins = (bag.wins | 0) + wins;
    bag.damage = (bag.damage | 0) + damage;
  }

  const lt = ev.lifetime_counters;
  lt.matches = (lt.matches | 0) + 1;
  lt.wins = (lt.wins | 0) + wins;
  lt.kills = (lt.kills | 0) + kills;
  lt.damage = (lt.damage | 0) + damage;
  lt.squad_matches = (lt.squad_matches | 0) + squad;
  lt.squad_wins = (lt.squad_wins | 0) + squadWin;
  if (kills > (lt.max_single_kills | 0)) lt.max_single_kills = kills;
  if (damage > (lt.max_single_damage | 0)) lt.max_single_damage = damage;

  return true;
}

function recordLotterySpin(account, count = 1, nowMs = Date.now()) {
  if (!account) return false;
  const { ev } = ensureEventState(account, nowMs);
  const add = Math.max(1, Math.trunc(Number(count || 1)));
  ev.daily_counters.lottery = (ev.daily_counters.lottery | 0) + add;
  ev.weekly_counters.lottery = (ev.weekly_counters.lottery | 0) + add;
  return true;
}

function computeCollectionCounts(account) {
  const items = (account && account.backpack && Array.isArray(account.backpack.items))
    ? account.backpack.items
    : [];
  const bundles = new Set();
  const emotes = new Set();
  const gunSkins = new Set();
  const backpacks = new Set();
  const skyboards = new Set();

  for (const it of items) {
    const id = Number(it && it.id);
    if (!id) continue;
    if (id >= 710000000 && id < 720000000) bundles.add(id);
    else if (id >= 909000000 && id < 910000000) emotes.add(id);
    else if (id >= 907100000 && id < 908000000) gunSkins.add(id);
    else if (id >= 904000000 && id < 905000000) backpacks.add(id);
    else if (id >= 905000000 && id < 907000000) skyboards.add(id);
  }

  return {
    owned_bundles: bundles.size,
    owned_emotes: emotes.size,
    owned_gun_skins: gunSkins.size,
    owned_backpacks: backpacks.size,
    owned_skyboards: skyboards.size
  };
}

function getClaimMapAndProgress(account, ev, act, nowMs) {
  if (!act) return { data: 0, state: STATE_ONGOING };

  if (act.activity_type === 2) {
    const map = act.cycle === 'weekly'
      ? (ev.weekly_claimed || {})
      : (ev.season_exchange_counts || {});
    const count = Math.max(0, Math.trunc(Number(map[String(act.activity_id)] || 0)));
    const limit = Math.max(1, Math.trunc(Number(act.cdt_value || 1)));
    return {
      data: count,
      state: count >= limit ? STATE_CLAIMED : STATE_ONGOING
    };
  }

  if (act.cycle === 'announce') {
    return { data: 1, state: STATE_CLAIMED };
  }

  let claimed = false;
  let progress = 0;

  if (act.cycle === 'daily') {
    claimed = !!ev.daily_claimed[String(act.activity_id)];
    progress = Math.max(0, Math.trunc(Number(ev.daily_counters[act.metric] || 0)));
  } else if (act.cycle === 'weekend') {
    claimed = !!ev.weekly_claimed[String(act.activity_id)];
    progress = isWeekendBoost(nowMs) ? Math.max(0, Math.trunc(Number(ev.weekly_counters.weekend_login || 1))) : 0;
  } else if (act.cycle === 'weekly') {
    claimed = !!ev.weekly_claimed[String(act.activity_id)];
    progress = Math.max(0, Math.trunc(Number(ev.weekly_counters[act.metric] || 0)));
  } else if (act.cycle === 'season') {
    claimed = !!ev.rank_claimed[String(act.activity_id)];
    const nr = normalizeAccountRank(account, nowMs);
    progress = act.metric === 'season_max_rank' ? nr.maxRank : nr.rank;
  } else if (act.cycle === 'lifetime' || act.cycle === 'dynamic') {
    claimed = !!ev.lifetime_claimed[String(act.activity_id)];
    const m = act.metric;
    if (m === 'heroic_seasons_count') {
      const counted = Array.isArray(account && account.heroic_seasons_counted) ? account.heroic_seasons_counted.length : 0;
      const reachedNow = normalizeAccountRank(account, nowMs).maxRank >= 19 ? 1 : 0;
      progress = Math.max(Number((account && account.heroic_seasons_count) || 0), counted, reachedNow);
    } else if (m === 'level') {
      progress = Math.max(1, Math.trunc(Number((account && account.level) || 1)));
    } else if (m === 'v_badge') {
      progress = (account && account.v_badge) ? 1 : 0;
    } else if (m && m.startsWith('owned_')) {
      const col = computeCollectionCounts(account);
      progress = Math.max(0, Math.trunc(Number(col[m] || 0)));
    } else {
      progress = Math.max(0, Math.trunc(Number(ev.lifetime_counters[m] || 0)));
    }
  }

  const target = Math.max(1, Math.trunc(Number(act.cdt_value || 1)));
  let state = STATE_ONGOING;
  if (claimed) state = STATE_CLAIMED;
  else if (progress >= target) state = STATE_REACHED;

  return { data: Math.min(progress, target), state };
}

function formatUtcTs(sec) {
  const d = new Date(sec * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function buildActivityDescResponse(baseUrl = '', nowMs = Date.now()) {
  const season = resolveRankSeason(nowMs);
  const theme = resolveMonthlyEventTheme(nowMs);
  const discountWin = getActiveDiscountWindow(nowMs);
  const resolvedBase = baseUrl || 'http://192.168.1.2:3002';
  const longStart = 1764547200; // 2025-12-01 UTC
  const longEnd = 1956527999;   // 2031-12-31 UTC

  const activity_descs = (eventsConfig.activities || []).map((act) => {
    const isSeasonal = act.cycle === 'season' || !!act.themeSlot;
    const startSec = isSeasonal ? season.seasonInfo.open_time : longStart;
    const endSec = isSeasonal ? season.seasonInfo.end_time : longEnd;
    // Banner image: config rows carry no image_asset, which left every
    // event banner blank. Fall back to the local poster asset.
    const img = act.image_asset ? `${resolvedBase}${act.image_asset}`
      : `${resolvedBase}/assets/smokey_news.jpg`;
    let title = act.act_title;
    let text = act.act_text;
    if (act.cycle === 'season' && !act.themeSlot) {
      title = `${act.act_title} (${season.seasonName})`;
    } else if (act.themeSlot) {
      title = `[${theme.name}] ${act.act_title}`;
    } else if (act.activity_id === 1) {
      text = `Season ${season.seasonName} (${theme.name}) is LIVE! ${discountWin.label} open | Weekend Boost (Fri-Sun): 2x Coins/XP & Rank Shield!`;
    }

    return {
      group_id: Number(act.group_id),
      activity_id: Number(act.activity_id),
      act_title: title,
      act_text: text,
      award_context: act.award_context || '',
      image_url: img,
      image_url_for_lobby: img,
      activity_type: Number(act.activity_type || 0),
      sort_id: Number(act.sort_id || 1),
      is_process_show: Number(act.is_process_show || 0),
      act_tag: 0,
      gos_pos: Number(act.gos_pos || 0),
      start_time: startSec,
      end_time: endSec,
      cdt_value: Number(act.cdt_value || 1),
      awards: resolveActivityAwards(act, nowMs),
      exchange_items: (act.exchange_items || []).map((ex) => ({
        id: Number(ex.id),
        cnt: Number(ex.cnt || 1),
        expire_time: 0,
        left_use_times: -1,
        history_owned_cnt: Number(ex.cnt || 1),
        left_expire_time: 0,
        item_status: 1
      })),
      show_time: startSec,
      table_type: Number(act.table_type || 2),
      original_start_time: formatUtcTs(startSec),
      original_end_time: formatUtcTs(endSec),
      big_prize: !!act.big_prize,
      circle_type: Number(act.circle_type || 0)
    };
  });

  const activity_festivals = (eventsConfig.festivals || []).map((f) => {
    let title = f.event_title;
    let st = f.start_time;
    let en = f.end_time;
    if (Number(f.event_id) === 103) {
      title = `RANK PUSH (${season.seasonName})`;
      st = formatUtcTs(season.seasonInfo.open_time);
      en = formatUtcTs(season.seasonInfo.end_time);
    } else if (Number(f.event_id) === 104) {
      title = `${theme.name.toUpperCase()} EXCHANGE`;
      st = formatUtcTs(season.seasonInfo.open_time);
      en = formatUtcTs(season.seasonInfo.end_time);
    }
    return {
      event_id: Number(f.event_id),
      table_type: Number(f.table_type || 2),
      language: f.language || 'default',
      event_title: title,
      group_id: Number(f.group_id),
      affiliate_table: Number(f.affiliate_table || 1),
      color_value: f.color_value || '#FFD54F',
      start_time: st,
      end_time: en
    };
  });

  // Lobby entrance banners: one per festival group, always inside its
  // window (season window for seasonal groups, long window otherwise).
  // This used to ship [] — and LoginGetDesc overwrites the static
  // _loginDescData entrance_list with this response — so the lobby event
  // entrance/banner never rendered.
  const entrance_list = activity_festivals.map((f, i) => {
    const seasonal = Number(f.event_id) === 103 || Number(f.event_id) === 104;
    const st = seasonal ? season.seasonInfo.open_time : longStart;
    const en = seasonal ? season.seasonInfo.end_time : longEnd;
    return {
      id: Number(f.event_id),
      show_time: st,
      start_time_stamp: st,
      end_time_stamp: en,
      go_url: '',
      go_pos: 101,
      cdn_url: `${resolvedBase}/assets/smokey_news.jpg`,
      tip_cdn_url: `${resolvedBase}/assets/smokey_news.jpg`,
      start_time: formatUtcTs(st),
      end_time: formatUtcTs(en)
    };
  });

  return {
    activity_descs,
    activity_festivals,
    entrance_list,
    bingo_info: [{
      level: 1,
      key_id: 801000079,
      init_key_num: 1,
      cost_key_num: 1,
      cost_diamond: 10,
      start_time: longStart,
      end_time: longEnd
    }],
    bingo_rewards_info: [1, 2, 3].map((id) => ({
      id,
      level: id,
      activity_ids: activity_descs.slice(0, 1).map((a) => a.activity_id),
      awards: [{ award_type: 2, award_id: 0, award_num: 100 * id, award_max_num: 100 * id, award_expire_time: 0 }]
    })),
    event_integret_pages: [],
    lobby_game_enter_styles: []
  };
}

function buildActivityInfoResponse(account, nowMs = Date.now()) {
  if (!account) {
    return {
      activitys: (eventsConfig.activities || []).map((act) => ({
        id: Number(act.activity_id),
        data: act.metric === 'login' ? 1 : 0,
        state: act.metric === 'login' ? STATE_REACHED : STATE_ONGOING
      }))
    };
  }
  const { ev } = ensureEventState(account, nowMs);
  return {
    activitys: (eventsConfig.activities || []).map((act) => {
      const st = getClaimMapAndProgress(account, ev, act, nowMs);
      return {
        id: Number(act.activity_id),
        data: st.data,
        state: st.state
      };
    })
  };
}

function awardsToGrantSpec(awards = []) {
  const spec = { coins: 0, gems: 0, exps: 0, items: [] };
  for (const aw of awards) {
    if (!aw) continue;
    const t = Number(aw.award_type || 1);
    const num = Math.max(1, Math.trunc(Number(aw.award_num || 1)));
    if (t === 2) spec.coins += num;
    else if (t === 3) spec.gems += num;
    else if (t === 5) spec.exps += num;
    else if (aw.award_id) spec.items.push({ id: Number(aw.award_id), cnt: num });
  }
  return spec;
}

function claimActivities(account, activityIds = [], nowMs = Date.now()) {
  if (!account) {
    return {
      changed: false,
      walletChanged: false,
      touchedItemIds: [],
      awards: { items: [], coins: 0, gems: 0, exps: 0, activeness: 0, accelerators: 0 },
      activitys: buildActivityInfoResponse(null, nowMs).activitys
    };
  }

  const { ev } = ensureEventState(account, nowMs);
  const totalSpec = { items: [], coins: 0, gems: 0, exps: 0, activeness: 0, accelerators: 0 };
  const touched = new Set();
  let changed = false;
  let walletChanged = false;

  for (const rawId of activityIds) {
    const id = Number(rawId);
    const act = ACT_BY_ID.get(id);
    if (!act) continue;
    const resolvedAwards = resolveActivityAwards(act, nowMs);

    if (act.activity_type === 2) {
      const map = act.cycle === 'weekly' ? ev.weekly_claimed : ev.season_exchange_counts;
      const curCount = Math.max(0, Math.trunc(Number(map[String(id)] || 0)));
      const limit = Math.max(1, Math.trunc(Number(act.cdt_value || 1)));
      if (curCount >= limit) continue;

      const costs = Array.isArray(act.exchange_items) ? act.exchange_items : [];
      const canAfford = costs.every((c) => itemCount(account, c.id) >= Math.max(1, Number(c.cnt || 1)));
      if (!canAfford) continue;

      for (const c of costs) {
        removeItem(account, c.id, Math.max(1, Number(c.cnt || 1)));
        touched.add(Number(c.id));
      }
      map[String(id)] = curCount + 1;
      const res = grantRewards(account, awardsToGrantSpec(resolvedAwards));
      totalSpec.coins += res.awardData.coins;
      totalSpec.gems += res.awardData.gems;
      totalSpec.exps += res.awardData.exps;
      totalSpec.items.push(...res.awardData.items);
      for (const tid of res.touchedItemIds) touched.add(tid);
      if (res.walletChanged) walletChanged = true;
      changed = true;
      continue;
    }

    const status = getClaimMapAndProgress(account, ev, act, nowMs);
    if (status.state !== STATE_REACHED) continue;

    if (act.cycle === 'daily') ev.daily_claimed[String(id)] = true;
    else if (act.cycle === 'weekend' || act.cycle === 'weekly') ev.weekly_claimed[String(id)] = true;
    else if (act.cycle === 'season') ev.rank_claimed[String(id)] = true;
    else if (act.cycle === 'lifetime' || act.cycle === 'dynamic') ev.lifetime_claimed[String(id)] = true;
    else continue;

    const res = grantRewards(account, awardsToGrantSpec(resolvedAwards));
    totalSpec.coins += res.awardData.coins;
    totalSpec.gems += res.awardData.gems;
    totalSpec.exps += res.awardData.exps;
    totalSpec.items.push(...res.awardData.items);
    for (const tid of res.touchedItemIds) touched.add(tid);
    if (res.walletChanged) walletChanged = true;
    changed = true;
  }

  return {
    changed,
    walletChanged,
    touchedItemIds: [...touched],
    awards: totalSpec,
    // Post-claim states (claimed = STATE_CLAIMED) so callers/tests can
    // verify the button state flipped without a second round-trip. The
    // wire response (CSGetActivityRewardsRes) carries only awards; the
    // client re-reads state via GetActivityInfo / login splash, both of
    // which build from the same persisted claim maps.
    activitys: buildActivityInfoResponse(account, nowMs).activitys
  };
}

function listRedeemPlayers() {
  try {
    const rows = accountsDb.db.prepare('SELECT account_id, state FROM accounts WHERE state IS NOT NULL LIMIT 100').all();
    return rows
      .map((r) => {
        try {
          const s = JSON.parse(r.state);
          return {
            uid: Number(s.uid || r.account_id),
            nickname: String(s.nickname || `Player_${r.account_id}`),
            level: Number(s.level || 1),
            rank: Number(s.rank || 1),
            ranking_points: Number(s.ranking_points || 1000),
            diamond3lv47_redeemed: !!s.diamond3lv47_redeemed_at,
            v_badge: !!s.v_badge,
            all_items_unlocked: !!s.all_items_unlocked
          };
        } catch (_e) {
          return null;
        }
      })
      .filter(Boolean);
  } catch (_err) {
    return [];
  }
}

function findAccountUidByKey(playerKey) {
  const raw = String(playerKey || '').trim();
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) {
    const direct = player.getById(Number(raw));
    if (direct) return Number(direct.uid);
  }
  const players = listRedeemPlayers();
  const byNick = players.find((p) => p.nickname.toLowerCase() === raw.toLowerCase());
  return byNick ? Number(byNick.uid) : 0;
}

async function redeemVBadgeCode(playerKey, code) {
  const uid = findAccountUidByKey(playerKey);
  if (!uid) {
    return { ok: false, error: 'Player not found. Enter a valid UID or Nickname (log in at least once first).' };
  }

  const cfg = eventsConfig.vbadgeEvent || {};
  const validCodes = (Array.isArray(cfg.validCodes) && cfg.validCodes.length
    ? cfg.validCodes
    : ['SMOKEYVBADGE', 'CREATOR69', 'LANVIP2026', 'VBADGE170']).map((c) => String(c).trim().toUpperCase());

  const cleanCode = String(code || '').trim().toUpperCase() || 'AUTO';
  if (process.env.FF22_AUTO_REDEEM !== '1' && !validCodes.includes(cleanCode)) {
    return { ok: false, error: 'Invalid secret V-Badge code. Check the code and try again.' };
  }

  return withAccountLock(uid, async () => {
    const acc = player.getById(uid);
    if (!acc) return { ok: false, error: 'Account could not be loaded.' };
    if (acc.v_badge) {
      return { ok: false, error: `${acc.nickname} already owns the Verified V-Badge!` };
    }

    acc.v_badge = true;
    acc.account_type = (Number(acc.account_type) || 0) | 64;
    acc.role = (Number(acc.role) || 0) | 64;
    acc.vbadge_redeemed_code = cleanCode;
    acc.vbadge_redeemed_at = Date.now();

    const bonusGems = Math.max(0, Math.trunc(Number(cfg.bonusGems != null ? cfg.bonusGems : 500)));
    const bonusItems = Array.isArray(cfg.bonusItems)
      ? cfg.bonusItems
      : [{ id: 802000001, cnt: 3 }, { id: 909000002, cnt: 1 }];
    const granted = grantRewards(acc, { gems: bonusGems, items: bonusItems });

    pushSystemMail(acc, {
      dedupeKey: `vbadge_unlock_${uid}`,
      title: 'Verified V-Badge Unlocked!',
      content: `Secret event code redeemed! Your Verified V-Badge, +${bonusGems} Diamonds, and creator rewards have been activated on your account.`
    });

    player.save(acc);
    if (granted.walletChanged) await publishWalletUpdate(acc);
    if (granted.touchedItemIds.length) await publishBackpackItems(acc, granted.touchedItemIds);
    await publishPlayerUpdated(uid);

    return {
      ok: true,
      event: 'vbadge',
      uid: Number(acc.uid),
      nickname: acc.nickname || `Player_${uid}`,
      code: cleanCode,
      bonusGems
    };
  });
}

function getValidCodesForEvent(cfg, fallback) {
  const list = Array.isArray(cfg && cfg.validCodes) && cfg.validCodes.length ? cfg.validCodes : fallback;
  return list.map((c) => String(c).trim().toUpperCase()).filter(Boolean);
}

async function redeemUnlockAllCode(playerKey, code) {
  const uid = findAccountUidByKey(playerKey);
  if (!uid) {
    return { ok: false, error: 'Player not found. Enter a valid UID or Nickname (log in at least once first).' };
  }

  const cfg = eventsConfig.unlockAllEvent || {};
  if (cfg.enabled === false) {
    return { ok: false, error: 'Unlock Everything event is currently disabled.' };
  }
  const validCodes = getValidCodesForEvent(cfg, ['UNLOCKALL170', 'SMOKEYUNLOCKALL', 'EVERYTHING2026', 'ALLITEMS69']);
  const cleanCode = String(code || '').trim().toUpperCase() || 'AUTO';
  if (process.env.FF22_AUTO_REDEEM !== '1' && !validCodes.includes(cleanCode)) {
    return { ok: false, error: 'Invalid secret Unlock-All code. Check the code and try again.' };
  }

  return withAccountLock(uid, async () => {
    const acc = player.getById(uid);
    if (!acc) return { ok: false, error: 'Account could not be loaded.' };

    const alreadyRedeemed = !!acc.unlock_all_rewards_granted;
    acc.all_items_unlocked = true;
    acc.unlock_all_redeemed_code = cleanCode;
    acc.unlock_all_redeemed_at = acc.unlock_all_redeemed_at || Date.now();
    require('../handlers/_elitePass').ensureElitePass(acc);

    // Unlock all characters (excluding blocked avatars) at Lv.6 with all 3 passive skill slots open.
    let unlockedCharacters = 0;
    for (const key of Object.keys(AVATAR_SPECS)) {
      const avatarId = Number(key);
      if (!avatarId || BLOCKED_AVATARS.has(avatarId)) continue;
      const { profile: prof, created } = ensureAvatarProfile(acc, avatarId, { unlockLevel: 6 });
      if (!prof) continue;
      if (created) unlockedCharacters++;
      prof.unlocked_level = Math.max(Number(prof.unlocked_level || 1), 6);
      prof.equiped_skills = Array.isArray(prof.equiped_skills) ? prof.equiped_skills : [];
      for (let slotId = 1; slotId <= 3; slotId++) {
        if (!prof.equiped_skills.some((s) => Number(s && s.slot_id) === slotId)) {
          prof.equiped_skills.push({ slot_id: slotId, skill_id: 0 });
        }
      }
      prof.equiped_skills.sort((a, b) => Number(a.slot_id || 0) - Number(b.slot_id || 0));
    }
    if (acc.profile && Array.isArray(acc.profile.profiles)) {
      syncAllLinkedAvatarSkillSlots(acc.profile.profiles);
    }
    // Repair slot 0/passives and rebuild selected_items.slots immediately;
    // unlock-all previously left the lobby loadout pointing at zero/stale
    // skill slots until the player manually re-selected a character.
    normalizeAccountLoadout(acc, { openPassiveSlots: true });

    let bonusGems = 0;
    let bonusCoins = 0;
    let granted = { walletChanged: false, touchedItemIds: [] };
    if (!alreadyRedeemed) {
      acc.unlock_all_rewards_granted = true;
      bonusGems = Math.max(0, Math.trunc(Number(cfg.bonusGems != null ? cfg.bonusGems : 100000)));
      bonusCoins = Math.max(0, Math.trunc(Number(cfg.bonusCoins != null ? cfg.bonusCoins : 100000)));
      const bonusItems = Array.isArray(cfg.bonusItems)
        ? cfg.bonusItems
        : [
            { id: 802000000, cnt: 99 },
            { id: 802000001, cnt: 99 },
            { id: 802000008, cnt: 99 },
            { id: 802000009, cnt: 99 },
            { id: 800000303, cnt: 10000 },
            { id: 800000301, cnt: 10000 },
            { id: 800000304, cnt: 50 },
            { id: 808000001, cnt: 50 }
          ];
      granted = grantRewards(acc, { gems: bonusGems, coins: bonusCoins, items: bonusItems });

      pushSystemMail(acc, {
        dedupeKey: `unlock_all_${uid}`,
        title: 'All Items & Characters Unlocked!',
        content: `Everything Event activated! All outfits, emotes, weapon skins, pets, characters, collections, Elite Pass, +${bonusGems} Diamonds & +${bonusCoins} Gold have been unlocked on your account.`
      });
    }

    player.save(acc);
    if (granted.walletChanged) await publishWalletUpdate(acc);
    if (granted.touchedItemIds.length) await publishBackpackItems(acc, granted.touchedItemIds);
    await publishPlayerUpdated(uid);

    return {
      ok: true,
      event: 'unlock_all',
      uid: Number(acc.uid),
      nickname: acc.nickname || `Player_${uid}`,
      code: cleanCode,
      alreadyRedeemed,
      unlockedCharacters,
      bonusGems,
      bonusCoins
    };
  });
}

// ---------------------------------------------------------------------------
// Local redeem code: DIAMOND3LV47 -> BR rank Diamond III + account Level 47.
//
// Mapping is derived, not invented:
//  - src/db/rank.js BR_RANK_TIERS: Diamond III = rank 17, 2900..3049
//    ranking_points (client 1.70.0 LadderConfigDataManager ids 1..19).
//    normalizeAccountRank()/GetLoginData derive the shown rank from
//    ranking_points, so the points floor is what must be raised; `rank`
//    and the max_* mirrors are kept consistent with it.
//  - src/db/level.js LEVEL_MIN_EXP (client Config/LevelExp): Level 47
//    starts at exp 215368. ensureProgressiveLevel() recomputes `level`
//    from `exp` on login/grant, so exp is raised to the Level-47 floor
//    and `level` is re-derived -- setting level alone would be undone.
// Idempotent and never lowers: both targets are floors (max semantics).
// A second redeem is a successful no-op; if a later season soft-reset
// drops the rank again, redeeming once more restores the floor.
// Persistence/sync: player.save() writes accounts.state JSON in lan.db
// (level column denormalised by player.save). The LAN profile snapshot
// (src/lan/profiles.js currentSnapshot) hashes publicProfile(state);
// the changed hash bumps lan_profiles.revision on the next /lan/sync so
// the phone collects this state, and admit() refuses to overwrite a
// host state whose hash no longer matches (conflict), so a stale phone
// snapshot cannot roll the redeem back.
// ---------------------------------------------------------------------------
const DIAMOND3LV47_CODE = 'DIAMOND3LV47';
const DIAMOND3LV47_TARGET_LEVEL = 47;
const DIAMOND3_TIER = BR_RANK_TIERS.find((t) => t.name === 'Diamond III')
  || { rank: 17, name: 'Diamond III', minPoints: 2900 };

function applyDiamond3Lv47(account, nowMs = Date.now()) {
  if (!account) return null;
  // Roll the rank season / level migration first, so a pending season
  // soft-reset cannot wipe the raise on the next login.
  ensureAccountRankSeason(account, nowMs);
  ensureProgressiveLevel(account);

  const levelBefore = Math.max(1, Math.trunc(Number(account.level || 1)));
  const pointsBefore = Math.max(1000, Math.trunc(Number(account.ranking_points || 1000)));
  const rankBefore = computeRankFromPoints(pointsBefore);

  const targetExp = minExpForLevel(DIAMOND3LV47_TARGET_LEVEL);
  if (Math.trunc(Number(account.exp || 0)) < targetExp) account.exp = targetExp;
  account.level = levelForExp(account.exp);
  account.level_migrated = true;

  if (pointsBefore < DIAMOND3_TIER.minPoints) {
    account.ranking_points = DIAMOND3_TIER.minPoints;
  }
  account.rank = computeRankFromPoints(account.ranking_points);
  account.max_rank = Math.max(
    Math.min(19, Math.max(1, Math.trunc(Number(account.max_rank || 1)))),
    account.rank
  );
  account.max_ranking_points = Math.max(
    Math.trunc(Number(account.max_ranking_points || 1000)),
    account.ranking_points
  );

  const alreadyRedeemed = !!account.diamond3lv47_redeemed_at;
  if (!alreadyRedeemed) {
    account.diamond3lv47_redeemed_code = DIAMOND3LV47_CODE;
    account.diamond3lv47_redeemed_at = nowMs;
  }

  const changed = account.level !== levelBefore
    || account.ranking_points !== pointsBefore
    || !alreadyRedeemed;
  return {
    changed,
    alreadyRedeemed,
    levelBefore,
    level: account.level,
    exp: account.exp,
    rankBefore,
    rank: account.rank,
    maxRank: account.max_rank,
    rankingPointsBefore: pointsBefore,
    rankingPoints: account.ranking_points,
    maxRankingPoints: account.max_ranking_points
  };
}

async function redeemDiamond3Lv47Code(playerKey, code) {
  const uid = findAccountUidByKey(playerKey);
  if (!uid) {
    return { ok: false, error: 'Player not found. Enter a valid UID or Nickname (log in at least once first).' };
  }
  // Exactly one local code; never auto-redeemed (FF22_AUTO_REDEEM does
  // not apply here and autoRedeemAll deliberately does not call this).
  const cleanCode = String(code || '').trim().toUpperCase();
  if (cleanCode !== DIAMOND3LV47_CODE) {
    return { ok: false, error: 'Invalid Diamond 3 + Level 47 code. Check the code and try again.' };
  }

  return withAccountLock(uid, async () => {
    const acc = player.getById(uid);
    if (!acc) return { ok: false, error: 'Account could not be loaded.' };

    const applied = applyDiamond3Lv47(acc);
    if (applied.changed) {
      pushSystemMail(acc, {
        dedupeKey: `diamond3lv47_${uid}`,
        title: 'Diamond III + Level 47 Unlocked!',
        content: `Local redeem code ${DIAMOND3LV47_CODE} applied: BR rank raised to at least Diamond III (${DIAMOND3_TIER.minPoints} ranking points) and account level to at least ${DIAMOND3LV47_TARGET_LEVEL}. Higher progress is never lowered.`
      });
      player.save(acc);
      await publishPlayerUpdated(uid);
    }

    return {
      ok: true,
      event: 'diamond3lv47',
      uid: Number(acc.uid),
      nickname: acc.nickname || `Player_${uid}`,
      code: cleanCode,
      changed: applied.changed,
      alreadyRedeemed: applied.alreadyRedeemed,
      level: applied.level,
      exp: applied.exp,
      rank: applied.rank,
      rankName: (BR_RANK_TIERS.find((t) => t.rank === applied.rank) || {}).name || `Rank ${applied.rank}`,
      rankingPoints: applied.rankingPoints
    };
  });
}

// ---------------------------------------------------------------------------
// Kode redeem lokal: BACKSOUNDALL -> semua backsound/musik latar.
// ID hanya dari config/items.json rentang 913000000-913999999 yang
// dikenal klien 1.70: sub-id <=32000 (913000001..913000006, 6 lagu).
// 108 ID 913033001..913047011 adalah item post-OB30 dari items.json
// versi game lebih baru; klien tidak punya asetnya dan membuangnya
// diam-diam di koleksi MUSIC (laporan Kas 19 Des 2026: grant 114
// hanya tampil sedikit). Grant lama yang sudah menyimpan ID itu
// dibersihkan saat redeem ulang. Grant yang
// belum dimiliki saja (cnt 1), idempoten: redeem ulang granted=0
// tanpa duplikat. Diterima di portal /events/redeem maupun
// /events/unlock-all (redeemAnyCode memeriksa kode ini sebelum
// dispatch mode). Kode salah ditolak tanpa perubahan.
// ---------------------------------------------------------------------------
const BACKSOUND_ALL_CODE = 'BACKSOUNDALL';
const BACKSOUND_IDS = (() => {
  try {
    const items = require('../../config/items.json').items || [];
    return [...new Set(items.map((i) => Number(i && i.id))
      .filter((id) => id >= 913000000 && id <= 913999999 && (id % 100000) <= 32000))]
      .sort((a, b) => a - b);
  } catch (_) { return []; }
})();

async function redeemBacksoundAllCode(playerKey, code) {
  const uid = findAccountUidByKey(playerKey);
  if (!uid) {
    return { ok: false, error: 'Player not found. Enter a valid UID or Nickname (log in at least once first).' };
  }
  const cleanCode = String(code || '').trim().toUpperCase();
  if (cleanCode !== BACKSOUND_ALL_CODE) {
    return { ok: false, error: 'Invalid backsound code. Check the code and try again.' };
  }
  return withAccountLock(uid, async () => {
    const acc = player.getById(uid);
    if (!acc) return { ok: false, error: 'Account could not be loaded.' };
    const alreadyRedeemed = !!acc.backsound_all_redeemed_at;
    // Bersihkan baris duplikat lagu yang sudah terlanjur tersimpan
    // (unlock-all lama) supaya koleksi tampil sekali per lagu.
    if (acc.backpack && Array.isArray(acc.backpack.items)) {
      const seenMusic = new Set();
      acc.backpack.items = acc.backpack.items.filter((it) => {
        const id = Number(it && it.id);
        if (id < 913000000 || id > 913999999) return true;
        if ((id % 100000) > 32000) return false; // post-OB30, tak dikenal klien
        if (seenMusic.has(id)) return false;
        seenMusic.add(id);
        return true;
      });
    }
    const missing = BACKSOUND_IDS
      .filter((id) => itemCount(acc, id) <= 0)
      .map((id) => ({ id, cnt: 1 }));
    const granted = missing.length
      ? grantRewards(acc, { items: missing })
      : { touchedItemIds: [] };
    if (!alreadyRedeemed) {
      acc.backsound_all_redeemed_code = BACKSOUND_ALL_CODE;
      acc.backsound_all_redeemed_at = Date.now();
    }
    if (missing.length || !alreadyRedeemed) {
      pushSystemMail(acc, {
        dedupeKey: `backsound_all_${uid}`,
        title: 'All Backsound Unlocked!',
        content: `Kode ${BACKSOUND_ALL_CODE} diterima: ${BACKSOUND_IDS.length} backsound/musik latar terbuka di akunmu.`
      });
    }
    player.save(acc);
    if (granted.touchedItemIds && granted.touchedItemIds.length) {
      await publishBackpackItems(acc, granted.touchedItemIds);
    }
    await publishPlayerUpdated(uid);
    // Backsound dimiliki+terpilih naik ke cloud (antre offline;
    // akun belum auth gateway tersinkron saat login berikutnya).
    try { require('../utils/socialCloud').syncBacksoundSoon(acc); } catch (_) {}
    return {
      ok: true,
      event: 'backsound_all',
      uid: Number(acc.uid),
      nickname: acc.nickname || `Player_${uid}`,
      code: cleanCode,
      backsoundUnlocked: BACKSOUND_IDS.length,
      backsoundGranted: missing.length,
      alreadyRedeemed
    };
  });
}

// ---------------------------------------------------------------------------
// Kode redeem lokal: HEROICEMBLEMALL -> Heroic Emblem BR + CS semua
// season dari S1 tampil penuh di profil (GetHeroicInfo
// br_reached_season/cs_reached_season). Season 1..18 adalah rentang
// tema/emblem yang dikenal klien 1.70 (db/rank.js RANK_SEASON_THEMES
// S7..S18 + season awal). Idempoten, diterima di /events/redeem dan
// /events/unlock-all.
// ---------------------------------------------------------------------------
const HEROIC_EMBLEM_ALL_CODE = 'HEROICEMBLEMALL';
const HEROIC_EMBLEM_SEASONS = Array.from({ length: 18 }, (_, i) => i + 1);

async function redeemHeroicEmblemAllCode(playerKey, code) {
  const uid = findAccountUidByKey(playerKey);
  if (!uid) {
    return { ok: false, error: 'Player not found. Enter a valid UID or Nickname (log in at least once first).' };
  }
  const cleanCode = String(code || '').trim().toUpperCase();
  if (cleanCode !== HEROIC_EMBLEM_ALL_CODE) {
    return { ok: false, error: 'Invalid heroic emblem code. Check the code and try again.' };
  }
  return withAccountLock(uid, async () => {
    const acc = player.getById(uid);
    if (!acc) return { ok: false, error: 'Account could not be loaded.' };
    const alreadyRedeemed = !!acc.heroic_emblem_all_redeemed_at;
    const mergeSeasons = (existing) => {
      const set = new Set((Array.isArray(existing) ? existing : [])
        .map((v) => String(v)));
      for (const s of HEROIC_EMBLEM_SEASONS) set.add(String(s));
      return [...set].sort((a, b) => (Number(a) || 0) - (Number(b) || 0)
        || String(a).localeCompare(String(b)));
    };
    acc.heroic_seasons_counted = mergeSeasons(acc.heroic_seasons_counted);
    acc.cs_heroic_seasons_counted = mergeSeasons(acc.cs_heroic_seasons_counted);
    acc.heroic_seasons_count = HEROIC_EMBLEM_SEASONS.length;
    acc.cs_heroic_seasons_count = HEROIC_EMBLEM_SEASONS.length;
    if (!alreadyRedeemed) {
      acc.heroic_emblem_all_redeemed_code = HEROIC_EMBLEM_ALL_CODE;
      acc.heroic_emblem_all_redeemed_at = Date.now();
      pushSystemMail(acc, {
        dedupeKey: `heroic_emblem_all_${uid}`,
        title: 'All Heroic Emblems Unlocked!',
        content: `Kode ${HEROIC_EMBLEM_ALL_CODE} diterima: Heroic Emblem BR + CS Season 1-${HEROIC_EMBLEM_SEASONS.length} terbuka di profilmu.`
      });
    }
    player.save(acc);
    await publishPlayerUpdated(uid);
    return {
      ok: true,
      event: 'heroic_emblem_all',
      uid: Number(acc.uid),
      nickname: acc.nickname || `Player_${uid}`,
      code: cleanCode,
      heroicSeasons: HEROIC_EMBLEM_SEASONS.slice(),
      alreadyRedeemed
    };
  });
}

async function redeemAnyCode(playerKey, code, eventType = '') {
  const mode = String(eventType || '').trim().toLowerCase();
  const cleanCode = String(code || '').trim().toUpperCase();
  if (cleanCode === BACKSOUND_ALL_CODE) {
    return redeemBacksoundAllCode(playerKey, code);
  }
  if (cleanCode === HEROIC_EMBLEM_ALL_CODE) {
    return redeemHeroicEmblemAllCode(playerKey, code);
  }
  if (mode === 'diamond3lv47' || mode === 'diamond' || mode === 'rank_level') {
    return redeemDiamond3Lv47Code(playerKey, code);
  }
  if (cleanCode === DIAMOND3LV47_CODE) return redeemDiamond3Lv47Code(playerKey, code);
  if (mode === 'vbadge') return redeemVBadgeCode(playerKey, code);
  if (mode === 'unlock_all' || mode === 'unlockall' || mode === 'all') {
    return redeemUnlockAllCode(playerKey, code);
  }
  const unlockCodes = getValidCodesForEvent(
    eventsConfig.unlockAllEvent,
    ['UNLOCKALL170', 'SMOKEYUNLOCKALL', 'EVERYTHING2026', 'ALLITEMS69']
  );
  if (cleanCode && unlockCodes.includes(cleanCode)) {
    return redeemUnlockAllCode(playerKey, code);
  }
  const vbadgeCodes = getValidCodesForEvent(
    eventsConfig.vbadgeEvent,
    ['SMOKEYVBADGE', 'CREATOR69', 'LANVIP2026', 'VBADGE170']
  );
  if (cleanCode && vbadgeCodes.includes(cleanCode)) {
    return redeemVBadgeCode(playerKey, code);
  }
  return { ok: false, error: 'Invalid secret event code. Check the code and try again.' };
}

async function autoRedeemAll(uid) {
  if (process.env.FF22_AUTO_REDEEM !== '1' || !uid) return { ok: false, skipped: true };
  const acc = player.getById(Number(uid));
  if (!acc) return { ok: false, error: 'Account could not be loaded.' };
  const out = { ok: true, vbadge: null, unlockAll: null };
  if (!acc.v_badge) out.vbadge = await redeemVBadgeCode(String(uid), '');
  const acc2 = player.getById(Number(uid));
  if (acc2 && (!acc2.all_items_unlocked || !acc2.unlock_all_rewards_granted)) {
    out.unlockAll = await redeemUnlockAllCode(String(uid), '');
  }
  return out;
}

module.exports = {
  STATE_ONGOING,
  STATE_REACHED,
  STATE_CLAIMED,
  eventsConfig,
  isoWeekKey,
  isWeekendBoost,
  getActiveDiscountWindow,
  resolveMonthlyEventTheme,
  ensureEventState,
  computeCollectionCounts,
  recordMatchProgress,
  recordLotterySpin,
  buildActivityDescResponse,
  buildActivityInfoResponse,
  claimActivities,
  listRedeemPlayers,
  redeemVBadgeCode,
  redeemUnlockAllCode,
  DIAMOND3LV47_CODE,
  DIAMOND3LV47_TARGET_LEVEL,
  DIAMOND3_TIER,
  applyDiamond3Lv47,
  redeemDiamond3Lv47Code,
  redeemBacksoundAllCode,
  redeemHeroicEmblemAllCode,
  HEROIC_EMBLEM_ALL_CODE,
  HEROIC_EMBLEM_SEASONS,
  BACKSOUND_ALL_CODE,
  BACKSOUND_IDS,
  redeemAnyCode,
  autoRedeemAll
};

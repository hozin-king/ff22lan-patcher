'use strict';

/**
 * DummyLobbyTabs — lobby tab endpoints that were generic stubs
 * (src/handlers/_stubs.js returned {}), so their tabs rendered empty even
 * though the dummy roster/guilds/rooms were alive elsewhere:
 *
 *   Friend : GetRecommendedPlayersByCondition, GetPlatformFriends,
 *            GetPlatformFriendIDs, GetSpecialFriendList,
 *            GetSpecialFriendsState, GetAccountSpecialFriendApps,
 *            Decline/Confirm/CreateOrDismiss special relation,
 *            GetRecommendedMentorList, GetRecommendedStudentList,
 *            DeclineAllFriendRequests, SetFriendAlias, RemoveFriendAlias
 *   Guild  : GetClanWarBasicInfo, GetClanWarTeamInfo,
 *            GetClanWarTeamMemberStatus, CheckAccountIsMemberOfClanWarTeam,
 *            PrepareForClanWar, QuitClanWarTeam, InviteToClanWarTeam,
 *            ApproveJoinClanWarTeamInvitation, ClaimClanWarTeamAward,
 *            ClaimClanWarPersonalAward, GetClanRaceInfo,
 *            ClaimClanRaceAward, GetClanLuckyBagsInfo, DrawClanLuckyBag,
 *            BatchDrawClanLuckyBag, ExtendClanScale, ExchangeClanBadge
 *   Event  : GetGameBonusEventDesc, GetTopupEventInfo,
 *            GetLimitedEventOpenInfo, GetCustomEventOpenInfo,
 *            GetBigEventTokenTipsDesc, GetFestivalAttendanceInfo,
 *            FestivalAttendanceSignin, GetBingoRewardsInfo,
 *            GetBingoRewards, FlipBingo, FinishBingoActivity
 *
 * Same rules as DummySocial.js: dummy-populated surfaces are inert when
 * FF22_DUMMY is off (return {} exactly like the stub they replace);
 * dummy players are never written to the DB. The only persisted state is
 * on the caller's own account (friend aliases, dismissed special-friend
 * ids, once-per-period claim markers, clan capacity) from explicit user
 * actions. Event liveops surfaces (bonus/topup/open-info) are not
 * dummy-specific and answer regardless of the flag.
 *
 * Clan-war recruit endpoints are deliberately NOT touched here.
 */

const {
  requireAccount, accountToPresence, buildAccountInfoBasic, buildSocialInfo,
  DEFAULT_REGION, serverUrl
} = require('./_shared');
const { getRepo } = require('../db/repo');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');

const nowSec = () => Math.floor(Date.now() / 1000);
const DAY = 86400;

function fmtTs(sec) {
  const d = new Date(sec * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

// Rolling live window that always covers "now" (season-style), so a tab
// never renders empty because a hard-coded date range expired.
function liveWindow() {
  const now = nowSec();
  const start = now - (now % (30 * DAY)) - DAY;
  return { start, end: start + 31 * DAY };
}

function posterUrl(ctx) {
  let base = '';
  try { base = serverUrl(ctx) || ''; } catch (_) { base = ''; }
  return base ? `${base}/assets/smokey_news.jpg` : '';
}

function visibleFriends(account) {
  const pendingId = activity.pendingFriendRequestId(account);
  return dummy.visibleDummyAccounts(account)
    .filter((acc) => Number(acc.uid) !== pendingId);
}

function presenceOf(acc, account) {
  const p = accountToPresence(acc, nowSec());
  if (acc.ff22_dummy_online === false) p.update_time = p.last_login_at || 0;
  if (!p.region) p.region = (account && account.region) || DEFAULT_REGION;
  return p;
}

function basicOf(acc, account) {
  const info = buildAccountInfoBasic(acc);
  info.region = (account && account.region) || DEFAULT_REGION;
  return info;
}

// ---------------------------------------------------------------------------
// Friend tab
// ---------------------------------------------------------------------------
async function handleGetRecommendedPlayersByCondition(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  await activity.touch(ctx);
  const recommend_player_list = visibleFriends(account).map((acc) => ({
    account_info_with_presence: presenceOf(acc, account),
    social_basic_info: buildSocialInfo(acc)
  }));
  ctx.logger.info(`[dummy] GetRecommendedPlayersByCondition uid=${account.uid} -> ${recommend_player_list.length}`);
  return { recommend_player_list, is_search_result: true };
}

function friendRes(account) {
  const friends = visibleFriends(account).map((acc) => presenceOf(acc, account));
  return {
    friends,
    star_friends: friends.filter((f) => f.update_time >= nowSec() - 60)
      .slice(0, 8).map((f) => f.account_id),
    friends_alias_info: aliasInfo(account)
  };
}

function handleGetPlatformFriends(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const res = friendRes(account);
  ctx.logger.info(`[dummy] GetPlatformFriends uid=${account.uid} -> ${res.friends.length}`);
  return res;
}

function handleGetPlatformFriendIDs(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  return { account_ids: visibleFriends(account).map((a) => Number(a.uid)) };
}

function dismissedSpecialIds(account) {
  const s = activity.socialState(account);
  if (!Array.isArray(s.special_dismissed)) s.special_dismissed = [];
  return new Set(s.special_dismissed.map(Number));
}

function intimacyRows(account) {
  const dismissed = dismissedSpecialIds(account);
  const b = activity.bucket();
  return visibleFriends(account)
    .filter((a) => a.ff22_dummy_online && !dismissed.has(Number(a.uid)))
    .slice(0, 5)
    .map((acc, i) => ({
      friend_id: Number(acc.uid),
      relation_type: 1 + (i % 3),
      intimacy: 120 + ((b + i * 37) % 400),
      create_at: nowSec() - (30 + i * 11) * DAY,
      maintain_days: 12 + i * 3,
      state: 1,
      request_at: nowSec() - DAY,
      is_visible: true
    }));
}

function handleGetSpecialFriendList(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  // owner_id may name another (dummy) player; their list is the same roster
  // minus themselves. Unknown owners still get the caller's view.
  const ownerId = Number(reqObj && reqObj.owner_id);
  let rows = intimacyRows(account);
  if (ownerId && ownerId !== Number(account.uid)) {
    rows = rows.filter((r) => r.friend_id !== ownerId);
  }
  return { intimacy_state: rows };
}

function handleGetSpecialFriendsState(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  return { intimacy_state: intimacyRows(account) };
}

function handleGetAccountSpecialFriendApps(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const dismissed = dismissedSpecialIds(account);
  const pool = visibleFriends(account)
    .filter((a) => !a.ff22_dummy_online && !dismissed.has(Number(a.uid)));
  const special_friend_request = pool.slice(0, 2).map((acc, i) => ({
    applicant_id: Number(acc.uid),
    request_time: nowSec() - (i + 1) * 3600,
    relation_type: 1 + i,
    is_create: true
  }));
  return { special_friend_request };
}

function specialRelationAck(reqObj, ctx, dismiss) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const friendId = Number(reqObj && reqObj.friend_id);
  if (dismiss && dummy.isDummyPlayerId(friendId)) {
    const s = activity.socialState(account);
    if (!Array.isArray(s.special_dismissed)) s.special_dismissed = [];
    if (!s.special_dismissed.includes(friendId)) {
      s.special_dismissed.push(friendId);
      ctx.savePlayer();
    }
  }
  return {};
}

function mentorStudent(account, mentor) {
  const sorted = visibleFriends(account).slice()
    .sort((a, b) => (mentor ? b.level - a.level : a.level - b.level));
  return { infos: sorted.slice(0, 8).map((acc) => basicOf(acc, account)) };
}

function handleGetRecommendedMentorList(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  return { rand_mentor_list: mentorStudent(account, true) };
}

function handleGetRecommendedStudentList(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  return { rand_student_list: mentorStudent(account, false) };
}

async function handleDeclineAllFriendRequests(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  if (dummy.enabled()) {
    const pendingId = activity.pendingFriendRequestId(account);
    if (pendingId && activity.resolveFriendRequest(account, pendingId, false)) {
      ctx.savePlayer();
    }
  }
  try {
    const repo = getRepo();
    const reqUids = repo.getRequestIds ? await repo.getRequestIds(account.uid) : [];
    for (const id of reqUids || []) {
      if (repo.removeRequest) await repo.removeRequest(account.uid, Number(id));
    }
    ctx.logger.info(`[dummy] DeclineAllFriendRequests uid=${account.uid} cleared=${(reqUids || []).length}`);
  } catch (e) {
    ctx.logger.warn(`[dummy] DeclineAllFriendRequests failed: ${e.message}`);
  }
  return {};
}

// Friend aliases persist on the caller; the response is the full
// AccountFriendRes refresh (same shape GetFriend returns), never an
// empty list the client could mistake for "no friends".
function aliasInfo(account) {
  const raw = (account && account.ff22_friend_alias) || {};
  return Object.entries(raw)
    .filter(([, alias]) => typeof alias === 'string' && alias)
    .map(([id, alias]) => ({ account_id: Number(id), alias }));
}

async function aliasRes(account, ctx) {
  try {
    const res = await require('./GetFriend').handler({}, ctx);
    if (res && Array.isArray(res.friends)) {
      res.friends_alias_info = aliasInfo(account);
      return res;
    }
  } catch (e) {
    ctx.logger.warn(`[dummy] alias friend refresh failed: ${e.message}`);
  }
  return dummy.enabled() ? friendRes(account) : { friends: [], star_friends: [], friends_alias_info: aliasInfo(account) };
}

async function handleSetFriendAlias(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const friendId = Number(reqObj && reqObj.friend_id);
  const alias = String((reqObj && reqObj.alias) || '').slice(0, 32);
  if (friendId && alias) {
    if (!account.ff22_friend_alias || typeof account.ff22_friend_alias !== 'object') {
      account.ff22_friend_alias = {};
    }
    account.ff22_friend_alias[String(friendId)] = alias;
    ctx.savePlayer();
  }
  return aliasRes(account, ctx);
}

async function handleRemoveFriendAlias(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const friendId = Number(reqObj && reqObj.friend_id);
  if (friendId && account.ff22_friend_alias) {
    delete account.ff22_friend_alias[String(friendId)];
    ctx.savePlayer();
  }
  return aliasRes(account, ctx);
}

// ---------------------------------------------------------------------------
// Guild tab: clan war / race / lucky bags
// ---------------------------------------------------------------------------
function clanIdOf(reqObj, account) {
  return Number((reqObj && reqObj.clan_id) ||
    (account && account.clan && account.clan.id) || 0);
}

// Member accounts for a clan id: dummy guild roster, else just the caller
// (a real guild's other members are not fabricated).
function clanMemberAccounts(account, clanId) {
  if (dummy.isDummyClanId(clanId)) {
    return (dummy.dummyClanMemberRows(clanId, account.region) || [])
      .map((r) => r.account);
  }
  return [account];
}

function handleGetClanWarBasicInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const { start, end } = liveWindow();
  const poster = posterUrl(ctx);
  return {
    clan_war_info: {
      season_id: 1,
      is_open: true,
      start_time: start,
      end_time: end,
      available_map: 1,
      max_player: 20,
      min_player: 4,
      limited_level: 1,
      cdn_url1: poster,
      cdn_url2: poster,
      cdn_url3: poster,
      web_link: '',
      rules_desc1: 'Guild war aktif di server LAN. Kumpulkan arms bersama anggota guild.',
      rules_desc2: 'Tim dengan arms terbanyak di akhir musim menang.',
      map_name: 'Bermuda',
      clan_war_cache_timeout: 300,
      noti_push_time: '',
      noti_push_title: 'Guild War',
      noti_push_content: 'Guild war sedang berlangsung, ayo ikut!'
    },
    clan_war_opening_info: [0, 1, 2].map((phase) => ({
      season_id: 1,
      phase_type: phase,
      start_time: start + phase * 7 * DAY,
      end_time: Math.min(end, start + (phase + 1) * 7 * DAY)
    })),
    clan_war_award: [1, 2, 3].map((level) => ({
      award_level: level,
      award_bound: level * 100,
      end_award: [{ award_type: 2, award_id: 0, award_num: 1000 * level, award_max_num: 1000 * level, award_expire_time: 0 }]
    })),
    personal_awards: {
      awards: [{ award_type: 2, award_id: 0, award_num: 500, award_max_num: 500, award_expire_time: 0 }]
    }
  };
}

function clanWarMembers(account, clanId) {
  return clanMemberAccounts(account, clanId).map((acc, i) => ({
    member_id: Number(acc.uid),
    member_type: i === 0 ? 1 : 0,
    has_prepared: true
  }));
}

function handleGetClanWarTeamInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const clanId = clanIdOf(reqObj, account);
  const b = activity.bucket();
  const teamArms = 320 + (b % 240);
  return {
    members_info: clanWarMembers(account, clanId),
    // Reflect the once-per-week claim marker: after claiming, the personal
    // award button must render claimed/disabled (also after relog, since
    // the marker persists on the account document).
    member_award_status: {
      award_arms: 40 + (b % 60),
      has_claimed_award: hasClaimedThisWeek(account, 'clan_war_personal')
    },
    team_award: {
      award_arms: teamArms,
      // Levels whose award_bound (level*100, see GetClanWarBasicInfo) the
      // team arms have reached; claiming is deduped per level per week.
      awarded_level: { awarded_level: [1, 2, 3].filter((lv) => teamArms >= lv * 100) }
    },
    team_id: clanId || Number(account.uid)
  };
}

function handleGetClanWarTeamMemberStatus(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const clanId = clanIdOf(reqObj, account);
  const b = activity.bucket();
  return {
    clan_war_member_status: clanMemberAccounts(account, clanId).map((acc, i) => ({
      account_id: Number(acc.uid),
      personal_arms: 30 + ((b + i * 17) % 90),
      kills: 5 + ((b + i * 7) % 40)
    }))
  };
}

function handleCheckAccountIsMemberOfClanWarTeam(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const clanId = clanIdOf(reqObj, account);
  return { is_member_of_clan_war_team: !!clanId };
}

function handleApproveJoinClanWarTeamInvitation(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  return { members_info: clanWarMembers(account, clanIdOf(reqObj, account)) };
}

// Once-per-week coin claim marker on the caller (no repeat farming).
// The marker lives in account.ff22_dummy_social.claims, which is part of
// the persisted account document, so claimed state survives relog.
function weekKey() { return Math.floor(nowSec() / (7 * DAY)); }

function hasClaimedThisWeek(account, key) {
  const s = activity.socialState(account);
  return !!(s.claims && typeof s.claims === 'object' && s.claims[key] === weekKey());
}

function claimedAt(account, key) {
  const s = activity.socialState(account);
  const at = s.claims_at && typeof s.claims_at === 'object' ? Number(s.claims_at[key] || 0) : 0;
  return at || nowSec();
}

function claimOnce(account, key, coins) {
  const s = activity.socialState(account);
  if (!s.claims || typeof s.claims !== 'object') s.claims = {};
  if (!s.claims_at || typeof s.claims_at !== 'object') s.claims_at = {};
  const week = weekKey();
  if (s.claims[key] === week) return 0;
  s.claims[key] = week;
  s.claims_at[key] = nowSec();
  account.coins = Math.max(0, Number(account.coins || 0)) + coins;
  return coins;
}

// Team award: Empty ack, but grant + dedupe per award_level per week
// (end_award in GetClanWarBasicInfo is 1000*level coins). Previously this
// was a bare ack: no grant, no marker, button stayed claimable forever.
function handleClaimClanWarTeamAward(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const level = Math.min(3, Math.max(1, Math.trunc(Number(reqObj && reqObj.award_level) || 1)));
  const coins = claimOnce(account, `clan_war_team_${level}`, 1000 * level);
  if (coins) ctx.savePlayer();
  ctx.logger.info(`[dummy] ClaimClanWarTeamAward uid=${account.uid} level=${level} coins=+${coins}`);
  return {};
}

function handleClaimClanWarPersonalAward(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const coins = claimOnce(account, 'clan_war_personal', 500);
  if (coins) ctx.savePlayer();
  return {
    award_data: { items: [], coins, gems: 0, exps: 0, activeness: 0, accelerators: 0 }
  };
}

function handleGetClanRaceInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const clanId = clanIdOf(reqObj, account);
  const info = dummy.dummyClanInfoById(clanId, account);
  const { start, end } = liveWindow();
  const racePoint = info ? info.race_point : Number((account.clan && account.clan.points) || 0);
  const stage = 1 + (Math.floor(racePoint / 1000) % 3);
  return {
    stage,
    is_open: true,
    rewards: [1, 2, 3].map((stage) => ({
      stage_id: stage,
      min_race_point: stage * 500,
      race_point_cost: stage * 100,
      reward_honor: stage * 200,
      all_member_award: { award_type: 2, award_id: 0, award_num: 300 * stage, award_max_num: 300 * stage, award_expire_time: 0 },
      unlock_award: { award_type: 2, award_id: 0, award_num: 100 * stage, award_max_num: 100 * stage, award_expire_time: 0 }
    })),
    race_point: racePoint,
    latest_race_week_id: weekKey(),
    // The caller's own exchange row appears once they claimed this week;
    // that is the only claimed signal CSGetClanRaceInfoRes carries.
    exchange_info: [
      ...(hasClaimedThisWeek(account, 'clan_race')
        ? [{ account_id: Number(account.uid), stage, exchange_at: claimedAt(account, 'clan_race') }]
        : []),
      ...clanMemberAccounts(account, clanId)
        .filter((acc) => Number(acc.uid) !== Number(account.uid))
        .slice(0, 3).map((acc, i) => ({
          account_id: Number(acc.uid),
          stage: 1,
          exchange_at: nowSec() - (i + 1) * 3600
        }))
    ],
    clan_race_open_info: { start_time: start, end_time: end }
  };
}

// Clan race award: Empty ack, grant all_member_award (300*stage coins,
// matching GetClanRaceInfo rewards) once per week. Previously a bare ack.
function handleClaimClanRaceAward(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const clanId = clanIdOf(reqObj, account);
  const info = dummy.dummyClanInfoById(clanId, account);
  const racePoint = info ? info.race_point : Number((account.clan && account.clan.points) || 0);
  const stage = 1 + (Math.floor(racePoint / 1000) % 3);
  const coins = claimOnce(account, 'clan_race', 300 * stage);
  if (coins) ctx.savePlayer();
  ctx.logger.info(`[dummy] ClaimClanRaceAward uid=${account.uid} stage=${stage} coins=+${coins}`);
  return {};
}

// Deterministic lucky bags from the 4 dummy guild captains.
function luckyBags(account) {
  const day = Math.floor(nowSec() / DAY);
  return dummy.dummyClanInfos(account).map((info, i) => ({
    clan_id: info.clan_id,
    bag_id: 880100001 + (day % 1000) * 10 + i,
    creater_id: info.captain_id,
    created_at: nowSec() - (i + 1) * 1800,
    total_num: 10,
    taken_num: 2 + i,
    reason: 1,
    level: info.clan_level
  }));
}

// Caller's own draws today, persisted with opened_at so GetClanLuckyBagsInfo
// can report them (the client disables a bag the caller already drew).
// Legacy dedupe list s.lucky_bag_drawn ("day:bagId") is still honoured.
function callerBagDraws(account) {
  const s = activity.socialState(account);
  const day = Math.floor(nowSec() / DAY);
  const out = new Map();
  if (Array.isArray(s.lucky_bag_draws)) {
    for (const d of s.lucky_bag_draws) {
      if (d && Number(d.day) === day && Number(d.bag_id)) {
        out.set(Number(d.bag_id), {
          account_id: Number(account.uid),
          bag_id: Number(d.bag_id),
          opened_at: Number(d.opened_at || nowSec()),
          level: Number(d.level || 1)
        });
      }
    }
  }
  if (Array.isArray(s.lucky_bag_drawn)) {
    for (const key of s.lucky_bag_drawn) {
      const [d, bagId] = String(key).split(':');
      if (Number(d) === day && Number(bagId) && !out.has(Number(bagId))) {
        out.set(Number(bagId), {
          account_id: Number(account.uid), bag_id: Number(bagId),
          opened_at: nowSec(), level: 1
        });
      }
    }
  }
  return out;
}

function handleGetClanLuckyBagsInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const mine = callerBagDraws(account);
  const bags = luckyBags(account).map((bag) => ({
    ...bag,
    taken_num: Math.min(bag.total_num, bag.taken_num + (mine.has(bag.bag_id) ? 1 : 0))
  }));
  const s = activity.socialState(account);
  const dummyDraws = bags.slice(0, 2)
    .filter((bag) => !mine.has(bag.bag_id))
    .map((bag, i) => ({
      account_id: bag.creater_id,
      bag_id: bag.bag_id,
      opened_at: nowSec() - (i + 1) * 900,
      level: bag.level
    }));
  return {
    lucky_bags: bags,
    draws: [...mine.values(), ...dummyDraws],
    big_lucky_bags: bags.slice(0, 1),
    drew_big_lucky_bags: bags.length && mine.has(bags[0].bag_id) ? [mine.get(bags[0].bag_id)] : [],
    total_points: Math.max(0, Number(s.lucky_bag_points || 0)),
    countdown_to_this_cycle: DAY - (nowSec() % DAY),
    is_reach_max_draw_num: bags.length > 0 && bags.every((bag) => mine.has(bag.bag_id)),
    batch_draw_lucky_bag_max_counts: 5
  };
}

function drawBag(account, bagId) {
  const s = activity.socialState(account);
  if (!Array.isArray(s.lucky_bag_drawn)) s.lucky_bag_drawn = [];
  if (!Array.isArray(s.lucky_bag_draws)) s.lucky_bag_draws = [];
  const day = Math.floor(nowSec() / DAY);
  const key = `${day}:${bagId}`;
  if (s.lucky_bag_drawn.includes(key)) return 0;
  s.lucky_bag_drawn.push(key);
  if (s.lucky_bag_drawn.length > 60) s.lucky_bag_drawn = s.lucky_bag_drawn.slice(-60);
  const bag = luckyBags(account).find((b) => b.bag_id === Number(bagId));
  s.lucky_bag_draws.push({
    day, bag_id: Number(bagId), opened_at: nowSec(), level: bag ? bag.level : 1
  });
  if (s.lucky_bag_draws.length > 60) s.lucky_bag_draws = s.lucky_bag_draws.slice(-60);
  const coins = 100;
  account.coins = Math.max(0, Number(account.coins || 0)) + coins;
  s.lucky_bag_points = Math.max(0, Number(s.lucky_bag_points || 0)) + 10;
  return coins;
}

function handleDrawClanLuckyBag(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const bagId = Number((reqObj && reqObj.bag_id) || luckyBags(account)[0].bag_id);
  const coins = drawBag(account, bagId);
  if (coins) ctx.savePlayer();
  const s = activity.socialState(account);
  return {
    account_id: Number(account.uid),
    bag_id: bagId,
    award_data: { items: [], coins, gems: 0, exps: 0, activeness: 0, accelerators: 0 },
    awarded_points: coins ? 10 : 0,
    total_points: Math.max(0, Number(s.lucky_bag_points || 0)),
    lucky_bag_type: Number((reqObj && reqObj.luck_bag_type) || 0),
    is_double: false
  };
}

function handleBatchDrawClanLuckyBag(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const infos = Array.isArray(reqObj && reqObj.bag_infos) && reqObj.bag_infos.length
    ? reqObj.bag_infos
    : luckyBags(account).map((b) => ({ bag_id: b.bag_id }));
  let coins = 0;
  const bagIds = [];
  for (const info of infos.slice(0, 5)) {
    const bagId = Number(info && info.bag_id);
    if (!bagId) continue;
    bagIds.push(bagId);
    coins += drawBag(account, bagId);
  }
  if (coins) ctx.savePlayer();
  const s = activity.socialState(account);
  return {
    result_infos: [{ result_type: 0, bag_ids: bagIds }],
    awarded_points: coins ? (coins / 100) * 10 : 0,
    total_points: Math.max(0, Number(s.lucky_bag_points || 0)),
    award_datas: { items: [], coins, gems: 0, exps: 0, activeness: 0, accelerators: 0 },
    is_double: false,
    is_reach_max_draw_num: (() => {
      const mine = callerBagDraws(account);
      const all = luckyBags(account);
      return all.length > 0 && all.every((bag) => mine.has(bag.bag_id));
    })(),
    batch_draw_lucky_bag_max_counts: 5,
    is_reach_batch_draw_lucky_bag_max_counts: false
  };
}

function handleExtendClanScale(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const clanId = clanIdOf(reqObj, account);
  let capacity = 50;
  let extended = 0;
  if (account.clan && Number(account.clan.id) === clanId && clanId) {
    capacity = Math.min(100, Math.max(50, Number(account.clan.capacity || 50)) + 10);
    account.clan.capacity = capacity;
    extended = Math.max(0, Math.floor((capacity - 50) / 10));
    ctx.savePlayer();
  } else if (dummy.isDummyClanId(clanId)) {
    capacity = dummy.dummyClanInfoById(clanId, account).capacity;
  }
  return { clan_id: clanId, capacity, extended_times: extended };
}

function handleExchangeClanBadge(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  return {
    exchange_badge_id: Number((reqObj && reqObj.exchange_item_id) || 0),
    expire_time: nowSec() + 30 * DAY
  };
}

const ack = (reqObj, ctx) => {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  return {};
};

// ---------------------------------------------------------------------------
// Event tab (liveops; not dummy-gated)
// ---------------------------------------------------------------------------
function handleGetGameBonusEventDesc(reqObj, ctx) {
  const { start, end } = liveWindow();
  const region = (ctx.account && ctx.account.region) || DEFAULT_REGION;
  const modes = [
    { id: 1, match_mode: 1, game_mode: 1, map_id: 1, group_mode: 3 },
    { id: 2, match_mode: 1, game_mode: 15, map_id: 1, group_mode: 3 },
    { id: 3, match_mode: 1, game_mode: 24, map_id: 1, group_mode: 3 }
  ];
  return {
    game_bonus_events: modes.map((m) => ({
      region,
      ...m,
      exp_bonus: 100,
      gold_bonus: 100,
      gold_limit: 1000,
      debris_limit: 100,
      start_time: fmtTs(start),
      end_time: fmtTs(end),
      start_timestamp: start,
      end_timestamp: end
    }))
  };
}

function handleGetTopupEventInfo(reqObj, ctx) {
  const { start, end } = liveWindow();
  const region = (ctx.account && ctx.account.region) || DEFAULT_REGION;
  return {
    mystery_bonus: {
      bonus_max: 500,
      start_time: fmtTs(start),
      end_time: fmtTs(end),
      start_time_stamp: start,
      end_time_stamp: end,
      bonus_percent: 100,
      bonus_topup_times: 1
    },
    diamond_spend_event: {
      descs: [100, 300, 500].map((diamond, i) => ({
        region,
        id: i + 1,
        price_tier: i + 1,
        tier_diamond_min: diamond,
        price: diamond,
        start_time_stamp: start,
        end_time_stamp: end,
        item_id: 0,
        rebate_id: i + 1,
        diamond_num: Math.floor(diamond / 2)
      })),
      topup_times: 0
    }
  };
}

function handleGetLimitedEventOpenInfo(reqObj, ctx) {
  const { start, end } = liveWindow();
  const poster = posterUrl(ctx);
  const titles = ['Daily Missions', 'Weekly Grind', 'Diamond Trials', 'Rank Push'];
  return {
    open_infos: titles.map((_, i) => ({
      event_id: 101 + i,
      event_state: 1,
      start_time: fmtTs(start),
      end_time: fmtTs(end),
      start_timestamp: start,
      end_timestamp: end
    })),
    cdns: titles.map((_, i) => ({
      event_id: 101 + i, lanuage: 'default', cdn_type: 1, url: poster
    })),
    entries: titles.map((title, i) => ({
      event_id: 101 + i,
      entry_id: i + 1,
      start_time: fmtTs(start),
      end_time: fmtTs(end),
      start_timestamp: start,
      end_timestamp: end,
      entry_icon: poster,
      title,
      go_pos: '101',
      web_url: '',
      is_main_activity: i === 0 ? '1' : '0',
      cdn_image: poster,
      award_icon: poster,
      title_cdn: poster,
      award_bg_cdn: poster,
      title_language: 'default',
      is_push_show: true,
      sub_go_pos: ''
    })),
    entrances: titles.map((_, i) => ({
      event_id: 101 + i,
      entrance_id: i + 1,
      start_timestamp: start,
      end_timestamp: end,
      display: true,
      is_open: true,
      cdn: poster,
      go_pos: 101,
      sub_go_pos: ''
    })),
    movies: []
  };
}

function handleGetCustomEventOpenInfo(reqObj, ctx) {
  const { start, end } = liveWindow();
  const poster = posterUrl(ctx);
  return {
    open_info: {
      custom_event_id: 1,
      template_id: 1,
      event_state: 1,
      start_time: fmtTs(start),
      end_time: fmtTs(end),
      start_timestamp: start,
      end_timestamp: end,
      cdn_url: poster
    },
    entrances: [{
      custom_event_id: 1,
      priority: 1,
      entrance_type: 1,
      start_timestamp: start,
      end_timestamp: end,
      display: true,
      is_open: true,
      cdn_id: 1,
      disable_cdn_id: 0,
      go_pos: 101,
      param: ''
    }],
    templates: [{
      custom_event_id: 1, config_key: 'ff22_lan_event',
      param1: '', param2: '', param3: '', param4: ''
    }],
    locs: [
      { loc_id: 1, language: 'id', content: 'Event FF22 LAN', color: '#FFD54F' },
      { loc_id: 1, language: 'en', content: 'FF22 LAN Event', color: '#FFD54F' }
    ],
    cdns: [{ cdn_id: 1, language: 'default', cdn_url: poster }]
  };
}

function handleGetBigEventTokenTipsDesc(reqObj, ctx) {
  const eventId = Number((reqObj && reqObj.event_id) || 101);
  return {
    descs: [{
      id: 1,
      token_id: 1,
      way: 'Selesaikan misi event harian dan mingguan di tab Event.',
      go_pos: 101,
      event_id: eventId,
      sub_go_pos: ''
    }]
  };
}

// Festival attendance: persistent signed-day progress on the account
// (account.ff22_festival_attendance), mirroring the base 7-day attendance
// semantics. Previously only "signed today" was stored, so yesterday's
// check-in vanished from the UI, sign-in could be repeated the same day
// with a success message, and the displayed coin award was never granted.
function festivalAttendanceState(account) {
  const today = Math.floor(nowSec() / DAY);
  if (!account.ff22_festival_attendance || typeof account.ff22_festival_attendance !== 'object') {
    account.ff22_festival_attendance = { signed_days: [], last_sign_day: 0 };
    // Migrate the legacy single-day marker (count unknown; assume 1 day).
    const legacy = Number(account.ff22_festival_signin_day || 0);
    if (legacy) {
      account.ff22_festival_attendance.signed_days = [1];
      account.ff22_festival_attendance.last_sign_day = legacy;
    }
  }
  const st = account.ff22_festival_attendance;
  if (!Array.isArray(st.signed_days)) st.signed_days = [];
  st.signed_days = [...new Set(st.signed_days.map(Number).filter((d) => d >= 1 && d <= 7))];
  st.last_sign_day = Number(st.last_sign_day || 0);
  // New 7-day cycle once day 7 was signed on a prior day.
  if (st.signed_days.length >= 7 && st.last_sign_day && st.last_sign_day !== today) {
    st.signed_days = [];
  }
  return { state: st, today, isSignedToday: st.last_sign_day === today };
}

function handleGetFestivalAttendanceInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  const { start, end } = liveWindow();
  const signedDays = new Set();
  let signed = false;
  if (account) {
    const f = festivalAttendanceState(account);
    for (const d of f.state.signed_days) signedDays.add(d);
    signed = f.isSignedToday;
  }
  return {
    attendance: [1, 2, 3, 4, 5, 6, 7].map((day) => ({
      id: day,
      signed: signedDays.has(day) ? 1 : 0,
      awards: [{ award_type: 2, award_id: 0, award_num: 100 * day, award_max_num: 100 * day, award_expire_time: 0 }],
      drop_max_num: 1
    })),
    is_signed_today: signed,
    act_text1: 'Check-in festival FF22 LAN',
    act_text2: 'Masuk setiap hari untuk hadiah.',
    act_text3: '',
    start_time: start,
    end_time: end,
    is_in_attendance_time: true,
    festival_item_id1: 0,
    festival_item_id2: 0
  };
}

function handleFestivalAttendanceSignin(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return { act_text1: 'Check-in festival FF22 LAN' };
  const { state, today, isSignedToday } = festivalAttendanceState(account);
  if (isSignedToday) {
    // Already claimed today: no second grant, button stays signed/disabled.
    return { act_text1: 'Sudah check-in hari ini. Sampai jumpa besok!' };
  }
  const nextDay = Math.min(7, state.signed_days.length + 1);
  state.signed_days.push(nextDay);
  state.last_sign_day = today;
  account.ff22_festival_signin_day = today; // legacy marker kept in sync
  const coins = 100 * nextDay; // matches the award shown in the info list
  account.coins = Math.max(0, Number(account.coins || 0)) + coins;
  ctx.savePlayer();
  ctx.logger.info(`[event] FestivalAttendanceSignin uid=${account.uid} day=${nextDay} coins=+${coins}`);
  return { act_text1: 'Check-in berhasil. Sampai jumpa besok!' };
}

// Bingo: claimed rewards persist per week on the account
// (account.ff22_bingo). Previously GetBingoRewardsInfo hardcoded
// awarded:false and the claim endpoint (GetBingoRewards) was not
// registered at all, so the generic stub acked {} and the button
// never changed. Award coins match bingo_rewards_info in events/index.js
// (100 * level, ids/levels 1..3).
function bingoState(account) {
  if (!account.ff22_bingo || typeof account.ff22_bingo !== 'object') {
    account.ff22_bingo = { week: weekKey(), claimed: [], flipped: [] };
  }
  const st = account.ff22_bingo;
  if (st.week !== weekKey()) { st.week = weekKey(); st.claimed = []; st.flipped = []; }
  if (!Array.isArray(st.claimed)) st.claimed = [];
  if (!Array.isArray(st.flipped)) st.flipped = [];
  return st;
}

function bingoRewardsList(account) {
  const claimed = account ? new Set(bingoState(account).claimed.map(Number)) : new Set();
  return [1, 2, 3].map((id) => ({ rewards_id: id, awarded: claimed.has(id) }));
}

function handleGetBingoRewardsInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  return {
    rewards: bingoRewardsList(account),
    init_awards: { items: [], coins: 0, gems: 0, exps: 0, activeness: 0, accelerators: 0 }
  };
}

function handleGetBingoRewards(reqObj, ctx) {
  const account = requireAccount(ctx);
  const id = Math.trunc(Number(reqObj && reqObj.id) || 0);
  const empty = { items: [], coins: 0, gems: 0, exps: 0, activeness: 0, accelerators: 0 };
  if (!account || id < 1 || id > 3) return { id, rewards: empty };
  const st = bingoState(account);
  if (st.claimed.map(Number).includes(id)) {
    // Already claimed this week: reject the repeat, grant nothing.
    return { id, rewards: empty };
  }
  st.claimed.push(id);
  const coins = 100 * id;
  account.coins = Math.max(0, Number(account.coins || 0)) + coins;
  ctx.savePlayer();
  ctx.logger.info(`[event] GetBingoRewards uid=${account.uid} id=${id} coins=+${coins}`);
  return { id, rewards: { ...empty, coins } };
}

function handleFlipBingo(reqObj, ctx) {
  const account = requireAccount(ctx);
  const activityId = Math.trunc(Number(reqObj && reqObj.activity_id) || 0);
  if (account && activityId) {
    const st = bingoState(account);
    if (!st.flipped.map(Number).includes(activityId)) {
      st.flipped.push(activityId);
      ctx.savePlayer();
    }
  }
  return { activity_id: activityId, rewards: bingoRewardsList(account) };
}

function handleFinishBingoActivity(reqObj, ctx) {
  const account = requireAccount(ctx);
  const activityId = Math.trunc(Number(reqObj && reqObj.activity_id) || 0);
  if (account && activityId) {
    const st = bingoState(account);
    if (!st.flipped.map(Number).includes(activityId)) {
      st.flipped.push(activityId);
      ctx.savePlayer();
    }
  }
  return {};
}

module.exports = {
  endpoints: [
    { endpoint: 'GetRecommendedPlayersByCondition', reqType: 'CSGetRecommandedFriendsByCdtReq', resType: 'CSGetRecommendedFriendsByCdtRes', handler: handleGetRecommendedPlayersByCondition },
    { endpoint: 'GetPlatformFriends', reqType: 'CSGetPlatformFriendListReq', resType: 'AccountFriendRes', handler: handleGetPlatformFriends },
    { endpoint: 'GetPlatformFriendIDs', reqType: 'CSGetPlatformFriendListReq', resType: 'AccountIDSlice', handler: handleGetPlatformFriendIDs },
    { endpoint: 'GetSpecialFriendList', reqType: 'CSGetSpecialFriendListReq', resType: 'CSGetSpecialFriendListRes', handler: handleGetSpecialFriendList },
    { endpoint: 'GetSpecialFriendsState', reqType: 'CSGetSpecialFriendsStateReq', resType: 'CSGetSpecialFriendsStateRes', handler: handleGetSpecialFriendsState },
    { endpoint: 'GetAccountSpecialFriendApps', reqType: null, resType: 'CSGetAccountSpecialFriendAppsRes', handler: handleGetAccountSpecialFriendApps },
    { endpoint: 'DeclineSpecialFriendRequest', reqType: 'CSDeclineSpecialFriendReq', resType: 'Empty', handler: (r, c) => specialRelationAck(r, c, true) },
    { endpoint: 'ConfirmSpecialRelationRequest', reqType: 'CSConfirmSpecialRelationReq', resType: 'Empty', handler: (r, c) => specialRelationAck(r, c, false) },
    { endpoint: 'CreateOrDismissSpecialRelation', reqType: 'CSCreateOrDismissSpecialRelationReq', resType: 'Empty', handler: (r, c) => specialRelationAck(r, c, !(r && r.is_create)) },
    { endpoint: 'GetRecommendedMentorList', reqType: null, resType: 'CSGetRecommendedMentorListRes', handler: handleGetRecommendedMentorList },
    { endpoint: 'GetRecommendedStudentList', reqType: null, resType: 'CSGetRecommendedStudentListRes', handler: handleGetRecommendedStudentList },
    { endpoint: 'DeclineAllFriendRequests', reqType: null, resType: 'Empty', handler: handleDeclineAllFriendRequests },
    { endpoint: 'SetFriendAlias', reqType: 'CSSetFriendAliasReq', resType: 'AccountFriendRes', handler: handleSetFriendAlias },
    { endpoint: 'RemoveFriendAlias', reqType: 'CSRemoveFriendAliasReq', resType: 'AccountFriendRes', handler: handleRemoveFriendAlias },
    { endpoint: 'GetClanWarBasicInfo', reqType: null, resType: 'CSClanWarBasicInfoRes', handler: handleGetClanWarBasicInfo },
    { endpoint: 'GetClanWarTeamInfo', reqType: 'CSClanIDReq', resType: 'CSClanWarTeamInfoRes', handler: handleGetClanWarTeamInfo },
    { endpoint: 'GetClanWarTeamMemberStatus', reqType: 'CSClanIDReq', resType: 'CSGetClanWarTeamMemberStatusRes', handler: handleGetClanWarTeamMemberStatus },
    { endpoint: 'CheckAccountIsMemberOfClanWarTeam', reqType: 'CSCheckClanWarTeamMemberReq', resType: 'CSCheckClanWarTeamMemberRes', handler: handleCheckAccountIsMemberOfClanWarTeam },
    { endpoint: 'PrepareForClanWar', reqType: 'CSPrepareForClanWarReq', resType: 'Empty', handler: ack },
    { endpoint: 'QuitClanWarTeam', reqType: 'CSClanIDReq', resType: 'Empty', handler: ack },
    { endpoint: 'InviteToClanWarTeam', reqType: 'CSInviteToClanWarTeamReq', resType: 'Empty', handler: ack },
    { endpoint: 'ApproveJoinClanWarTeamInvitation', reqType: 'CSApproveJoinClanWarTeamReq', resType: 'CSApproveJoinClanWarTeamInvitationRes', handler: handleApproveJoinClanWarTeamInvitation },
    { endpoint: 'ClaimClanWarTeamAward', reqType: 'CSClaimClanWarTeamAwardReq', resType: 'Empty', handler: handleClaimClanWarTeamAward },
    { endpoint: 'ClaimClanWarPersonalAward', reqType: 'CSClanIDReq', resType: 'CSClaimClanWarPersonalAwardRes', handler: handleClaimClanWarPersonalAward },
    { endpoint: 'GetClanRaceInfo', reqType: 'CSClanIDReq', resType: 'CSGetClanRaceInfoRes', handler: handleGetClanRaceInfo },
    { endpoint: 'ClaimClanRaceAward', reqType: 'CSClanIDReq', resType: 'Empty', handler: handleClaimClanRaceAward },
    { endpoint: 'GetClanLuckyBagsInfo', reqType: 'CSClanIDReq', resType: 'CSGetClanLuckyBagInfoRes', handler: handleGetClanLuckyBagsInfo },
    { endpoint: 'DrawClanLuckyBag', reqType: 'CSDrawClanLuckyBagReq', resType: 'CSDrawClanLuckyBagRes', handler: handleDrawClanLuckyBag },
    { endpoint: 'BatchDrawClanLuckyBag', reqType: 'CSBatchDrawClanLuckyBagReq', resType: 'CSBatchDrawClanLuckyBagRes', handler: handleBatchDrawClanLuckyBag },
    { endpoint: 'ExtendClanScale', reqType: 'CSClanIDReq', resType: 'CSExtendClanScaleRes', handler: handleExtendClanScale },
    { endpoint: 'ExchangeClanBadge', reqType: 'CSExchangeClanBadgeReq', resType: 'CSExchangeClanBadgeRes', handler: handleExchangeClanBadge },
    { endpoint: 'GetGameBonusEventDesc', reqType: null, resType: 'CSGetGameBonusEventDescRes', handler: handleGetGameBonusEventDesc },
    { endpoint: 'GetTopupEventInfo', reqType: 'CSTopupEventInfoReq', resType: 'CSTopupEventInfoRes', handler: handleGetTopupEventInfo },
    { endpoint: 'GetLimitedEventOpenInfo', reqType: 'Empty', resType: 'CSGetLimitedEventOpenInfoRes', handler: handleGetLimitedEventOpenInfo },
    { endpoint: 'GetCustomEventOpenInfo', reqType: null, resType: 'CSGetCustomEventOpenInfoRes', handler: handleGetCustomEventOpenInfo },
    { endpoint: 'GetBigEventTokenTipsDesc', reqType: 'CSGetBigEventTokenTipsDescReq', resType: 'CSGetBigEventTokenTipsDescRes', handler: handleGetBigEventTokenTipsDesc },
    { endpoint: 'GetFestivalAttendanceInfo', reqType: 'Empty', resType: 'CSGetFestivalAttendanceInfoRes', handler: handleGetFestivalAttendanceInfo },
    { endpoint: 'FestivalAttendanceSignin', reqType: 'Empty', resType: 'CSFestivalAttendanceSigninRes', handler: handleFestivalAttendanceSignin },
    { endpoint: 'GetBingoRewardsInfo', reqType: 'Empty', resType: 'CSGetBingoRewardsInfoRes', handler: handleGetBingoRewardsInfo },
    { endpoint: 'GetBingoRewards', reqType: 'CSGetBingoRewardsReq', resType: 'CSGetBingoRewardsRes', handler: handleGetBingoRewards },
    { endpoint: 'FlipBingo', reqType: 'CSFlipBingoReq', resType: 'CSFlipBingoRes', handler: handleFlipBingo },
    { endpoint: 'FinishBingoActivity', reqType: 'CSFinishBingoActivityReq', resType: 'Empty', handler: handleFinishBingoActivity }
  ]
};

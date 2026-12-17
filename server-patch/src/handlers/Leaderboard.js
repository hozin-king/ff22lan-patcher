/**
 * Leaderboard  (Leaderboard, MajorGetGlobalLeaderboard)
 *
 * Live local LAN server leaderboard backed by SQLite `accounts` across
 * BR Ranking Points, Kills, Wins, and Elite Pass Badges.
 */

'use strict';

const accounts = require('../db/accounts');
const { requireAccount } = require('./_shared');
const { resolveRankSeason, normalizeAccountRank, defaultSeasonStats } = require('../db/rank');
const dummy = require('./_dummy');

function scoreForAccount(acc, mainType) {
  const nr = normalizeAccountRank(acc);
  const st = defaultSeasonStats(acc);
  switch (Number(mainType || 1)) {
    case 2: // RANKING_KILLS
    case 4: // CASUAL_KILLS
      return Number(st.kills || 0);
    case 3: // RANKING_WIN_COUNT
    case 5: // CASUAL_WIN_COUNT
      return Number(st.wins || 0);
    case 6: // ELITEPASS_BADGE
      return Number(acc.ep_badge_count || 0);
    case 1: // RANKING_SCORE
    default:
      return nr.points;
  }
}

function toLeaderboardItem(acc, pos, mainType, seasonId) {
  const nr = normalizeAccountRank(acc);
  const st = defaultSeasonStats(acc);
  const si = (acc && acc.selected_items) || {};
  const score = scoreForAccount(acc, mainType);
  return {
    account_id: Number(acc.uid),
    score,
    pos,
    account_profile: {
      basic_info: {
        account_id: Number(acc.uid),
        account_type: ((Number(acc.account_type) || 0) & ~64) | (acc.v_badge ? 64 : 0),
        nickname: acc.nickname || `Player_${acc.uid}`,
        region: acc.region || 'BR',
        level: Number(acc.level || 1),
        exp: Number(acc.exp || 0),
        banner_id: Number(si.banner_id || 0),
        head_pic: Number(si.head_pic || 0),
        clan_name: (acc.clan && acc.clan.name) || '',
        rank: nr.rank,
        ranking_points: nr.points,
        role: ((Number(acc.role) || 0) & ~64) | (acc.v_badge ? 64 : 0),
        has_elite_pass: !!acc.elite_pass,
        badge_cnt: Number(acc.ep_badge_count || 0),
        badge_id: Number(acc.ep_badge_id || 1001000021),
        season_id: seasonId,
        liked: Number(acc.liked || 0),
        show_rank: nr.showRank,
        max_rank: nr.maxRank,
        max_ranking_points: nr.maxPoints
      },
      stat: {
        account_id: Number(acc.uid),
        games_played: st.games_played,
        wins: st.wins,
        kills: st.kills,
        detailed_stats: '',
        is_cs_ranking: false
      },
      rank: nr.rank,
      ranking_points: nr.points
    }
  };
}

function loadAllLanAccounts() {
  try {
    const rows = accounts.db.prepare('SELECT account_id, state FROM accounts WHERE state IS NOT NULL LIMIT 200').all();
    const out = [];
    for (const r of rows) {
      try {
        const s = JSON.parse(r.state);
        if (s && (s.uid || r.account_id)) {
          s.uid = Number(s.uid || r.account_id);
          out.push(s);
        }
      } catch (_) {}
    }
    return out;
  } catch (_) {
    return [];
  }
}

function buildLeaderboardResponse(callerAccount, reqObj = {}) {
  const mainType = Number(reqObj.main_type || 1);
  const pageIndex = Math.max(0, Math.trunc(Number(reqObj.page_index || 0)));
  const pageSize = Math.min(100, Math.max(10, Math.trunc(Number(reqObj.page_size || 50))));
  const season = resolveRankSeason();

  const all = loadAllLanAccounts();
  if (callerAccount && !all.some((a) => Number(a.uid) === Number(callerAccount.uid))) {
    all.push(callerAccount);
  }
  // FF22_DUMMY: dummy players join the player leaderboard (real accounts
  // win on id collision, which cannot happen with the reserved id space).
  if (dummy.enabled()) {
    const seen = new Set(all.map((a) => Number(a.uid)));
    for (const acc of dummy.dummyAccounts(callerAccount && callerAccount.region)) {
      if (!seen.has(Number(acc.uid))) { all.push(acc); seen.add(Number(acc.uid)); }
    }
  }

  const ranked = all
    .map((acc) => ({ acc, score: scoreForAccount(acc, mainType) }))
    .sort((a, b) => (b.score - a.score) || (Number(a.acc.uid) - Number(b.acc.uid)));

  const items = ranked
    .slice(pageIndex * pageSize, (pageIndex + 1) * pageSize)
    .map((entry, idx) => toLeaderboardItem(entry.acc, pageIndex * pageSize + idx + 1, mainType, season.seasonId));

  let selfItem;
  if (callerAccount) {
    const myIdx = ranked.findIndex((x) => Number(x.acc.uid) === Number(callerAccount.uid));
    const myPos = myIdx >= 0 ? myIdx + 1 : ranked.length + 1;
    selfItem = toLeaderboardItem(callerAccount, myPos, mainType, season.seasonId);
  } else {
    selfItem = items[0] || undefined;
  }

  return {
    items,
    ...(selfItem ? { self: selfItem } : {}),
    leaderboard_size: ranked.length
  };
}

/**
 * Clan leaderboard (LeaderboardMainType 1001..1004). The client decodes
 * these replies as ClanLeaderboardRes, NOT AccountLeaderboardRes, but the
 * router encodes with the module's fixed resType — so for clan types we
 * encode ClanLeaderboardRes ourselves and write the response directly
 * (ctx.res, same escape hatch MajorLogin uses). Real guilds are derived
 * from stored accounts; dummy guilds merge in when FF22_DUMMY=1.
 */
function buildClanLeaderboardResponse(callerAccount, reqObj = {}) {
  const mainType = Number(reqObj.main_type || 1001);
  const pageIndex = Math.max(0, Math.trunc(Number(reqObj.page_index || 0)));
  const pageSize = Math.min(100, Math.max(10, Math.trunc(Number(reqObj.page_size || 50))));

  const byClanId = new Map();
  if (dummy.enabled()) {
    dummy.dummyClanInfos(callerAccount).forEach((info, ci) => {
      byClanId.set(Number(info.clan_id), { info, score: dummy.dummyClanScore(ci, mainType) });
    });
  }
  // Real guilds from real accounts (skip dummy ids: dummy rows above win,
  // and a caller who joined a dummy guild must not double-count it).
  const realAccounts = loadAllLanAccounts();
  if (callerAccount && !realAccounts.some((a) => Number(a.uid) === Number(callerAccount.uid))) {
    realAccounts.push(callerAccount);
  }
  for (const acc of realAccounts) {
    const clan = acc && acc.clan;
    if (!clan || !clan.id || dummy.isDummyClanId(clan.id)) continue;
    const clanId = Number(clan.id);
    const members = Array.isArray(clan.members) ? clan.members : [];
    const existing = byClanId.get(clanId);
    const memberNum = Math.max(members.length, existing ? existing.info.member_num : 0, 1);
    byClanId.set(clanId, {
      info: {
        clan_id: clanId,
        clan_name: clan.name || '',
        captain_id: Number(clan.captain_id || acc.uid || 0),
        clan_level: Number(clan.level) || 1,
        capacity: Number(clan.capacity) || 50,
        member_num: memberNum,
        entry_level: 1,
        entry_type: 2,
        announcement: clan.announcement || '',
        slogan: clan.slogan || '',
        region: acc.region || '',
        honor_point: Number(clan.honor_point || clan.points || 0),
        race_point: Number(clan.race_point || 0)
      },
      score: mainType === 1003
        ? Number(clan.race_point || 0)
        : Number(clan.honor_point || clan.points || 0)
    });
  }

  const ranked = [...byClanId.values()]
    .sort((a, b) => (b.score - a.score) || (Number(a.info.clan_id) - Number(b.info.clan_id)));
  const toItem = (entry, pos) => ({
    clan_id: Number(entry.info.clan_id),
    score: entry.score,
    pos,
    clan_profile: { clan_info: entry.info }
  });
  const items = ranked
    .slice(pageIndex * pageSize, (pageIndex + 1) * pageSize)
    .map((entry, idx) => toItem(entry, pageIndex * pageSize + idx + 1));

  let selfItem;
  const myClanId = callerAccount && callerAccount.clan ? Number(callerAccount.clan.id) : 0;
  if (myClanId) {
    const myIdx = ranked.findIndex((e) => Number(e.info.clan_id) === myClanId);
    if (myIdx >= 0) selfItem = toItem(ranked[myIdx], myIdx + 1);
  }

  return {
    items,
    ...(selfItem ? { self: selfItem } : {}),
    leaderboard_size: ranked.length
  };
}

function handleLeaderboard(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return { items: [], leaderboard_size: 0 };
  const mainType = Number((reqObj && reqObj.main_type) || 1);
  if (dummy.enabled() && dummy.isClanLeaderboardType(mainType)) {
    const resObj = buildClanLeaderboardResponse(account, reqObj || {});
    // Encode as ClanLeaderboardRes (what the client expects for clan types).
    try {
      const { lookup } = require('../protocol/protos');
      const T = lookup('ClanLeaderboardRes');
      if (T && ctx.res && typeof ctx.res.status === 'function' && !ctx.res.headersSent) {
        const encoded = T.encode(T.fromObject(resObj)).finish();
        ctx.res.status(200).type('application/octet-stream').send(Buffer.from(encoded));
        return undefined; // router sees headersSent and does not re-send
      }
    } catch (err) {
      ctx.logger.warn(`[dummy] clan leaderboard encode failed: ${err.message}`);
    }
    return resObj;
  }
  return buildLeaderboardResponse(account, reqObj || {});
}

module.exports = {
  buildLeaderboardResponse,
  buildClanLeaderboardResponse,
  endpoints: [
    { endpoint: 'Leaderboard', reqType: 'CSLeaderboardReq', resType: 'AccountLeaderboardRes', handler: handleLeaderboard },
    { endpoint: 'MajorGetGlobalLeaderboard', reqType: null, resType: 'AccountLeaderboardRes', handler: handleLeaderboard }
  ]
};

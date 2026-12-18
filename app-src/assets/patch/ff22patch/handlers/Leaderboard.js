/**
 * Leaderboard  (Leaderboard, MajorGetGlobalLeaderboard)
 *
 * Live local LAN server leaderboard backed by SQLite `accounts` across
 * BR Ranking Points, Kills, Wins, and Elite Pass Badges.
 *
 * Why the real (logged-in) account used to be missing (Kas, 18 Dec 2026):
 * the 20 dummy players all sit above a fresh/low real account on every
 * board (dummy floor ~1840 ranking points / 460 kills / 29 wins vs a real
 * account starting at 1000 points), so the caller ranked #21 and fell off
 * the first page whenever the client asked for page_size <= 20 — only the
 * `self` field carried him, which the list UI does not show as a row.
 * Three more defects compounded it:
 *  - the stale SQLite copy of the caller won over the fresh ctx account,
 *    so post-settlement points / a just-joined guild never reached the
 *    board (item score/pos disagreed with `self`);
 *  - CS boards (main_type 11/12/13) fell through to BR ranking points
 *    with is_cs_ranking=false, so CS kills/wins/score were fiction;
 *  - the caller item defaulted to region 'BR' while dummies took the
 *    caller's (login-default 'ME') region, so the rows disagreed.
 *
 * Fix: the fresh caller document always overrides its DB copy (dedupe by
 * uid, caller wins), the caller (and the requested `self`) is pinned into
 * `items` at its true position when it falls outside the requested page,
 * every main_type scores from its own real statistics (BR season_stats,
 * casual + CS aggregates from settled match_results, daily = today's
 * settled matches), dummy CS/casual/daily stats are derived
 * deterministically from the dummy roster, and all rows share the board
 * region. Order is score desc, then kills, then wins, then uid — the
 * pinned row keeps its honest pos, it is never promoted.
 */

'use strict';

const accounts = require('../db/accounts');
const { requireAccount, DEFAULT_REGION } = require('./_shared');
const {
  BASE_POINTS,
  MAX_BR_RANK,
  resolveRankSeason,
  normalizeAccountRank,
  defaultSeasonStats,
  computeRankFromPoints
} = require('../db/rank');
const dummy = require('./_dummy');

// LeaderboardMainType (protocol/protos/proto.proto).
const MAIN = {
  REGULAR: 0,
  RANKING_SCORE: 1,
  RANKING_KILLS: 2,
  RANKING_WIN_COUNT: 3,
  CASUAL_KILLS: 4,
  CASUAL_WIN_COUNT: 5,
  ELITEPASS_BADGE: 6,
  GIFT_STORE: 7,
  CHAMPIONSHIP_TRIAL_SCORE: 8,
  CHAMPIONSHIP_TRIAL_KILLS: 9,
  LIMITED_EVENT: 10,
  CS_RANKING_KILLS: 11,
  CS_RANKING_WINS: 12,
  CS_RANKING_SCORE: 13,
  PERIODIC_RANKING_SCORE: 14
};

function isCsMainType(mainType) {
  const t = Number(mainType);
  return t === MAIN.CS_RANKING_KILLS || t === MAIN.CS_RANKING_WINS || t === MAIN.CS_RANKING_SCORE;
}

/** CS rank state, mirroring _csrank.js: CS shares the ranking_points pool. */
function csRankState(acc) {
  const points = Math.max(
    BASE_POINTS,
    Number(acc && acc.cs_ranking_points) || 0,
    Number(acc && acc.ranking_points) || 0
  );
  const rank = computeRankFromPoints(points);
  const maxRank = Math.min(
    MAX_BR_RANK,
    Math.max(1, Number(acc && acc.cs_max_rank) || 0, Number(acc && acc.max_rank) || 0, rank)
  );
  return { points, rank, maxRank };
}

function hash32(seed) {
  let h = (Number(seed) || 0) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}

/**
 * Dummy CS/casual/daily stats, derived deterministically from the roster's
 * BR season stats (the dummy documents carry no CS/casual/daily fields and
 * _dummy.js is shared with the social surfaces, so derivation lives here).
 * Proportions keep the roster order plausible on every board.
 */
function dummyDerivedStats(acc, kind, nowMs = Date.now()) {
  const st = defaultSeasonStats(acc);
  if (kind === 'cs') {
    return {
      games_played: Math.round(st.games_played * 0.55),
      wins: Math.round(st.wins * 0.85),
      kills: Math.round(st.kills * 1.55)
    };
  }
  if (kind === 'casual') {
    return {
      games_played: Math.round(st.games_played * 0.8),
      wins: Math.round(st.wins * 0.8),
      kills: Math.round(st.kills * 0.75)
    };
  }
  if (kind === 'daily') {
    const day = Math.floor(nowMs / 86400000);
    const h = hash32(Number(acc.uid) ^ Math.imul(day + 1, 2654435761));
    const games = 2 + (h % 7); // 2..8 matches today
    const winRatio = st.games_played > 0 ? st.wins / st.games_played : 0.1;
    const wins = Math.min(games, Math.round(games * (0.25 + winRatio)));
    const killsPerGame = st.games_played > 0 ? st.kills / st.games_played : 2;
    const kills = Math.max(wins, Math.round(games * killsPerGame * (0.8 + (h % 50) / 100)));
    // Net ranking points today: wins pay, losses cost a little.
    const points = wins * 32 - (games - wins) * 6 + (h % 17);
    return { games_played: games, wins, kills, points };
  }
  return { games_played: st.games_played, wins: st.wins, kills: st.kills };
}

/** Real casual/CS aggregates from settled match_results (db/profile.js). */
function realMatchStats(acc, kind) {
  try {
    const profile = require('../db/profile');
    if (kind === 'cs') {
      const tc = profile.aggregateTCStats(acc.uid, 6);
      return { games_played: tc.games_played | 0, wins: tc.wins | 0, kills: tc.kills | 0 };
    }
    if (kind === 'casual') {
      const br = profile.aggregateBRStats(acc.uid, 1);
      const out = { games_played: 0, wins: 0, kills: 0 };
      for (const bucket of [br.solo_stats, br.duo_stats, br.quad_stats]) {
        out.games_played += bucket.games_played | 0;
        out.wins += bucket.wins | 0;
        out.kills += bucket.kills | 0;
      }
      return out;
    }
  } catch (_) { /* match_results unavailable: honest zeroes below */ }
  return { games_played: 0, wins: 0, kills: 0 };
}

/** Real daily stats: matches settled today (UTC, same day key as settlement). */
function realDailyStats(acc, nowMs = Date.now()) {
  const out = { games_played: 0, wins: 0, kills: 0, points: 0 };
  try {
    const dayStartMs = Math.floor(nowMs / 86400000) * 86400000;
    const rows = accounts.db.prepare(
      'SELECT kills, win, rank_points, settled_at FROM match_results ' +
      'WHERE account_id = ? AND settled_at >= ?'
    ).all(Number(acc.uid), Math.floor(dayStartMs / 1000));
    for (const r of rows) {
      const settledMs = Number(r.settled_at) > 1e11 ? Number(r.settled_at) : Number(r.settled_at) * 1000;
      if (settledMs < dayStartMs || settledMs >= dayStartMs + 86400000) continue;
      out.games_played += 1;
      if (r.win) out.wins += 1;
      out.kills += Math.max(0, Number(r.kills) || 0);
      out.points += Number(r.rank_points) || 0;
    }
  } catch (_) { /* no ledger yet: zeroes */ }
  return out;
}

/** Stats block for one account on one board kind: br | casual | cs | daily. */
function statsForAccount(acc, kind) {
  if (acc && acc.ff22_dummy) return dummyDerivedStats(acc, kind);
  if (kind === 'daily') return realDailyStats(acc);
  if (kind === 'cs' || kind === 'casual') return realMatchStats(acc, kind);
  const st = defaultSeasonStats(acc);
  return { games_played: st.games_played, wins: st.wins, kills: st.kills };
}

function boardKind(mainType, daily) {
  if (daily) return 'daily';
  const t = Number(mainType);
  if (isCsMainType(t)) return 'cs';
  if (t === MAIN.CASUAL_KILLS || t === MAIN.CASUAL_WIN_COUNT) return 'casual';
  return 'br';
}

function scoreForEntry(entry, mainType, daily) {
  const { acc, stats } = entry;
  if (daily) return Number(stats.points || 0);
  switch (Number(mainType)) {
    case MAIN.RANKING_KILLS:
    case MAIN.CASUAL_KILLS:
    case MAIN.CS_RANKING_KILLS:
    case MAIN.CHAMPIONSHIP_TRIAL_KILLS:
      return Number(stats.kills || 0);
    case MAIN.RANKING_WIN_COUNT:
    case MAIN.CASUAL_WIN_COUNT:
    case MAIN.CS_RANKING_WINS:
      return Number(stats.wins || 0);
    case MAIN.ELITEPASS_BADGE:
      return Number(acc.ep_badge_count || 0);
    case MAIN.CS_RANKING_SCORE:
      return csRankState(acc).points;
    case MAIN.REGULAR:
    case MAIN.RANKING_SCORE:
    case MAIN.PERIODIC_RANKING_SCORE:
    default:
      // GIFT_STORE / CHAMPIONSHIP_TRIAL_SCORE / LIMITED_EVENT have no local
      // state on this server; ranking points keep caller + dummy present
      // and honestly ordered instead of an empty board.
      return normalizeAccountRank(acc).points;
  }
}

function toLeaderboardItem(entry, pos, mainType, seasonId, boardRegion) {
  const acc = entry.acc;
  const nr = normalizeAccountRank(acc);
  const cs = csRankState(acc);
  const si = (acc && acc.selected_items) || {};
  const onCsBoard = entry.kind === 'cs';
  return {
    account_id: Number(acc.uid),
    score: entry.score,
    pos,
    account_profile: {
      basic_info: {
        account_id: Number(acc.uid),
        account_type: ((Number(acc.account_type) || 0) & ~64) | (acc.v_badge ? 64 : 0),
        nickname: acc.nickname || `Player_${acc.uid}`,
        region: acc.region || boardRegion || DEFAULT_REGION,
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
        max_ranking_points: nr.maxPoints,
        cs_rank: cs.rank,
        cs_ranking_points: cs.points,
        cs_max_rank: cs.maxRank,
        // No separate periodic ladder state exists server-side; periodic
        // shares the ranking pool exactly like CS does (see _csrank.js).
        periodic_rank: nr.rank,
        periodic_ranking_points: nr.points
      },
      stat: {
        account_id: Number(acc.uid),
        games_played: entry.stats.games_played,
        wins: entry.stats.wins,
        kills: entry.stats.kills,
        detailed_stats: '',
        is_cs_ranking: onCsBoard
      },
      rank: onCsBoard ? cs.rank : nr.rank,
      ranking_points: onCsBoard ? cs.points : nr.points
    }
  };
}

/**
 * All real LAN accounts, deduped by uid. The fresh caller document wins
 * over its SQLite copy: settlement and guild join/create mutate ctx.account
 * before (or without) the DB row catching up, and the board must reflect
 * the account as it is now, not as it was at last save.
 */
function loadAllLanAccounts(callerAccount) {
  const byUid = new Map();
  try {
    const rows = accounts.db.prepare('SELECT account_id, state FROM accounts WHERE state IS NOT NULL LIMIT 200').all();
    for (const r of rows) {
      try {
        const s = JSON.parse(r.state);
        if (s && (s.uid || r.account_id)) {
          s.uid = Number(s.uid || r.account_id);
          if (s.uid && !byUid.has(s.uid)) byUid.set(s.uid, s);
        }
      } catch (_) {}
    }
  } catch (_) { /* DB unavailable: caller-only board below */ }
  if (callerAccount && Number(callerAccount.uid)) {
    byUid.set(Number(callerAccount.uid), callerAccount);
  }
  return [...byUid.values()];
}

function buildLeaderboardResponse(callerAccount, reqObj = {}, opts = {}) {
  const daily = !!opts.daily;
  const mainType = daily ? MAIN.RANKING_SCORE : Number(reqObj.main_type || MAIN.RANKING_SCORE);
  const pageIndex = Math.max(0, Math.trunc(Number(reqObj.page_index || 0)));
  const pageSize = Math.min(100, Math.max(10, Math.trunc(Number(reqObj.page_size || 50))));
  const season = resolveRankSeason();
  const kind = boardKind(mainType, daily);
  const boardRegion =
    reqObj.lock_region || reqObj.region ||
    (callerAccount && callerAccount.region) || DEFAULT_REGION;

  const all = loadAllLanAccounts(callerAccount);
  // FF22_DUMMY: dummy players join the player leaderboard (real accounts
  // win on id collision, which cannot happen with the reserved id space).
  if (dummy.enabled()) {
    const seen = new Set(all.map((a) => Number(a.uid)));
    for (const acc of dummy.dummyAccounts(boardRegion)) {
      if (!seen.has(Number(acc.uid))) { all.push(acc); seen.add(Number(acc.uid)); }
    }
  }

  const ranked = all
    .map((acc) => {
      const entry = { acc, kind, stats: statsForAccount(acc, kind), score: 0 };
      entry.score = scoreForEntry(entry, mainType, daily);
      return entry;
    })
    .sort((a, b) =>
      (b.score - a.score) ||
      (Number(b.stats.kills || 0) - Number(a.stats.kills || 0)) ||
      (Number(b.stats.wins || 0) - Number(a.stats.wins || 0)) ||
      (Number(a.acc.uid) - Number(b.acc.uid)));
  ranked.forEach((entry, idx) => { entry.pos = idx + 1; });

  const items = ranked
    .slice(pageIndex * pageSize, (pageIndex + 1) * pageSize)
    .map((entry) => toLeaderboardItem(entry, entry.pos, mainType, season.seasonId, boardRegion));

  // `self` is the requested account (daily-by-id) or the caller. The caller
  // is ALWAYS pinned into items at its true pos when the requested page
  // does not reach it — a real account below all 20 dummies must still see
  // itself in the list, next to them, without being promoted.
  const selfId = Number(opts.selfAccountId || (callerAccount && callerAccount.uid) || 0);
  const selfEntry = ranked.find((e) => Number(e.acc.uid) === selfId) || null;
  const callerEntry = callerAccount
    ? ranked.find((e) => Number(e.acc.uid) === Number(callerAccount.uid)) || null
    : null;
  for (const entry of [callerEntry, selfEntry]) {
    if (entry && !items.some((i) => i.account_id === Number(entry.acc.uid))) {
      items.push(toLeaderboardItem(entry, entry.pos, mainType, season.seasonId, boardRegion));
    }
  }
  items.sort((a, b) => a.pos - b.pos);

  const selfItem = selfEntry
    ? toLeaderboardItem(selfEntry, selfEntry.pos, mainType, season.seasonId, boardRegion)
    : (items[0] || undefined);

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
  const boardRegion =
    reqObj.lock_region || reqObj.region ||
    (callerAccount && callerAccount.region) || DEFAULT_REGION;

  const byClanId = new Map();
  if (dummy.enabled()) {
    dummy.dummyClanInfos(callerAccount).forEach((info, ci) => {
      byClanId.set(Number(info.clan_id), { info, score: dummy.dummyClanScore(ci, mainType) });
    });
  }
  // Real guilds from real accounts (skip dummy ids: dummy rows above win,
  // and a caller who joined a dummy guild must not double-count it). The
  // fresh caller document overrides its DB copy, so a guild created/joined
  // this session is on the board immediately. Members' copies of the same
  // guild merge by max points/member count instead of last-write-wins.
  const realAccounts = loadAllLanAccounts(callerAccount);
  const seenMembers = new Map(); // clanId -> Set(uid)
  for (const acc of realAccounts) {
    const clan = acc && acc.clan;
    if (!clan || !clan.id || dummy.isDummyClanId(clan.id)) continue;
    const clanId = Number(clan.id);
    if (!seenMembers.has(clanId)) seenMembers.set(clanId, new Set());
    seenMembers.get(clanId).add(Number(acc.uid));
    const honor = Number(clan.honor_point || clan.points || 0);
    const race = Number(clan.race_point || 0);
    const week = Number(clan.honor_week_point || clan.week_honor_point || honor);
    const war = Number(clan.war_point || 0);
    const score = mainType === 1002 ? week
      : mainType === 1003 ? race
      : mainType === 1004 ? war
      : honor;
    const existing = byClanId.get(clanId);
    const members = Array.isArray(clan.members) ? clan.members : [];
    const memberNum = Math.max(
      members.length,
      seenMembers.get(clanId).size,
      existing ? existing.info.member_num : 0,
      1
    );
    byClanId.set(clanId, {
      info: {
        clan_id: clanId,
        clan_name: clan.name || (existing && existing.info.clan_name) || '',
        captain_id: Number(clan.captain_id || (existing && existing.info.captain_id) || acc.uid || 0),
        clan_level: Math.max(Number(clan.level) || 1, existing ? existing.info.clan_level : 0),
        capacity: Number(clan.capacity) || 50,
        member_num: memberNum,
        entry_level: 1,
        entry_type: 2,
        announcement: clan.announcement || '',
        slogan: clan.slogan || '',
        region: acc.region || boardRegion,
        honor_point: Math.max(honor, existing ? Number(existing.info.honor_point || 0) : 0),
        race_point: Math.max(race, existing ? Number(existing.info.race_point || 0) : 0)
      },
      score: Math.max(score, existing ? existing.score : 0)
    });
  }

  const ranked = [...byClanId.values()]
    .sort((a, b) => (b.score - a.score) || (Number(a.info.clan_id) - Number(b.info.clan_id)));
  ranked.forEach((entry, idx) => { entry.pos = idx + 1; });
  const toItem = (entry) => ({
    clan_id: Number(entry.info.clan_id),
    score: entry.score,
    pos: entry.pos,
    clan_profile: { clan_info: entry.info }
  });
  const items = ranked
    .slice(pageIndex * pageSize, (pageIndex + 1) * pageSize)
    .map(toItem);

  // Caller's guild is pinned into items at its true pos when the page does
  // not reach it (same rule as the player board). No guild -> no self row.
  let selfItem;
  const myClanId = callerAccount && callerAccount.clan ? Number(callerAccount.clan.id) : 0;
  if (myClanId) {
    const mine = ranked.find((e) => Number(e.info.clan_id) === myClanId);
    if (mine) {
      selfItem = toItem(mine);
      if (!items.some((i) => i.clan_id === myClanId)) {
        items.push(selfItem);
        items.sort((a, b) => a.pos - b.pos);
      }
    }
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
  // Clan types always answer as ClanLeaderboardRes (real guilds merge even
  // with FF22_DUMMY off; dummy guilds join only when the flag is on).
  if (dummy.isClanLeaderboardType(mainType)) {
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
    // endpoint_map.json: MajorGetGlobalLeaderboard also carries
    // CSLeaderboardReq (main_type/page/region) — declare it explicitly so
    // global BR/CS/clan boards decode even without the router table entry.
    { endpoint: 'MajorGetGlobalLeaderboard', reqType: 'CSLeaderboardReq', resType: 'AccountLeaderboardRes', handler: handleLeaderboard }
  ]
};

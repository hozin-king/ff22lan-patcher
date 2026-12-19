/**
 * Leaderboard  (Leaderboard, MajorGetGlobalLeaderboard)
 *
 * Leaderboard TEMAN saja (v2.40 Minimal+GM): pool hanya diri +
 * teman asli di server host, tanpa dummy/virtual/semua akun LAN.
 * Skor stock: BR Ranking Points, Kills, Wins, Elite Pass Badges.
 * CSLeaderboardReq tidak punya field scope teman, jadi pembatasan
 * pool ini yang membuat tab leaderboard berisi teman saja.
 */

'use strict';

const accounts = require('../db/accounts');
const { getRepo } = require('../db/repo');
const { logEvent } = require('../utils/eventLog');
let socialCloud; try { socialCloud = require('../utils/socialCloud'); } catch (e) { socialCloud = { mirrorChat(){}, refresh(){}, getCached(){ return null; } }; }
const { requireAccount } = require('./_shared');
const { resolveRankSeason, normalizeAccountRank, defaultSeasonStats } = require('../db/rank');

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

function buildLeaderboardResponse(callerAccount, reqObj = {}, friendIds = null) {
  const mainType = Number(reqObj.main_type || 1);
  const pageIndex = Math.max(0, Math.trunc(Number(reqObj.page_index || 0)));
  const pageSize = Math.min(100, Math.max(10, Math.trunc(Number(reqObj.page_size || 50))));
  const season = resolveRankSeason();

  const callerId = Number(callerAccount && callerAccount.uid);
  const allowed = new Set([callerId,
    ...(Array.isArray(friendIds) ? friendIds.map(Number) : [])].filter(Boolean));
  const virtualIds = new Set(
    (Array.isArray(callerAccount && callerAccount.virtual_friends)
      ? callerAccount.virtual_friends : [])
      .map((f) => Number(f && f.account_id)).filter(Boolean));
  const all = loadAllLanAccounts()
    .filter((a) => allowed.has(Number(a.uid)) && !virtualIds.has(Number(a.uid)));
  if (callerAccount && !all.some((a) => Number(a.uid) === callerId)) {
    all.push(callerAccount);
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

async function handleLeaderboard(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return { items: [], leaderboard_size: 0 };
  let friendIds = [];
  try {
    friendIds = await getRepo().getFriendIds(account.uid);
  } catch (_) { friendIds = []; } // offline/gagal: papan diri saja, cepat
  socialCloud.refresh('leaderboard'); // cache offline, update online
  const res = buildLeaderboardResponse(account, reqObj || {}, friendIds);
  ctx.logger.info(`[social] leaderboard-teman uid=${account.uid} teman=${friendIds.length} papan=${res.leaderboard_size}`);
  try {
    logEvent('social', 'friend-leaderboard',
      { uid: account.uid, friends: friendIds.length, size: res.leaderboard_size });
  } catch (_) {}
  return res;
}

module.exports = {
  buildLeaderboardResponse,
  endpoints: [
    { endpoint: 'Leaderboard', reqType: 'CSLeaderboardReq', resType: 'AccountLeaderboardRes', handler: handleLeaderboard },
    { endpoint: 'MajorGetGlobalLeaderboard', reqType: null, resType: 'AccountLeaderboardRes', handler: handleLeaderboard }
  ]
};

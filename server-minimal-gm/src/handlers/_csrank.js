'use strict';

/**
 * _csrank.js — Clash Squad Ranked season + player rank state (overlay).
 *
 * Root cause of "season telah berakhir" (Kas, 18 Dec 2026): the CS ladder
 * endpoints the client calls from UIModelCSLadderMatch
 * (InitPlayerCSRankingInfo 0x130, GetPlayerCSRankingInfo 0x131,
 * GetCurOrRecentCSRankingConfig 0x133, GetPlayerCSRankingInfoByAccountID
 * 0x135 — protocol/endpoint_map.json) had NO handler module, so _stubs.js
 * registered the generic stub for them and every response was the
 * default-constructed resType: season_info { id:0, open_time:0, end_time:0 },
 * i.e. a season that ended at the epoch. The static cs_ranking_res in
 * _loginDescData.js (id 1, "Season 7", 2024-10-01..2029-12-31) never got a
 * chance to matter, and its id/name also disagreed with the BR season.
 *
 * Fix: CS Ranked shares the server's rolling monthly season clock
 * (db/rank.js resolveRankSeason: Dec 2026 = S7, then +1 every UTC month),
 * so open_time <= now <= end_time always holds and the season id/name agree
 * across LoginGetDesc cs_ranking_res, GetCurOrRecentCSRankingConfig and the
 * player info responses. No hardcoded dates.
 *
 * Field shapes are proto-proven (protocol/protos/proto.proto):
 *   CSRankingSeasonInfoDesc  id/open_time/end_time/season_name/
 *                            starting_ranking_point (singular!)/map_id/
 *                            season_award_id/season_award_rank/
 *                            season_peak_award_id/season_peak_award_rank/
 *                            heroic_mark_switch
 *   CSPlayerCSRankingInfoRes account_id/season_id/rank/max_rank/
 *                            ranking_points/show_rank/star/hang_ups/
 *                            is_hang_up_ban/star_protect_points/
 *                            games_played/last_season_info/peak_rank_pos/
 *                            cs_ranking_bot_points
 * Award ids/ranks below are the values the server already shipped in the
 * static cs_ranking_res; only the season identity/dates roll.
 *
 * Player state: settlement already treats match_mode 6 as ranked and credits
 * the shared ranking_points pool (db/repo/sqlite.js isRanked, tcp
 * matchstats isRank), while account.cs_rank/cs_ranking_points (read by
 * tcp/groups.js, tcp/rooms.js) were never written by anyone. So the CS state
 * is derived from that same pool — points = max(cs_ranking_points,
 * ranking_points, BASE_POINTS), rank from the proven tier table — and
 * mirrored back into cs_rank/cs_ranking_points/cs_max_rank so group/room
 * payloads agree. CS matches therefore move the CS rank through the existing
 * settlement, with no settlement change.
 */

const {
  BASE_POINTS,
  MAX_BR_RANK,
  resolveRankSeason,
  ensureAccountRankSeason,
  computeRankFromPoints
} = require('../db/rank');

// Shipped static cs_ranking_res award identity (kept verbatim).
const CS_SEASON_AWARD_ID = 907104624;
const CS_SEASON_AWARD_RANK = 9;
const CS_SEASON_PEAK_AWARD_ID = 203046029;
const CS_SEASON_PEAK_AWARD_RANK = 19;

/**
 * Active CS Ranked season config (CSGetCurrentOrRecentCSRankingSeasonConfigRes
 * shape, also used verbatim as LoginDescRes.cs_ranking_res).
 */
function buildCsRankingConfig(nowMs = Date.now()) {
  const season = resolveRankSeason(nowMs);
  return {
    season_info: {
      id: season.seasonId,
      open_time: season.seasonInfo.open_time,
      end_time: season.seasonInfo.end_time,
      season_name: `Season ${season.seasonId}`,
      starting_ranking_point: BASE_POINTS,
      map_id: '1',
      season_award_id: CS_SEASON_AWARD_ID,
      season_award_rank: CS_SEASON_AWARD_RANK,
      season_peak_award_id: CS_SEASON_PEAK_AWARD_ID,
      season_peak_award_rank: CS_SEASON_PEAK_AWARD_RANK,
      heroic_mark_switch: true
    },
    // CSRankAwardsDesc has the identical shape to RankAwardsDesc
    // (rank/level_awards/season_awards/rank_master_level), so the proven
    // monthly award table serves both ladders. This replaces the old
    // single placeholder row [{ rank: 1 }].
    awards: season.awards,
    top_awards_with_level: []
  };
}

function csGamesPlayed(accountId) {
  try {
    // Lazy + guarded: db/profile prepares SQLite statements at load time.
    const { aggregateTCStats } = require('../db/profile');
    return aggregateTCStats(accountId, 6).games_played | 0;
  } catch (_) {
    return 0;
  }
}

/**
 * Derive (and, for the caller, mirror back) the account's CS rank state.
 * Returns { season, rank, maxRank, points, changed }.
 */
function syncCsRankState(account, nowMs = Date.now()) {
  const seasonCheck = ensureAccountRankSeason(account, nowMs);
  const season = seasonCheck.season;
  const points = Math.max(
    BASE_POINTS,
    Number(account.cs_ranking_points) || 0,
    Number(account.ranking_points) || 0
  );
  const rank = computeRankFromPoints(points);
  const storedMax = Math.max(
    Number(account.cs_max_rank) || 0,
    Number(account.max_rank) || 0
  );
  const maxRank = Math.min(MAX_BR_RANK, Math.max(1, storedMax, rank));

  let changed = !!seasonCheck.changed;
  const mirror = {
    cs_rank: rank,
    cs_ranking_points: points,
    cs_max_rank: maxRank,
    cs_rank_season_id: season.seasonId,
    cs_rank_season_key: season.seasonKey
  };
  for (const [key, value] of Object.entries(mirror)) {
    if (account[key] !== value) {
      account[key] = value;
      changed = true;
    }
  }
  return { season, rank, maxRank, points, changed };
}

/** CSPlayerCSRankingInfoRes for an account document. */
function buildCsPlayerInfo(account, nowMs = Date.now()) {
  const st = syncCsRankState(account, nowMs);
  return {
    info: {
      account_id: Number(account.uid) || 0,
      season_id: st.season.seasonId,
      rank: st.rank,
      max_rank: st.maxRank,
      ranking_points: st.points,
      show_rank: account.show_rank !== false,
      // No proven CS star/protect thresholds exist server-side; report the
      // honest zeroes instead of inventing a star curve.
      star: 0,
      hang_ups: 0,
      is_hang_up_ban: false,
      star_protect_points: 0,
      games_played: csGamesPlayed(account.uid),
      // last_season_info intentionally OMITTED, same as GetPlayerRankingInfo:
      // a prior-season block triggers the past-season popup whose particle
      // animation crashes the 1.70 client.
      peak_rank_pos: 0,
      cs_ranking_bot_points: 0
    },
    changed: st.changed,
    season: st.season
  };
}

module.exports = {
  buildCsRankingConfig,
  buildCsPlayerInfo,
  syncCsRankState,
  csGamesPlayed
};

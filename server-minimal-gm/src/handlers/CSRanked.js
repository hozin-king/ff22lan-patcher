'use strict';

/**
 * CSRanked — Clash Squad Ranked ladder endpoints (overlay).
 *
 * These had no handler module, so the generic stub answered {} and the
 * client read season_info.end_time = 0 -> "season telah berakhir".
 * Endpoint/req/res types are from protocol/endpoint_map.json
 * (UIModelCSLadderMatch callers); season + player state live in _csrank.js.
 */

const { requireAccount } = require('./_shared');
const { buildCsRankingConfig, buildCsPlayerInfo } = require('./_csrank');

async function selfInfo(ctx, label) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const { info, changed, season } = buildCsPlayerInfo(account);
  if (changed && typeof ctx.savePlayer === 'function') {
    await ctx.savePlayer();
  }
  ctx.logger.info(
    `[csrank] ${label} uid=${account.uid} season=${season.seasonId} ` +
    `rank=${info.rank} max=${info.max_rank} points=${info.ranking_points} games=${info.games_played}`
  );
  return info;
}

function handleGetCurOrRecentCSRankingConfig(reqObj, ctx) {
  requireAccount(ctx);
  const cfg = buildCsRankingConfig();
  ctx.logger.info(
    `[csrank] GetCurOrRecentCSRankingConfig season=${cfg.season_info.id} ` +
    `open=${cfg.season_info.open_time} end=${cfg.season_info.end_time}`
  );
  return cfg;
}

async function handleGetPlayerCSRankingInfoByAccountID(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const targetId = Number(reqObj && reqObj.account_id) || Number(account.uid);
  if (targetId === Number(account.uid)) return selfInfo(ctx, 'GetPlayerCSRankingInfoByAccountID(self)');
  let target = null;
  try {
    const { getRepo } = require('../db/repo');
    target = await getRepo().getById(targetId).catch(() => null);
  } catch (_) { /* fall through to minimal state */ }
  if (!target) {
    // Unknown id: still answer with a valid current-season Bronze state for
    // that id rather than an empty (season-ended) response.
    target = { uid: targetId, ranking_points: 0, show_rank: true };
  }
  return buildCsPlayerInfo(target).info;
}

function handleGetPlayerCSRankingSeasonStats(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const targetId = Number(reqObj && reqObj.account_id) || Number(account.uid);
  const cfg = buildCsRankingConfig();
  let rankingStats = {
    account_id: targetId,
    games_played: 0,
    wins: 0,
    kills: 0,
    detailed_stats: {
      mvp_count: 0, double_kills: 0, triple_kills: 0, four_kills: 0,
      damage: 0, head_shot_kills: 0, knock_downs: 0, revivals: 0,
      assists: 0, deaths: 0
    }
  };
  try {
    const { aggregateTCStats } = require('../db/profile');
    rankingStats = aggregateTCStats(targetId, 6);
  } catch (_) { /* keep zeroed stats */ }
  return {
    season_id: Number(reqObj && reqObj.season_id) || cfg.season_info.id,
    ranking_stats: rankingStats
  };
}

module.exports = {
  endpoints: [
    {
      endpoint: 'InitPlayerCSRankingInfo',
      reqType: 'Empty',
      resType: 'CSPlayerCSRankingInfoRes',
      handler: (reqObj, ctx) => selfInfo(ctx, 'InitPlayerCSRankingInfo')
    },
    {
      endpoint: 'GetPlayerCSRankingInfo',
      // endpoint_map.json: UIModelCSLadderMatch::GetPlayerCSRankingInfo
      // sends CSPlayerRankingInfoReq { season_id } (same shape as
      // CSPlayerCSRankingInfoReq).
      reqType: 'CSPlayerRankingInfoReq',
      resType: 'CSPlayerCSRankingInfoRes',
      handler: (reqObj, ctx) => selfInfo(ctx, 'GetPlayerCSRankingInfo')
    },
    {
      endpoint: 'GetPlayerCSRankingSeasonStats',
      reqType: 'CSPlayerCSRankingSeasonStatsReq',
      resType: 'CSPlayerCSRankingSeasonStatsRes',
      handler: handleGetPlayerCSRankingSeasonStats
    },
    {
      endpoint: 'GetCurOrRecentCSRankingConfig',
      reqType: 'Empty',
      resType: 'CSGetCurrentOrRecentCSRankingSeasonConfigRes',
      handler: handleGetCurOrRecentCSRankingConfig
    },
    {
      endpoint: 'GetPlayerCSRankingInfoByAccountID',
      reqType: 'CSGetPlayerCSRankingInfoByAccountIDReq',
      resType: 'CSPlayerCSRankingInfoRes',
      handler: handleGetPlayerCSRankingInfoByAccountID
    }
  ]
};

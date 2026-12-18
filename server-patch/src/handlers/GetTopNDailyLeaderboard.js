/**
 * GetTopNDailyLeaderboard  (Empty -> AccountLeaderboardRes)
 *
 * Daily board: real accounts score from today's settled matches
 * (match_results: net rank_points, kills/wins in the stat block), the 20
 * dummy players carry deterministic per-day stats when FF22_DUMMY=1. The
 * caller is always present in items at its true position (see
 * Leaderboard.js) — previously this was an empty stub, then a copy of the
 * season ranking board where a low real account fell off page one.
 */

'use strict';

const { requireAccount } = require('./_shared');
const { buildLeaderboardResponse } = require('./Leaderboard');

function handleGetTopNDailyLeaderboard(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  return buildLeaderboardResponse(account, { page_index: 0, page_size: 50 }, { daily: true });
}

module.exports = {
  endpoint: 'GetTopNDailyLeaderboard',
  reqType: 'Empty',
  resType: 'AccountLeaderboardRes',
  handler: handleGetTopNDailyLeaderboard
};

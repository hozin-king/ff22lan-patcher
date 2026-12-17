/**
 * GetTopNDailyLeaderboard  (Empty -> AccountLeaderboardRes)
 *
 * Ported from ported_3.js (handleGetTopNDailyLeaderboard).
 * reference: handle_GetTopNDailyLeaderboard @ htpp.py:5924 (empty stub).
 * resType resolved best-effort to AccountLeaderboardRes. Empty board.
 */

'use strict';

const { requireAccount } = require('./_shared');
const dummy = require('./_dummy');
const { buildLeaderboardResponse } = require('./Leaderboard');

function handleGetTopNDailyLeaderboard(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  // FF22_DUMMY: serve the (real + dummy) board instead of the empty stub.
  if (dummy.enabled()) {
    return buildLeaderboardResponse(account, { main_type: 1, page_index: 0, page_size: 50 });
  }
  return {}; // items: [], leaderboard_size: 0
}

module.exports = {
  endpoint: 'GetTopNDailyLeaderboard',
  reqType: 'Empty',
  resType: 'AccountLeaderboardRes',
  handler: handleGetTopNDailyLeaderboard
};

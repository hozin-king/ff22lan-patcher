/**
 * GetDailyLeaderboardByAccountID  (AccountIDReq -> AccountLeaderboardRes)
 *
 * Ported verbatim from ported_3.js (handleGetDailyLeaderboardByAccountID).
 * reference: handle_GetDailyLeaderboardByAccountID @ htpp.py:5929 (empty stub).
 * resType resolved best-effort to AccountLeaderboardRes. Returns an empty board.
 */

'use strict';

const { requireAccount } = require('./_shared');
const dummy = require('./_dummy');
const { buildLeaderboardResponse } = require('./Leaderboard');

function handleGetDailyLeaderboardByAccountID(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  // FF22_DUMMY: board centred on the requested dummy (or the caller).
  if (dummy.enabled()) {
    const target = dummy.dummyAccountById(reqObj && reqObj.account_id, account.region);
    return buildLeaderboardResponse(target || account, { main_type: 1, page_index: 0, page_size: 50 });
  }
  return {}; // items: [], self: {}, leaderboard_size: 0
}

module.exports = {
  endpoint: 'GetDailyLeaderboardByAccountID',
  reqType: 'AccountIDReq',
  resType: 'AccountLeaderboardRes',
  handler: handleGetDailyLeaderboardByAccountID
};

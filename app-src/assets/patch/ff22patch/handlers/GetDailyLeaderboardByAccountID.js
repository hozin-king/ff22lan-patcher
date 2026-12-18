/**
 * GetDailyLeaderboardByAccountID  (AccountIDReq -> AccountLeaderboardRes)
 *
 * Daily board (see GetTopNDailyLeaderboard) with `self` centred on the
 * requested account — dummy, another real account, or the caller. The
 * caller itself is always pinned into items at its true position too, so
 * looking at someone else's daily row never hides your own.
 */

'use strict';

const { requireAccount } = require('./_shared');
const { buildLeaderboardResponse } = require('./Leaderboard');

function handleGetDailyLeaderboardByAccountID(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const targetId = Number(reqObj && reqObj.account_id) || Number(account.uid);
  return buildLeaderboardResponse(
    account,
    { page_index: 0, page_size: 50 },
    { daily: true, selfAccountId: targetId }
  );
}

module.exports = {
  endpoint: 'GetDailyLeaderboardByAccountID',
  reqType: 'AccountIDReq',
  resType: 'AccountLeaderboardRes',
  handler: handleGetDailyLeaderboardByAccountID
};

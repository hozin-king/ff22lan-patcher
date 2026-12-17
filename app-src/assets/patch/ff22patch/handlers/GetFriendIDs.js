/**
 * GetFriendIDs  (CSGetFriendIDsReq -> AccountIDSlice)
 *
 * Ported from ported_9.js (handleGetFriendIDs).
 * reference: get_friend @ htpp.py:7012 — returns the account's friend list.
 * AccountIDSlice carries just the ids.
 */

'use strict';

const { requireAccount } = require('./_shared');
const { getRepo } = require('../db/repo');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');

async function handleGetFriendIDs(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return { account_ids: [] };
  const ids = await getRepo().getFriendIds(account.uid);
  if (!dummy.enabled()) return { account_ids: ids };
  await activity.touch(ctx);
  const pendingId = activity.pendingFriendRequestId(account);
  const seen = new Set(ids.map(Number));
  for (const acc of dummy.visibleDummyAccounts(account)) {
    if (Number(acc.uid) === pendingId) continue;
    if (!seen.has(Number(acc.uid))) { ids.push(Number(acc.uid)); seen.add(Number(acc.uid)); }
  }
  return { account_ids: ids };
}

module.exports = {
  endpoint: 'GetFriendIDs',
  reqType: null,
  resType: null,
  handler: handleGetFriendIDs
};

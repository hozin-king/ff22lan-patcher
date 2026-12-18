/**
 * GetFriendRequestList  (-> AccountInfoBasicBundleRes)
 * reference: get_friend_request_list @ htpp.py:6947 — return AccountInfoBasic
 * for every uid in the caller's pending `requests` list. Ported from ported_0.js.
 */

'use strict';

const { getRepo } = require('../db/repo');
const { requireAccount, buildAccountInfoBasic, DEFAULT_REGION } = require('./_shared');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');

async function handleGetFriendRequestList(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};

  // FF22_DUMMY: materialise periodic activity (likes / rotating friend
  // request / invite) on this poll; the pending dummy requester is merged
  // into the list below. No-op when the flag is off.
  if (dummy.enabled()) await activity.touch(ctx);
  const reqUids = await getRepo().getRequestIds(account.uid);
  const infos = (await getRepo().getByIds(reqUids)).map((other) => {
    const info = buildAccountInfoBasic(other);
    info.region = account.region || DEFAULT_REGION;
    return info;
  });
  const pendingId = activity.pendingFriendRequestId(account);
  if (pendingId && !infos.some((i) => Number(i.account_id) === pendingId)) {
    const asker = dummy.dummyAccountById(pendingId, account.region);
    if (asker) {
      const info = buildAccountInfoBasic(asker);
      info.region = account.region || DEFAULT_REGION;
      infos.unshift(info);
    }
  }
  ctx.logger.info(`[ported_0] GetFriendRequestList uid=${account.uid} count=${infos.length}`);
  return { infos };
}

module.exports = {
  endpoint: 'GetFriendRequestList',
  reqType: 'Empty',
  resType: 'AccountInfoBasicBundleRes',
  handler: handleGetFriendRequestList
};

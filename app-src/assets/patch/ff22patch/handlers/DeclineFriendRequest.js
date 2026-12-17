/**
 * DeclineFriendRequest  (CSFriendReq -> Empty)  [ref @6858]
 *
 * Ported from ported_1.js (handleDeclineFriendRequest).
 * The authed account is the addee declining; drop adder's pending request.
 */

'use strict';

const { requireAccount } = require('./_shared');
const { getRepo } = require('../db/repo');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');

async function handler(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const adder = reqObj && reqObj.adder;
  // FF22_DUMMY: declining a dummy requester hides them from the friend
  // list (reversible via RequestAddingFriend). Idempotent.
  if (adder != null && dummy.enabled() && dummy.isDummyPlayerId(adder)) {
    if (activity.resolveFriendRequest(account, Number(adder), false)) ctx.savePlayer();
    ctx.logger.info(`[dummy] DeclineFriendRequest uid=${account.uid} declined dummy ${adder}`);
    return {};
  }
  if (adder != null) {
    await getRepo().removeRequest(account.uid, Number(adder));
    ctx.logger.info(`[ported_1] DeclineFriendRequest uid=${account.uid} adder=${adder}`);
  }
  return {};
}

module.exports = {
  endpoint: 'DeclineFriendRequest',
  reqType: 'CSFriendReq',
  resType: 'Empty',
  handler
};

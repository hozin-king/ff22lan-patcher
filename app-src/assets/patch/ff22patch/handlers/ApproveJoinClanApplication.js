/**
 * ApproveJoinClanApplication  (CSProcessJoinClanReq -> Empty)
 *
 * Ported from ported_2.js (emptyStub).
 * port_resolve: clan-application approve. Resolved reqType from the
 * applicant_id/clan_id shape -> CSProcessJoinClanReq; resType Empty. The
 * reference handler returns an empty body; we return a default-constructed res.
 */

'use strict';

const { requireAccount } = require('./_shared');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');

// Empty-stub endpoint: reference handler returns an empty body; we return a
// default-constructed resType. Auth is enforced by the router.
function handler(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const clanId = Number(reqObj && reqObj.clan_id);
  const applicantId = Number(reqObj && reqObj.applicant_id);
  // FF22_DUMMY: approving a dummy applicant resolves them in the
  // caller's view and seats them as an extra guild member. Idempotent;
  // real applicants keep the original stub behaviour.
  if (activity.decideApplicant(account, clanId, applicantId, true)) ctx.savePlayer();
  ctx.logger.info(`[dummy] ApproveJoinClanApplication uid=${account.uid} clan=${clanId} applicant=${applicantId}`);
  return {};
}

module.exports = {
  endpoint: 'ApproveJoinClanApplication',
  reqType: 'CSProcessJoinClanReq',
  resType: 'Empty',
  handler
};

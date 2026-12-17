/**
 * DeclineJoinClanApplication  (CSProcessJoinClanReq -> Empty)
 *
 * Ported from ported_2.js (emptyStub). reference @5984: empty stub returning an
 * empty body. port_resolve: clan-application decline. Resolved reqType from the
 * applicant_id/clan_id shape -> CSProcessJoinClanReq; resType Empty.
 */

'use strict';

const { requireAccount } = require('./_shared');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');

function handler(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const clanId = Number(reqObj && reqObj.clan_id);
  const applicantId = Number(reqObj && reqObj.applicant_id);
  // FF22_DUMMY: declining a dummy applicant resolves them in the
  // caller's view. Idempotent;
  // real applicants keep the original stub behaviour.
  if (activity.decideApplicant(account, clanId, applicantId, false)) ctx.savePlayer();
  ctx.logger.info(`[dummy] DeclineJoinClanApplication uid=${account.uid} clan=${clanId} applicant=${applicantId}`);
  return {};
}

module.exports = {
  endpoint: 'DeclineJoinClanApplication',
  reqType: 'CSProcessJoinClanReq',
  resType: 'Empty',
  handler
};

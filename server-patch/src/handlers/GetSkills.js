'use strict';

/** GetSkills overlay: return every owned catalogue skill, not only skills
 * that happen to be equipped already; never return 0 or duplicates. */

const { requireAccount } = require('./_shared');
const { normalizeAccountLoadout, ownedSkillIds } = require('./_skillLoadout');

function handler(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  normalizeAccountLoadout(account);
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  const skills = ownedSkillIds(account);
  ctx.logger.info(`[avatar] GetSkills uid=${account.uid} count=${skills.length}`);
  return { account_id: account.uid, skills };
}

module.exports = {
  endpoint: 'GetSkills',
  reqType: null,
  resType: 'CSGetSkillListRes',
  handler
};

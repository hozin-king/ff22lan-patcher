'use strict';

/** GetProfiles overlay: repair every profile's skill slots, keep exactly
 * one selected character, and rebuild selected_items.slots from it. */

const { requireAccount, buildAvatarProfile } = require('./_shared');
const { BLOCKED_AVATARS } = require('../db/avatars');
const {
  isUnlockAll,
  normalizeAccountLoadout,
  profilesOf
} = require('./_skillLoadout');

function handleGetProfiles(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  normalizeAccountLoadout(account, {
    ensureUnlockAllProfiles: isUnlockAll(account),
    openPassiveSlots: isUnlockAll(account)
  });
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  const profiles = profilesOf(account)
    .filter((p) => !BLOCKED_AVATARS.has(Number(p && p.avatar_id)))
    .map(buildAvatarProfile);
  ctx.logger.info(`[avatar] GetProfiles uid=${account.uid} count=${profiles.length}`);
  return { profiles };
}

module.exports = {
  endpoint: 'GetProfiles',
  reqType: null,
  resType: 'CSGetProfileListRes',
  handler: handleGetProfiles
};

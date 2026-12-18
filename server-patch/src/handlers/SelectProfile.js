'use strict';

/** SelectProfile overlay: numeric IDs are normalised, an owned catalogue
 * character without a stored profile is materialised, and a failed select
 * never clears the previously selected character. */

const { requireAccount, buildAvatarProfile } = require('./_shared');
const { publishPlayerUpdated } = require('./_economy');
const {
  ensureOwnedAvatarProfile,
  isUnlockAll,
  normalizeAccountLoadout,
  profilesOf,
  selectedProfile
} = require('./_skillLoadout');

function handleSelectProfile(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const selectedId = Number((reqObj && reqObj.avatar_id) || 0);
  normalizeAccountLoadout(account, {
    ensureUnlockAllProfiles: isUnlockAll(account),
    openPassiveSlots: isUnlockAll(account)
  });

  let selected = ensureOwnedAvatarProfile(account, selectedId, {
    openPassiveSlots: isUnlockAll(account)
  });
  if (!selected) {
    selected = selectedProfile(account);
    ctx.logger.warn(
      `[avatar] SelectProfile avatar not owned/found uid=${account.uid} avatar=${selectedId}`
    );
  } else {
    for (const profile of profilesOf(account)) {
      profile.is_selected = profile === selected;
    }
    normalizeAccountLoadout(account, { openPassiveSlots: isUnlockAll(account) });
    selected = selectedProfile(account);
  }

  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  if (selected) publishPlayerUpdated(account.uid, ctx.logger).catch(() => {});
  if (!selected) return {};
  ctx.logger.info(`[avatar] SelectProfile uid=${account.uid} avatar_id=${selected.avatar_id}`);
  return { profile: buildAvatarProfile(selected) };
}

module.exports = {
  endpoint: 'SelectProfile',
  reqType: 'CSSelectProfileReq',
  resType: 'CSSelectProfileRes',
  handler: handleSelectProfile
};

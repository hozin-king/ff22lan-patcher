'use strict';

/** ChangeClothes overlay: stock handler synced avatar/skin/clothes onto
 * selected_items but left skill slots untouched (zero/stale) and returned
 * the profile's equiped_skills verbatim.  Normalise the loadout after the
 * clothes change so profile, selected_items.slots and the reply agree. */

const { requireAccount, mapProfileToAvatarProfile } = require('./_shared');
const { normalizeAccountLoadout, profilesOf } = require('./_skillLoadout');

function handleChangeClothes(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  normalizeAccountLoadout(account);

  const profiles = profilesOf(account);
  let avatarId = Number(reqObj.avatar_id || 0);
  if (!avatarId) {
    const sel = profiles.find((p) => p.is_selected);
    if (sel) avatarId = Number(sel.avatar_id);
  }
  const profile = profiles.find((p) => Number(p.avatar_id) === avatarId);
  if (!profile) {
    ctx.logger.warn(`[avatar] ChangeClothes: avatar ${avatarId} not found uid=${account.uid}`);
    return {};
  }

  if (reqObj.clothes && reqObj.clothes.length) profile.clothes = reqObj.clothes.slice();
  if (reqObj.skin_color != null) profile.skin_color = reqObj.skin_color;
  // Rebuilds selected_items (avatar/skin/clothes + skill slots 0..3) from
  // the selected profile; a non-selected profile's clothes stay on it.
  normalizeAccountLoadout(account);
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  ctx.logger.info(`[avatar] ChangeClothes uid=${account.uid} avatar=${avatarId}`);
  return { profile: mapProfileToAvatarProfile(profile) };
}

module.exports = {
  endpoint: 'ChangeClothes',
  reqType: 'CSChangeClothesReq',
  resType: 'CSChangeClothesRes',
  handler: handleChangeClothes
};

'use strict';

/** LoginGetProfile overlay: profiles, owned skills, and the selected pet
 * all come from the same normalised loadout state.  The stock handler read
 * account.pet, which SelectPet never populated. */

const { getRepo } = require('../db/repo');
const { buildAvatarProfile } = require('./_shared');
const { BLOCKED_AVATARS } = require('../db/avatars');
const {
  isUnlockAll,
  normalizeAccountLoadout,
  ownedSkillIds,
  petLogFields,
  profilesOf,
  selectedPetInfo,
  wirePetInfo
} = require('./_skillLoadout');

async function accountFromToken(ctx) {
  const auth = (ctx.req && ctx.req.headers && ctx.req.headers.authorization) || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  return token ? getRepo().getByToken(token) : null;
}

async function handleLoginGetProfile(reqObj, ctx) {
  const account = ctx.account || (await accountFromToken(ctx));
  if (!account) return {};
  // Normalisasi hanya di memori untuk respons ini. GET tidak menulis
  // DB: save pada setiap LoginGetProfile dihilangkan di v2.23.0.
  normalizeAccountLoadout(account, {
    ensureUnlockAllProfiles: isUnlockAll(account),
    openPassiveSlots: isUnlockAll(account)
  });

  const profiles = profilesOf(account)
    .filter((p) => !BLOCKED_AVATARS.has(Number(p && p.avatar_id)))
    .map(buildAvatarProfile);
  const pet = selectedPetInfo(account);
  if (ctx.logger) {
    ctx.logger.info(
      `[pet] LoginGetProfile uid=${account.uid} ` + petLogFields(account)
    );
  }
  return {
    profile_res: { profiles },
    skill_res: { account_id: account.uid, skills: ownedSkillIds(account) },
    pet_info: wirePetInfo(pet) || {
      id: 0, name: '', level: 0, exp: 0, is_selected: false,
      skin_id: 0, skin_id_proto: 0, actions: [], skills: [],
      selected_skill_id: 0
    }
  };
}

module.exports = {
  endpoint: 'LoginGetProfile',
  reqType: 'Empty',
  resType: 'LoginProfileRes',
  handler: handleLoginGetProfile
};

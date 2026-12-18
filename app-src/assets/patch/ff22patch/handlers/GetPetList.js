'use strict';

/** GetPetList overlay: persistent pet name/skin/skill state, correct
 * PetSkinInfo/PetSkillInfo shapes, and one selected-pet source of truth. */

const { requireAccount } = require('./_shared');
const { ensureBackpack } = require('./_economy');
const itemsCatalog = require('./_items');
const {
  buildPetInfo,
  isUnlockAll,
  normalizePetState,
  petIdForSkinId,
  petLogFields,
  petRecord,
  wirePetInfo
} = require('./_skillLoadout');

function ownedPetAndSkinIds(account) {
  const pets = new Set();
  const skins = new Set();
  const add = (rawId) => {
    const id = Number(rawId || 0);
    if (!id) return;
    const sid = String(id);
    if (sid.startsWith('130')) pets.add(id);
    else if (sid.startsWith('131')) skins.add(id);
  };
  for (const item of ensureBackpack(account)) add(item && item.id);
  if (isUnlockAll(account)) {
    for (const id of itemsCatalog.baseIds()) add(id);
  }
  return {
    pets: Array.from(pets).sort((a, b) => a - b),
    skins: Array.from(skins).sort((a, b) => a - b)
  };
}

function buildPetList(account) {
  const state = normalizePetState(account);
  const owned = ownedPetAndSkinIds(account);
  const pets = owned.pets.map((id) => wirePetInfo(buildPetInfo(account, id)));
  const selectedSkinIds = new Set(
    pets.map((pet) => Number(pet.skin_id_proto || 0)).filter(Boolean)
  );
  const skins = owned.skins.map((skinId) => {
    const owner = pets.find((pet) => Number(pet.skin_id_proto || 0) === skinId);
    return {
      id: skinId, // harmless legacy alias; proto field is skin_id
      // Ownership: equipped record first, then the known pet->skin
      // pairing.  Shipping pet_id=0 for every skin (device log
      // 18 Dec 2026) left the client nothing selectable.
      pet_id: owner ? owner.id : petIdForSkinId(skinId),
      skin_id: skinId,
      is_selected: selectedSkinIds.has(skinId)
    };
  });
  const actions = [];
  const skills = [];
  for (const pet of pets) {
    for (const actionId of pet.actions || []) {
      actions.push({ pet_id: pet.id, action_id: Number(actionId) });
    }
    for (const skill of pet.skills || []) {
      skills.push({
        pet_id: pet.id,
        skill_id: Number(skill.skill_id || 0),
        skill_level: Math.max(1, Number(skill.skill_level || 1))
      });
    }
  }
  return {
    pets,
    skins,
    actions,
    skills,
    selected_pet_id: Number(state && state.selected_pet_id || 0)
  };
}

function handleGetPetList(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return { pets: [], skins: [], actions: [], skills: [] };
  const out = buildPetList(account);
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  ctx.logger.info(
    `[pet] GetPetList uid=${account.uid} pets=${out.pets.length} `
    + `selected=${out.selected_pet_id || 0} ` + petLogFields(account)
  );
  return out;
}

module.exports = {
  endpoint: 'GetPetList',
  reqType: 'Empty',
  resType: 'CSGetPetListRes',
  handler: handleGetPetList,
  buildPetList,
  ownedPetAndSkinIds
};

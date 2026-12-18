'use strict';

/** SelectPetSkin overlay: persist the chosen skin (stock: generic stub). */

const { requireAccount } = require('./_shared');
const { getRepo } = require('../db/repo');
const { withAccountLock, publishPlayerUpdated } = require('./_economy');
const getPetList = require('./GetPetList');
const { normalizePetState, petLogFields, petRecord } = require('./_skillLoadout');
const { syncPetToGroup } = require('./_petSync');

async function handler(reqObj, ctx) {
  const authenticated = requireAccount(ctx);
  if (!authenticated) return {};
  const petId = Number((reqObj && reqObj.pet_id) || 0);
  const skinId = Number((reqObj && reqObj.skin_id) || 0);
  const isSelected = reqObj && typeof reqObj.is_selected === 'boolean'
    ? reqObj.is_selected : true;
  return withAccountLock(authenticated.uid, async () => {
    const repo = getRepo();
    const account = (await repo.getById(authenticated.uid)) || authenticated;
    normalizePetState(account);
    const owned = getPetList.ownedPetAndSkinIds(account);
    if (petId && owned.pets.includes(petId)
        && (!isSelected || !skinId || owned.skins.includes(skinId))) {
      const record = petRecord(account, petId, true);
      record.skin_id = isSelected ? skinId : 0;
      // Explicit deselect must survive normalizePetState's selected-pet
      // skin default; selecting a skin clears the flag again.
      record.skin_deselected = !isSelected;
      normalizePetState(account);
      await repo.save(account);
      Object.assign(authenticated, account);
      await publishPlayerUpdated(account.uid, ctx.logger);
      await syncPetToGroup(account, ctx.logger, 'SelectPetSkin');
      ctx.logger.info(
        `[pet] SelectPetSkin uid=${account.uid} pet_id=${petId} skin_id=${record.skin_id} ` + petLogFields(account)
      );
    } else {
      ctx.logger.warn(
        `[pet] SelectPetSkin invalid uid=${account.uid} pet_id=${petId} skin_id=${skinId}`
      );
    }
    return {};
  });
}

module.exports = {
  endpoint: 'SelectPetSkin',
  reqType: 'CSSelectPetSkinReq',
  resType: 'Empty',
  handler
};

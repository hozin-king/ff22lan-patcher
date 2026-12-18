'use strict';

/** SelectPet overlay: selection is persisted in pet_state, selected_pet_id,
 * and account.pet together (the stock handler only wrote the middle one). */

const { requireAccount } = require('./_shared');
const { getRepo } = require('../db/repo');
const { withAccountLock, publishPlayerUpdated } = require('./_economy');
const getPetList = require('./GetPetList');
const { normalizePetState, petLogFields, setSelectedPet } = require('./_skillLoadout');
const { syncPetToGroup } = require('./_petSync');

async function handleSelectPet(reqObj, ctx) {
  const authenticated = requireAccount(ctx);
  if (!authenticated) return { pets: [], skins: [], actions: [], skills: [] };
  const petId = Number((reqObj && reqObj.pet_id) || 0);
  const isSelected = reqObj && typeof reqObj.is_selected === 'boolean'
    ? reqObj.is_selected : true;

  await withAccountLock(authenticated.uid, async () => {
    const repo = getRepo();
    const account = (await repo.getById(authenticated.uid)) || authenticated;
    normalizePetState(account);
    const owned = getPetList.ownedPetAndSkinIds(account).pets;
    if (!isSelected || !petId) {
      setSelectedPet(account, 0);
    } else if (owned.includes(petId)) {
      setSelectedPet(account, petId);
    } else {
      ctx.logger.warn(`[pet] SelectPet unowned uid=${account.uid} pet_id=${petId}`);
    }
    await repo.save(account);
    Object.assign(authenticated, account);
    await publishPlayerUpdated(account.uid, ctx.logger);
    await syncPetToGroup(account, ctx.logger, 'SelectPet');
    ctx.logger.info(
      `[pet] SelectPet uid=${account.uid} pet_id=${petId} `
      + `is_selected=${isSelected} selected=${account.selected_pet_id || 0} `
      + petLogFields(account)
    );
  });
  return getPetList.handler({}, ctx);
}

module.exports = {
  endpoint: 'SelectPet',
  reqType: 'CSSelectPetReq',
  resType: 'CSGetPetListRes',
  handler: handleSelectPet
};

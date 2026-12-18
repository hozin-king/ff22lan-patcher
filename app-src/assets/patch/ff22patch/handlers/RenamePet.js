'use strict';

/** RenamePet overlay: persist the name instead of only echoing it. */

const { requireAccount } = require('./_shared');
const { getRepo } = require('../db/repo');
const { withAccountLock, publishPlayerUpdated } = require('./_economy');
const getPetList = require('./GetPetList');
const { normalizePetState, petLogFields, petRecord } = require('./_skillLoadout');
const { syncPetToGroup } = require('./_petSync');

async function handler(reqObj, ctx) {
  const authenticated = requireAccount(ctx);
  const petId = Number((reqObj && reqObj.pet_id) || 0);
  const name = String((reqObj && reqObj.name) || '').trim().slice(0, 64);
  if (!authenticated) return { pet_id: petId, name };
  return withAccountLock(authenticated.uid, async () => {
    const repo = getRepo();
    const account = (await repo.getById(authenticated.uid)) || authenticated;
    normalizePetState(account);
    const owned = getPetList.ownedPetAndSkinIds(account).pets;
    let savedName = name;
    if (petId && owned.includes(petId)) {
      const record = petRecord(account, petId, true);
      record.name = name;
      normalizePetState(account);
      await repo.save(account);
      Object.assign(authenticated, account);
      await publishPlayerUpdated(account.uid, ctx.logger);
      await syncPetToGroup(account, ctx.logger, 'RenamePet');
    } else {
      const record = petId ? petRecord(account, petId, false) : null;
      savedName = record ? record.name || '' : name;
      ctx.logger.warn(`[pet] RenamePet unowned uid=${account.uid} pet_id=${petId}`);
    }
    ctx.logger.info(`[pet] RenamePet uid=${account.uid} pet_id=${petId} ` + petLogFields(account));
    return { pet_id: petId, name: savedName };
  });
}

module.exports = {
  endpoint: 'RenamePet',
  reqType: 'CSRenamePetReq',
  resType: 'CSRenameRes',
  handler
};

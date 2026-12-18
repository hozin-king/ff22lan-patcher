'use strict';

/** SelectPetSkill overlay.  This endpoint had no handler and fell through
 * to the generic Empty stub, so a chosen pet skill was never persisted.
 * The skill ID is accepted from the client; none is invented server-side. */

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
  const skillId = Number((reqObj && reqObj.skill_id) || 0);
  return withAccountLock(authenticated.uid, async () => {
    const repo = getRepo();
    const account = (await repo.getById(authenticated.uid)) || authenticated;
    normalizePetState(account);
    const owned = getPetList.ownedPetAndSkinIds(account).pets;
    if (petId && skillId && owned.includes(petId)) {
      const record = petRecord(account, petId, true);
      record.selected_skill_id = skillId;
      if (!record.skills.some((s) => Number(s.skill_id) === skillId)) {
        record.skills.push({ skill_id: skillId, skill_level: 1 });
      }
      normalizePetState(account);
      await repo.save(account);
      Object.assign(authenticated, account);
      await publishPlayerUpdated(account.uid, ctx.logger);
      await syncPetToGroup(account, ctx.logger, 'SelectPetSkill');
      ctx.logger.info(
        `[pet] SelectPetSkill uid=${account.uid} pet_id=${petId} skill_id=${skillId} ` + petLogFields(account)
      );
    } else {
      ctx.logger.warn(
        `[pet] SelectPetSkill invalid uid=${account.uid} pet_id=${petId} skill_id=${skillId}`
      );
    }
    return {};
  });
}

module.exports = {
  endpoint: 'SelectPetSkill',
  reqType: 'CSSelectPetSkillReq',
  resType: 'Empty',
  handler
};

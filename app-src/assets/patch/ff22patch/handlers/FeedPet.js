'use strict';

/** FeedPet overlay.  This endpoint had no handler and fell through to the
 * generic Empty stub, so the client was told old/new level and exp were
 * all zero.  No food->exp rate is proven from local files, so none is
 * invented: the reply reports the pet's persisted level/exp unchanged
 * (add_exp 0) instead of resetting the client's display to zero. */

const { requireAccount } = require('./_shared');
const { buildPetInfo, normalizePetState } = require('./_skillLoadout');

function handler(reqObj, ctx) {
  const account = requireAccount(ctx);
  const petId = Number((reqObj && reqObj.pet_id) || 0);
  if (!account || !petId) {
    return { old_level: 0, new_level: 0, old_exp: 0, new_exp: 0, add_exp: 0 };
  }
  normalizePetState(account);
  const pet = buildPetInfo(account, petId);
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  ctx.logger.info(
    `[pet] FeedPet uid=${account.uid} pet_id=${petId} `
    + `food=${Number((reqObj && reqObj.food_id) || 0)}`
    + `x${Number((reqObj && reqObj.food_num) || 0)} level=${pet.level} exp=${pet.exp}`
  );
  return {
    old_level: pet.level,
    new_level: pet.level,
    old_exp: pet.exp,
    new_exp: pet.exp,
    add_exp: 0
  };
}

module.exports = {
  endpoint: 'FeedPet',
  reqType: 'CSFeedPetReq',
  resType: 'CSFeedPetRes',
  handler
};

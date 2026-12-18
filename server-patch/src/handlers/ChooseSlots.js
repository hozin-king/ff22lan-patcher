'use strict';

/** ChooseSlots overlay: collection/dress-up slots may be changed by the
 * client, but indices 0..3 are the selected character's skill loadout and
 * are always rebuilt from the profile.  The stock handler let any
 * ChooseSlots request overwrite those four entries. */

const { requireAccount } = require('./_shared');
const { buildSelectedItemsFull } = require('./_selectedItems');
const { normalizeAccountLoadout } = require('./_skillLoadout');

function handleChooseSlots(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  normalizeAccountLoadout(account);
  const requested = Array.isArray(reqObj && reqObj.slots) ? reqObj.slots : [];
  const selected = account.selected_items || (account.selected_items = {});
  const slots = Array.isArray(selected.slots) ? [...selected.slots] : new Array(16).fill(0);
  while (slots.length < Math.max(16, requested.length)) slots.push(0);
  for (let i = 4; i < requested.length; i += 1) {
    slots[i] = Number(requested[i] || 0);
  }
  selected.slots = slots;
  // Re-assert avatar/clothes/skill slots from the selected profile.
  normalizeAccountLoadout(account);
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  ctx.logger.info(`[avatar] ChooseSlots uid=${account.uid} slots=${slots.length}`);
  return { items: buildSelectedItemsFull(account) };
}

module.exports = {
  endpoint: 'ChooseSlots',
  reqType: 'CSChooseSlotsReq',
  resType: 'CSGetSelectedItemsRes',
  handler: handleChooseSlots
};

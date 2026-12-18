'use strict';

/** ChooseLoadout overlay: see ChooseBanner — never echo stale skill
 * slots back to the lobby.  Stock loadout-list behaviour preserved. */

const { requireAccount } = require('./_shared');
const { buildSelectedItemsFull } = require('./_selectedItems');
const { normalizeAccountLoadout } = require('./_skillLoadout');

function handler(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  normalizeAccountLoadout(account);
  if (Array.isArray(reqObj.loadouts) && reqObj.loadouts.length) {
    account.selected_items = account.selected_items || {};
    account.selected_items.loadouts = reqObj.loadouts.slice();
  }
  normalizeAccountLoadout(account);
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  return { items: buildSelectedItemsFull(account) };
}

module.exports = {
  endpoint: 'ChooseLoadout',
  reqType: 'CSChooseLoadoutReq',
  resType: 'CSGetSelectedItemsRes',
  handler
};

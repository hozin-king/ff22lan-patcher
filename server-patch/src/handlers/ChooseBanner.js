'use strict';

/** ChooseBanner overlay: stock handler echoed selected_items verbatim, so
 * stale/zero skill slots were sent back to the lobby.  Normalise the
 * loadout (profile -> selected_items.slots 0..3) before and after the
 * banner change, like ChooseSlots. */

const { requireAccount } = require('./_shared');
const { buildSelectedItemsFull } = require('./_selectedItems');
const { normalizeAccountLoadout } = require('./_skillLoadout');

function handleChooseBanner(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  normalizeAccountLoadout(account);
  if (reqObj && reqObj.banner_id != null) {
    account.selected_items = account.selected_items || {};
    account.selected_items.banner_id = reqObj.banner_id;
  }
  normalizeAccountLoadout(account);
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  return { items: buildSelectedItemsFull(account) };
}

module.exports = {
  endpoint: 'ChooseBanner',
  reqType: null,
  resType: null,
  handler: handleChooseBanner
};

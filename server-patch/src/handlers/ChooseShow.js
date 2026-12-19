'use strict';

/** ChooseShow overlay: see ChooseBanner — never echo stale skill slots
 * back to the lobby. */

const { requireAccount } = require('./_shared');
const { buildSelectedItemsFull } = require('./_selectedItems');
const { normalizeAccountLoadout } = require('./_skillLoadout');

function handler(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  normalizeAccountLoadout(account);
  const shows = Array.isArray(reqObj.shows) ? reqObj.shows.map(Number) : [];
  account.selected_items = account.selected_items || {};
  account.selected_items.shows = shows;
  // Pilihan backsound (item 913 di shows) dicatat + disinkron cloud.
  try {
    const sc = require('../utils/socialCloud');
    const bs = shows.find((id) => sc.isBacksoundId(id));
    if (bs) account.ff22_backsound_selected = bs;
    sc.syncBacksoundSoon(account);
  } catch (_) { /* cloud tidak menggagalkan equip */ }
  normalizeAccountLoadout(account);
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  return { items: buildSelectedItemsFull(account) };
}

module.exports = {
  endpoint: 'ChooseShow',
  reqType: null,
  resType: null,
  handler
};

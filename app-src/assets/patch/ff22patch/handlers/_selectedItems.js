'use strict';

/**
 * _selectedItems.js — SelectedItems fields 10-13 that the stock
 * buildSelectedItems (_shared.js, not part of this overlay) omits:
 *
 *   pve_primary_weapon_skin = 10
 *   ranking_cards           = 11
 *   pin_id                  = 12
 *   game_bag_show           = 13
 *
 * (protocol/protos/proto.proto, message SelectedItems.)  Because the
 * stock builder drops them, an equipped pin / game-bag show / PVE
 * primary weapon skin / ranking card never echoed back in GetBackpack
 * or any Choose* response, so the client reverted the equip on the
 * next fetch even if it had been stored.  Overlay handlers wrap the
 * stock builder with this helper instead of forking _shared.js.
 */

const { buildSelectedItems } = require('./_shared');

function buildSelectedItemsFull(account) {
  const si = (account && account.selected_items) || {};
  const out = buildSelectedItems(account);
  out.pve_primary_weapon_skin = Number(si.pve_primary_weapon_skin || 0);
  out.ranking_cards = Array.isArray(si.ranking_cards)
    ? si.ranking_cards.map(Number).filter(Boolean)
    : [];
  out.pin_id = Number(si.pin_id || 0);
  out.game_bag_show = Number(si.game_bag_show || 0);
  return out;
}

module.exports = { buildSelectedItemsFull };

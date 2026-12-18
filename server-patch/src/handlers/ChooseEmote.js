'use strict';

/** ChooseEmote overlay: see ChooseBanner — never echo stale skill slots
 * back to the lobby. */

const { requireAccount } = require('./_shared');
const { buildSelectedItemsFull } = require('./_selectedItems');
const { normalizeAccountLoadout } = require('./_skillLoadout');

function handleChooseEmote(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  normalizeAccountLoadout(account);
  const slotId = reqObj.slot_id || 0;
  const emoteId = reqObj.emote_id || 0;
  account.selected_items = account.selected_items || {};
  account.selected_items.emotes = account.selected_items.emotes || { emotes: [] };
  const list = account.selected_items.emotes.emotes;
  const existing = list.find((e) => e.slot_id === slotId);
  if (existing) existing.emote_id = emoteId;
  else list.push({ slot_id: slotId, emote_id: emoteId });
  normalizeAccountLoadout(account);
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  ctx.logger.info(`[avatar] ChooseEmote uid=${account.uid} slot=${slotId} emote=${emoteId}`);
  return { items: buildSelectedItemsFull(account) };
}

module.exports = {
  endpoint: 'ChooseEmote',
  reqType: 'CSChooseEmoteReq',
  resType: 'CSGetSelectedItemsRes',
  handler: handleChooseEmote
};

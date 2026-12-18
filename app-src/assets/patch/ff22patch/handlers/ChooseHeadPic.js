'use strict';

/** ChooseHeadPic overlay: see ChooseBanner — never echo stale skill
 * slots back to the lobby. */

const { requireAccount } = require('./_shared');
const { buildSelectedItemsFull } = require('./_selectedItems');
const { normalizeAccountLoadout } = require('./_skillLoadout');

function handleChooseHeadPic(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  normalizeAccountLoadout(account);
  if (reqObj && reqObj.head_pic != null) {
    account.selected_items = account.selected_items || {};
    account.selected_items.head_pic = reqObj.head_pic;
  }
  normalizeAccountLoadout(account);
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  return { items: buildSelectedItemsFull(account) };
}

module.exports = {
  endpoint: 'ChooseHeadPic',
  reqType: null,
  resType: null,
  handler: handleChooseHeadPic
};

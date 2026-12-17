/**
 * GetRoomList (RoomListReq -> RoomListRes)
 * reference: handle_GetRoomList @ htpp.py:6059 — empty stub.
 *
 * FF22_DUMMY overlay: with the flag on, the HTTP room list mirrors the TCP
 * ROOM/ROOMLIST list — real waiting rooms merged with the deterministic
 * dummy custom rooms (BR/CS/TDM/Training/Lone Wolf labels), deduped by id
 * and filtered by req.game_modes when given. Joining happens over TCP
 * (ROOM/JOIN), which materialises a dummy room on first join. With the
 * flag off this returns the original empty stub exactly.
 */

'use strict';

const { requireAccount } = require('./_shared');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');

async function handleGetRoomList(reqObj, ctx) {
  if (!dummy.enabled()) return { room_list: [] };
  const account = requireAccount(ctx);
  if (account) await activity.touch(ctx);
  let real = [];
  try {
    real = await require('../tcp/rooms').list(reqObj || {});
  } catch (e) {
    if (ctx.logger) ctx.logger.warn(`[dummy] GetRoomList real rooms failed: ${e.message}`);
  }
  const room_list = activity.mergeRoomList(real, reqObj || {});
  if (ctx.logger) {
    ctx.logger.info(`[dummy] GetRoomList uid=${account ? account.uid : '-'} -> ${room_list.length} room(s) (${real.length} real)`);
  }
  return { room_list };
}

module.exports = {
  endpoint: 'GetRoomList',
  reqType: 'RoomListReq',
  resType: 'RoomListRes',
  handler: handleGetRoomList
};

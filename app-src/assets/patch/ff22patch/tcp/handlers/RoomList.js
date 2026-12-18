'use strict';

// ROOM / ROOMLIST (RoomListReq -> RoomListRes). Returns the WAITING rooms as RoomBasicInfo.
// FF22_DUMMY overlay: deterministic dummy custom rooms (BR/CS/TDM/Training/
// League/Pet Mania/Pet Rumble) are merged into the list; a dummy
// room that a real player already joined appears once, as the real record.
// req room_type/room_tab_type/game_modes filter both real and dummy rooms.
const { EProtocol, ECustomRoom } = require('../protocol');
const rooms = require('../rooms');
const dummy = require('../../handlers/_dummy');
const activity = require('../../handlers/_dummy_activity');

async function handler(reqObj, ctx) {
  const real = await rooms.list(reqObj);
  const room_list = dummy.enabled() ? activity.mergeRoomList(real, reqObj || {}) : real;
  ctx.logger.info(`[tcp] RoomList uid=${ctx.account.uid} -> ${room_list.length} room(s) (${real.length} real)`);
  return { room_list };
}

module.exports = {
  protocol: EProtocol.ROOM,        // 14
  subcmd: ECustomRoom.ROOMLIST,    // 1
  reqType: 'tcp.RoomListReq',
  resType: 'tcp.RoomListRes',
  handler
};

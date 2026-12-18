'use strict';

// ROOM / CREATE (RoomCreateReq -> RoomInfo). The host creates a private room; the reply is
// the full RoomInfo under CREATE(2) (the client's RequestCreateRoom hides its waiting dialog
// on this subcmd). No broadcast — the owner is the only member.
//
// Overlay: creating while already seated in another room (e.g. a dummy
// room joined from the list, or a stale record) used to fail
// ALREADYINROOM and the create button appeared dead. Leave the previous
// room first (usual LEAVE/DISMISS broadcasts), then create. rooms.create
// floors room_type/max_spectator_num so the new room always belongs to a
// tab and can always be spectated.
const { EProtocol, ECustomRoom } = require('../protocol');
const rooms = require('../rooms');
const roomops = require('../_roomops');

async function handler(reqObj, ctx) {
  return rooms.runOp(ctx, async () => {
    await roomops.leavePreviousRoom(ctx.account.uid, 0, ctx);
    const room = await rooms.create(ctx.account, reqObj);
    return rooms.toRoomInfo(room);
  });
}

module.exports = {
  protocol: EProtocol.ROOM,        // 14
  subcmd: ECustomRoom.CREATE,      // 2
  reqType: 'tcp.RoomCreateReq',
  resType: 'tcp.RoomInfo',
  handler
};

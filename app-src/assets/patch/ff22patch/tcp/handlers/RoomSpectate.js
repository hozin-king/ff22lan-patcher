'use strict';

// ROOM / SPECTATE (RoomSpectateReq, subcmd 4) + GROUP / JOINROOM (19) /
// SPECTATEROOM (20). NONE of these had a handler in the stock server or
// the overlay, so the room list's Bergabung/Spectate buttons silently did
// nothing whenever the client sent them (in a group — even the auto solo
// group — Bergabung sends GROUP/JOINROOM and Spectate sends
// GROUP/SPECTATEROOM; Spectate alone sends ROOM/SPECTATE).
//
// All three funnel into ../_roomops.enterRoom, which broadcasts
// JOIN_NTF(5) with the caller in join_player_list (the client's
// enter-room gate) and the full RoomInfo (spectators included).
// Spectating an INGAME room also pushes the match handoff immediately.
const { EProtocol, ECustomRoom, EGroup } = require('../protocol');
const rooms = require('../rooms');
const groups = require('../groups');
const roomops = require('../_roomops');

async function spectateHandler(reqObj, ctx) {
  return rooms.runOp(ctx, async () => {
    await roomops.enterRoom(reqObj, ctx, { role: roomops.ROLE_SPECTATOR });
    return null; // SPECTATE(4) reply is a client no-op; JOIN_NTF(5) drives entry
  });
}

async function groupRoomHandler(reqObj, ctx, role) {
  return rooms.runOp(ctx, async () => {
    // Seat the whole group alongside the caller (best-effort per member).
    const group = (reqObj && reqObj.group_id ? await groups.get(reqObj.group_id).catch(() => null) : null)
      || await groups.getByAccount(ctx.account.uid).catch(() => null);
    await roomops.enterRoom(reqObj, ctx, { role, group });
    return null;
  });
}

module.exports = [
  {
    protocol: EProtocol.ROOM,          // 14
    subcmd: ECustomRoom.SPECTATE,      // 4
    reqType: 'tcp.RoomSpectateReq',
    handler: spectateHandler
  },
  {
    protocol: EProtocol.GROUP,         // 5
    subcmd: EGroup.JOINROOM,           // 19
    reqType: 'tcp.GroupJoinRoomReq',
    handler: (reqObj, ctx) => groupRoomHandler(reqObj, ctx, roomops.ROLE_MEMBER)
  },
  {
    protocol: EProtocol.GROUP,         // 5
    subcmd: EGroup.SPECTATEROOM,       // 20
    reqType: 'tcp.GroupSpectateRoomReq',
    handler: (reqObj, ctx) => groupRoomHandler(reqObj, ctx, roomops.ROLE_SPECTATOR)
  }
];

'use strict';

// ROOM / JOIN (RoomJoinReq). Join by room_id or join-code. The JOIN(3) reply is a client NO-OP
// (subcmd 3 is in OnMsgCustomRoom's default set), so we do NOT reply to it. Instead we broadcast
// JOIN_NTF(5) = tcp.RoomJoinNtf{join_player_list, room_info} to ALL members INCLUDING the joiner:
//   - existing members (CheckIsInRoom()==true) -> UpdateCurrentRoomInfo, refresh the roster.
//   - the JOINER (not yet in room) -> its case-5 handler searches join_player_list for its OWN
//     account_id and, on a hit, enters + fires OpenCustomRoom -> PushNavigation<UICustomRoomController>
//     (the room-list -> in-room transition). So join_player_list MUST contain the joiner, else the
//     joiner stays stuck on the room list (the bug this fixes).
const { EProtocol, ECustomRoom, ECustomRoomErr } = require('../protocol');
const rooms = require('../rooms');
const { getBus } = require('../../bus/instance');
const dummy = require('../../handlers/_dummy');
const activity = require('../../handlers/_dummy_activity');

// FF22_DUMMY: joining a dummy room materialises it as a real room record
// (same bus layout rooms.js uses) seated with dummy members, then the
// caller joins through the normal rooms.join path. Ownership transfers to
// the first real joiner so ROOM/START works (a dummy owner has no session
// to press start). Re-joining is idempotent: JOIN_NTF is re-broadcast
// instead of erroring ALREADYINROOM. A stale dummy-only room is reset to
// the deterministic template; a room with real members is never reset.
async function joinDummyRoom(reqObj, ctx) {
  const roomId = Number(reqObj.room_id);
  const bus = getBus();
  if (!bus) throw new rooms.RoomError(ECustomRoomErr.NOROOM);
  const existing = await rooms.get(roomId);
  const realMembers = existing
    ? existing.members.filter((m) => !dummy.isDummyPlayerId(m.account_id))
    : [];
  if (!existing || realMembers.length === 0) {
    const record = activity.dummyRoomRecord(roomId, ctx.account.region);
    for (const m of record.members) {
      const otherRoomId = await rooms.roomIdOf(m.account_id);
      if (otherRoomId && otherRoomId !== roomId) {
        const res = await rooms.leave(m.account_id);
        if (res && res.dismissed) {
          rooms.broadcast({ members: res.members }, m.account_id, ECustomRoom.DISMISS_NTF,
            'tcp.RoomDismissNtf', rooms.dismissNtf(res.room, m.account_id, 2));
        } else if (res) {
          rooms.broadcast(res.room, m.account_id, ECustomRoom.LEAVE_NTF,
            'tcp.RoomLeaveNtf', rooms.leaveNtf(res.room, res.leaver));
        }
      }
    }
    await bus.hset('rooms', String(roomId), JSON.stringify(record));
    for (const m of record.members) {
      await bus.hset('room:members', String(m.account_id), String(roomId));
    }
    ctx.logger.info(`[dummy] RoomJoin materialised dummy room ${roomId} "${record.name}" members=${record.members.length}`);
  }
  let room; let joiner;
  try {
    ({ room, joiner } = await rooms.join(ctx.account, reqObj));
  } catch (e) {
    if (e instanceof rooms.RoomError && e.code === ECustomRoomErr.ALREADYINROOM) {
      room = await rooms.get(roomId);
      joiner = room && room.members.find((m) => Number(m.account_id) === Number(ctx.account.uid));
      if (!room || !joiner) throw e;
    } else {
      throw e;
    }
  }
  if (dummy.isDummyPlayerId(room.owner)) {
    room.owner = Number(ctx.account.uid);
    await bus.hset('rooms', String(roomId), JSON.stringify(room));
  }
  rooms.broadcast(room, null, ECustomRoom.JOIN_NTF, 'tcp.RoomJoinNtf', rooms.joinNtf(room, joiner));
  return null;
}

async function handler(reqObj, ctx) {
  if (dummy.enabled() && activity.isDummyRoomId(reqObj && reqObj.room_id)) {
    return rooms.runOp(ctx, () => joinDummyRoom(reqObj, ctx));
  }
  return rooms.runOp(ctx, async () => {
    const { room, joiner } = await rooms.join(ctx.account, reqObj);
    // exceptId=null -> reaches ALL real members (incl. the joiner); joinNtf puts the joiner in
    // join_player_list, which is the joiner's enter-room gate.
    rooms.broadcast(room, null, ECustomRoom.JOIN_NTF, 'tcp.RoomJoinNtf', rooms.joinNtf(room, joiner));
    return null; // JOIN(3) reply is a client no-op; JOIN_NTF(5) above drives both entry + refresh
  });
}

module.exports = {
  protocol: EProtocol.ROOM,        // 14
  subcmd: ECustomRoom.JOIN,        // 3
  reqType: 'tcp.RoomJoinReq',
  handler
};

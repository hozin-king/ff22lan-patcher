'use strict';

/**
 * ZDummySocialTcp — TCP social simulation for FF22_DUMMY.
 *
 * The "Z" prefix is load-order engineering, not style: src/tcp/router.js
 * loads handler files alphabetically and later registrations win, so this
 * module must sort AFTER GroupOps.js to override GROUP INVITE/ACCEPT/JOIN
 * for dummy targets (non-dummy targets delegate to the exact original
 * groups.* logic). Everything else here was previously UNROUTED:
 *
 *   CHAT(30)/LIKE_MSG(2)         like a dummy -> dummy likes back
 * (CHANNEL/world chat lives in ChannelChat.js + ../_dummyChat.js — clan /
 * whisper / group / room chat channels are not routed there or here.)
 *   ROOM(14)/INVITE(22)          invite dummy -> dummy joins your room;
 *                                invite real player -> RoomInviteNtf push
 *   GROUP(5)/INVITE(2)           invite dummy -> dummy accepts into your group
 *   GROUP(5)/ACCEPT(4)           accept dummy invite -> dummy group materialises
 *   GROUP(5)/JOIN(33)            join dummy -> dummy group materialises, you join
 *
 * Honest limits: dummy players have no session, so "accepting" is simulated
 * by seating the dummy in the real group/room record on the bus. They then
 * appear in GROUPINFO/RoomInfo like any member, but the match layer still
 * cannot hand them a match (no account row) — that is the match agent's
 * domain. With FF22_DUMMY off, like/room-invite return no-reply exactly
 * like the unrouted original, and group ops delegate.
 */

const { EProtocol, EGroup, EGroupErr, EGroupLeaveReason, ECustomRoom, ECustomRoomErr } = require('../protocol');
const groups = require('../groups');
const rooms = require('../rooms');
const { getBus } = require('../../bus/instance');
const dummy = require('../../handlers/_dummy');
const activity = require('../../handlers/_dummy_activity');

// tcp.EChat.Proto (not exported by ../protocol).
const EChat = { REPORT_CHAT: 1, LIKE_MSG: 2 };

function chatDelayMs(step = 0) {
  const base = Number(process.env.FF22_DUMMY_CHAT_DELAY_MS);
  const ms = Number.isFinite(base) && base >= 0 ? base : 700;
  return ms * (step + 1);
}

/** Push to the caller, optionally delayed so it reads as a reply. */
function pushToCaller(ctx, protocol, cmd, typeName, obj, step = 0) {
  const send = () => {
    try {
      if (ctx.gateway && typeof ctx.gateway.notify === 'function') {
        ctx.gateway.notify(ctx.account.uid, protocol, cmd, typeName, obj);
      } else {
        activity.pushToCaller(ctx.account, protocol, cmd, typeName, obj, ctx.logger);
      }
    } catch (e) {
      ctx.logger.warn(`[dummy] tcp push ${typeName} failed: ${e.message}`);
    }
  };
  const delay = chatDelayMs(step);
  if (delay > 0) {
    const t = setTimeout(send, delay);
    if (t.unref) t.unref();
  } else {
    send();
  }
}


const likeMsgHandler = {
  protocol: EProtocol.CHAT, // 30
  subcmd: EChat.LIKE_MSG,
  reqType: 'tcp.LikeMsgReq',
  resType: 'tcp.Empty',
  handler(reqObj, ctx) {
    if (!dummy.enabled()) return null;
    const list = Array.isArray(reqObj && reqObj.like_list) ? reqObj.like_list : [];
    list.filter((l) => l && l.liked && dummy.isDummyPlayerId(l.account_id))
      .slice(0, 5)
      .forEach((l, i) => {
        // The dummy likes the caller back.
        pushToCaller(ctx, EProtocol.CHAT, EChat.LIKE_MSG, 'tcp.LikeMsgReq', {
          sender_id: Number(l.account_id),
          like_list: [{ account_id: Number(ctx.account.uid), liked: true }]
        }, i);
        ctx.logger.info(`[dummy] LikeMsg uid=${ctx.account.uid} -> dummy ${l.account_id} (liked back)`);
      });
    return {};
  }
};

// --- room invite --------------------------------------------------------------

async function stealDummyFromRoom(dummyId, exceptRoomId) {
  const otherRoomId = await rooms.roomIdOf(dummyId);
  if (!otherRoomId || otherRoomId === exceptRoomId) return;
  const res = await rooms.leave(dummyId);
  if (res && res.dismissed) {
    rooms.broadcast({ members: res.members }, dummyId, ECustomRoom.DISMISS_NTF,
      'tcp.RoomDismissNtf', rooms.dismissNtf(res.room, dummyId, 2));
  } else if (res) {
    rooms.broadcast(res.room, dummyId, ECustomRoom.LEAVE_NTF,
      'tcp.RoomLeaveNtf', rooms.leaveNtf(res.room, res.leaver));
  }
}

const roomInviteHandler = {
  protocol: EProtocol.ROOM, // 14
  subcmd: ECustomRoom.INVITE, // 22
  reqType: 'tcp.RoomInviteReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    if (!dummy.enabled()) return null; // originally unrouted
    const inviteeId = Number(reqObj && reqObj.invitee_id);
    const roomId = await rooms.roomIdOf(ctx.account.uid);
    const room = roomId ? await rooms.get(roomId) : null;
    if (!room) {
      ctx.logger.info(`[dummy] RoomInvite uid=${ctx.account.uid} -> ${inviteeId} ignored: caller not in a room`);
      return {};
    }
    if (!dummy.isDummyPlayerId(inviteeId)) {
      // Real invitee: push the invite notification (previously unrouted).
      const inviter = room.members.find((m) => Number(m.account_id) === Number(ctx.account.uid));
      rooms.pushToAccount(inviteeId, ECustomRoom.INVITE_NTF, 'tcp.RoomInviteNtf', {
        room_id: room.id,
        inviter_info: inviter ? rooms.playerInfo(inviter, room.map_id)
          : activity.roomPlayerInfo(ctx.account, 1, room.map_id),
        map_id: room.map_id, game_mode: room.game_mode, group_mode: room.group_mode,
        owner_id: room.owner, room_type: room.room_type || 0
      });
      ctx.logger.info(`[dummy] RoomInvite uid=${ctx.account.uid} -> real ${inviteeId} room=${room.id}`);
      return {};
    }
    // Dummy invitee accepts: seat them in the caller's room record.
    if (room.members.some((m) => Number(m.account_id) === inviteeId)) return {}; // idempotent
    if (room.members.length >= (room.max_member_num || 8)) {
      ctx.ret = ECustomRoomErr.REACHMAXMEMBERS;
      return {};
    }
    const bus = getBus();
    if (!bus) { ctx.ret = ECustomRoomErr.NOROOM; return {}; }
    await stealDummyFromRoom(inviteeId, room.id);
    const acc = dummy.dummyAccountById(inviteeId, ctx.account.region);
    const counts = [0, 0];
    for (const m of room.members) counts[((m.group_id || 1) - 1) % 2] += 1;
    const groupId = counts[0] <= counts[1] ? 1 : 2;
    const sel = acc.selected_items || {};
    const member = {
      account_id: inviteeId, nickname: acc.nickname,
      head_pic: sel.head_pic || 0, banner_id: sel.banner_id || 0,
      role: 1, group_id: groupId, seat: counts[groupId - 1], ready: true,
      rank: acc.rank || 1, cs_rank: 1
    };
    room.members.push(member);
    await bus.hset('rooms', String(room.id), JSON.stringify(room));
    await bus.hset('room:members', String(inviteeId), String(room.id));
    rooms.broadcast(room, null, ECustomRoom.JOIN_NTF, 'tcp.RoomJoinNtf', rooms.joinNtf(room, member));
    ctx.logger.info(`[dummy] RoomInvite uid=${ctx.account.uid} -> dummy ${inviteeId} joined room=${room.id}`);
    return {};
  }
};

// --- group invite / accept / join ----------------------------------------------

async function broadcastDummyGroupLeave(dummyId, exceptGroupId) {
  const prev = await groups.getByAccount(dummyId);
  if (!prev || Number(prev.id) === Number(exceptGroupId)) return null;
  return prev; // snapshot; groups.accept() performs the actual leave
}

function notifyPrevGroupLeave(prev, dummyId) {
  if (!prev) return;
  const remaining = (prev.members || []).filter((m) => Number(m.account_id) !== Number(dummyId));
  if (!remaining.length) return;
  groups.broadcast({ ...prev, members: remaining }, null, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', {
    leaver_id: Number(dummyId),
    reason: EGroupLeaveReason.NORMAL,
    group_info: groups.toGroupInfo({ ...prev, members: remaining })
  });
}

/** Seed a dummy-captain group record (captain + one teammate) on the bus. */
async function materializeDummyGroup(captainId, ctx) {
  const bus = getBus();
  if (!bus) throw new groups.GroupError(EGroupErr.NOGROUP);
  const existing = await groups.get(captainId);
  const realMembers = existing
    ? existing.members.filter((m) => !dummy.isDummyPlayerId(m.account_id))
    : [];
  if (existing && realMembers.length) return existing; // never reset a live group
  const all = dummy.dummyAccounts(ctx.account.region);
  const captainIdx = all.findIndex((a) => Number(a.uid) === Number(captainId));
  const captain = all[captainIdx];
  const teammate = all[(captainIdx + 1) % all.length];
  for (const acc of [captain, teammate]) {
    const prev = await broadcastDummyGroupLeave(acc.uid, captainId);
    if (prev) {
      await groups.leave(acc.uid, EGroupLeaveReason.NORMAL);
      notifyPrevGroupLeave(prev, acc.uid);
    }
  }
  const memberRecord = (acc) => {
    const sel = acc.selected_items || {};
    return {
      account_id: Number(acc.uid), nickname: acc.nickname, region: acc.region || 'ME',
      join_time: Math.floor(Date.now() / 1000), level: acc.level || 1,
      avatar_id: sel.avatar_id || 101000001, skin_color: sel.skin_color || 38,
      clothes: [], ready: true, rank: acc.rank || 1,
      ranking_points: acc.ranking_points || 0, banner_id: sel.banner_id || 0,
      head_pic: sel.head_pic || 0, role: 0, shows: [], available_maps: [1],
      cs_rank: 1, cs_ranking_points: 0, using_version: 0
    };
  };
  const group = {
    id: Number(captainId), // client derives leader from group_id == captain uid
    region: ctx.account.region || captain.region || 'ME',
    auto_group: true,
    group_mode: 3, // QUAD
    map_ids: [1],
    game_mode: 1, // BattleRoyale
    difficulty: 0,
    match_mode: 1,
    group_code: String(100000 + ((Number(captainId) * 7919) % 900000)),
    is_public: false,
    secret_code: '',
    required_rank: 0,
    group_tag: '',
    state: 0,
    members: [memberRecord(captain), memberRecord(teammate)],
    createdAt: Date.now(),
    ff22_dummy: true
  };
  await bus.hset('groups', String(group.id), JSON.stringify(group));
  for (const m of group.members) await bus.hset('group:members', String(m.account_id), String(group.id));
  ctx.logger.info(`[dummy] materialised dummy group ${group.id} captain=${captain.nickname}`);
  return group;
}

async function acceptIntoGroup(account, groupId, ctx, availableMaps) {
  const { group, already } = await groups.accept(account, {
    group_id: groupId, available_maps: availableMaps
  });
  const info = groups.toGroupInfo(group);
  groups.broadcast(group, already ? account.uid : null, EGroup.JOIN_NTF, 'tcp.GroupInfo', info);
  if (already) groups.pushToAccount(account.uid, EGroup.JOIN_NTF, 'tcp.GroupInfo', info);
  return group;
}

const groupInviteHandler = {
  protocol: EProtocol.GROUP, // 5
  subcmd: EGroup.INVITE, // 2
  reqType: 'tcp.GroupInviteReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    const inviteeId = Number(reqObj && reqObj.invitee_id);
    if (!dummy.enabled() || !dummy.isDummyPlayerId(inviteeId)) {
      return groups.runOp(ctx, async () => { await groups.invite(ctx.account, reqObj); return {}; });
    }
    // Dummy invitee auto-accepts into the caller's group (created on the
    // spot when the caller has none yet, so inviting from the friend list
    // works without a manual CREATE first).
    return groups.runOp(ctx, async () => {
      let group = await groups.getByAccount(ctx.account.uid);
      if (!group) group = await groups.create(ctx.account, {});
      if (group.members.some((m) => Number(m.account_id) === inviteeId)) return {}; // idempotent
      const prev = await broadcastDummyGroupLeave(inviteeId, group.id);
      const acc = dummy.dummyAccountById(inviteeId, ctx.account.region);
      await acceptIntoGroup(acc, group.id, ctx, group.map_ids);
      notifyPrevGroupLeave(prev, inviteeId);
      ctx.logger.info(`[dummy] GroupInvite uid=${ctx.account.uid} -> dummy ${inviteeId} joined group=${group.id}`);
      return {};
    });
  }
};

const groupAcceptHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.ACCEPT, // 4
  reqType: 'tcp.GroupAcceptReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    const targetId = dummy.isDummyPlayerId(reqObj && reqObj.group_id)
      ? Number(reqObj.group_id)
      : (dummy.isDummyPlayerId(reqObj && reqObj.inviter_account_id)
        ? Number(reqObj.inviter_account_id) : 0);
    if (!dummy.enabled() || !targetId) {
      return groups.runOp(ctx, async () => {
        await acceptIntoGroup(ctx.account, reqObj.group_id, ctx, reqObj.available_maps);
        return {};
      });
    }
    return groups.runOp(ctx, async () => {
      await materializeDummyGroup(targetId, ctx);
      await acceptIntoGroup(ctx.account, targetId, ctx, reqObj.available_maps);
      ctx.logger.info(`[dummy] GroupAccept uid=${ctx.account.uid} joined dummy group=${targetId}`);
      return {};
    });
  }
};

const groupJoinHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.JOIN, // 33
  reqType: 'tcp.GroupJoinReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    const participantId = Number(reqObj && reqObj.participant_id);
    if (!dummy.enabled() || !dummy.isDummyPlayerId(participantId)) {
      return groups.runOp(ctx, async () => {
        const res = await groups.joinRequestOrAccept(ctx.account, reqObj);
        if (res.mode === 'joined') {
          const info = groups.toGroupInfo(res.group);
          groups.broadcast(res.group, res.already ? ctx.account.uid : null, EGroup.JOIN_NTF, 'tcp.GroupInfo', info);
          if (res.already) groups.pushToAccount(ctx.account.uid, EGroup.JOIN_NTF, 'tcp.GroupInfo', info);
        }
        return {};
      });
    }
    // Joining a dummy: their group materialises and the caller is let in
    // directly (a dummy captain cannot approve a join request).
    return groups.runOp(ctx, async () => {
      await materializeDummyGroup(participantId, ctx);
      await acceptIntoGroup(ctx.account, participantId, ctx, reqObj.available_maps);
      ctx.logger.info(`[dummy] GroupJoin uid=${ctx.account.uid} joined dummy group=${participantId}`);
      return {};
    });
  }
};

module.exports = [
  likeMsgHandler,
  roomInviteHandler,
  groupInviteHandler,
  groupAcceptHandler,
  groupJoinHandler
];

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
 *   ROOM(14)/INVITE(22)          invite dummy -> dummy joins your room (ready);
 *                                invite real player -> RoomInviteNtf push
 *   GROUP(5)/INVITE(2)           invite dummy -> dummy accepts into your group
 *   GROUP(5)/ACCEPT(4)           accept dummy invite -> dummy group materialises
 *   GROUP(5)/JOIN(33)            join dummy -> dummy group materialises, you join
 *
 * Lobby ready/start overrides (delegate to the original GroupOps /
 * MatchmakingGroupStart handlers, only dummy state is repaired first):
 *
 *   GROUP(5)/READY(15)           dummy teammates are forced ready; in a
 *                                dummy-captain group, all-real-ready auto-
 *                                starts matchmaking (the dummy captain has
 *                                no client to press START); un-ready cancels
 *                                the queue (GroupOps, every group) and every
 *                                cancel path re-arms real members' ready
 *                                flags so Siap works again after a cancel
 *   GROUP(5)/START(9)            heal dummy ready + group_mode capacity
 *   MATCHMAKING(3)/GROUPSTART(3) same heal before the original handler
 *
 * Why: groups.accept() seats every joiner with ready=false (correct for a
 * real player, who then presses READY). A dummy has no client, so an
 * invited dummy stayed not-ready forever and the leader's start button
 * never enabled ("tombol siap tidak bisa dipencet"). Symmetrically, after
 * accepting a dummy captain's invite the real player could ready up but
 * nobody ever started the match.
 *
 * Honest limits: dummy players have no session, so "accepting" is simulated
 * by seating the dummy in the real group/room record on the bus. They then
 * appear in GROUPINFO/RoomInfo like any member, but the match layer still
 * cannot hand them a match (no account row) — that is the match agent's
 * domain. With FF22_DUMMY off, like/room-invite return no-reply exactly
 * like the unrouted original, and group ops delegate.
 */

const {
  EProtocol, EGroup, EGroupErr, EGroupLeaveReason, ECustomRoom, ECustomRoomErr, EMatchmaking
} = require('../protocol');
const groups = require('../groups');
const rooms = require('../rooms');
const matchmaker = require('../matchmaker');
const { stopGroupMatchmaking } = require('../_stopMatchmaking');
const { getBus } = require('../../bus/instance');
const { getRepo } = require('../../db/repo');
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


// --- lobby ready/start helpers -------------------------------------------------

/** Delay before a dummy captain auto-starts, so the client renders the
 *  ready state first. FF22_DUMMY_START_DELAY_MS=0 makes it immediate. */
function startDelayMs(group) {
  // Training is instant-entry even with a dummy captain: no cosmetic
  // ready-state delay before the handoff.
  if (group && matchmaker.isTrainingMode(matchmaker.normalizeMode(modeFromGroup(group, null)))) return 0;
  const base = Number(process.env.FF22_DUMMY_START_DELAY_MS);
  if (!Number.isFinite(base) || base < 0) return 800;
  return Math.min(10000, base);
}

function hasDummyMember(group) {
  return !!group && (group.members || []).some((m) => dummy.isDummyPlayerId(m.account_id));
}

function dummyCaptain(group) {
  if (!group || !(group.members || []).length) return false;
  return dummy.isDummyPlayerId(group.members[0].account_id)
    || dummy.isDummyPlayerId(group.id);
}

/** Smallest group_mode (SOLO=0..QUAD=3) whose capacity seats n members. */
function modeForCapacity(n) {
  return Math.max(0, Math.min(3, Number(n || 1) - 1));
}

/**
 * Force every dummy member ready=true. A dummy has no client to press
 * READY, so any ready=false dummy (fresh groups.accept() seat, or a group
 * record persisted before this fix) would block the leader's start button
 * forever. Returns { group, changed } with the freshest record we have;
 * optionally broadcasts READY_NTF so already-seated clients re-render.
 */
async function healDummyReady(group, ctx, broadcast = false) {
  if (!dummy.enabled() || !group) return { group, changed: false };
  let fresh = group;
  let changed = false;
  for (const m of (group.members || [])) {
    if (!dummy.isDummyPlayerId(m.account_id) || m.ready) continue;
    try {
      fresh = await groups.setReady(m.account_id, true);
      changed = true;
    } catch (e) {
      if (ctx && ctx.logger) {
        ctx.logger.warn(`[dummy] heal ready uid=${m.account_id} group=${group.id}: ${e.message}`);
      }
    }
  }
  if (changed && broadcast) {
    groups.broadcast(fresh, null, EGroup.READY_NTF, 'tcp.GroupInfo', groups.toGroupInfo(fresh));
  }
  return { group: fresh, changed };
}

/**
 * Grow group_mode so `needed` members fit (e.g. inviting a dummy while the
 * lobby is still in SOLO mode: capacity 1 would reject the accept with
 * REACHMAXMEMBER). Only the captain can change the mode (groups.change
 * enforces it); a non-captain caller keeps the original error path.
 */
async function ensureGroupCapacity(group, needed, callerId, ctx) {
  if (!group || groups.capacityForMode(group.group_mode) >= needed) return group;
  const captainId = group.members && group.members[0] && Number(group.members[0].account_id);
  if (captainId !== Number(callerId)) return group;
  try {
    const fresh = await groups.change(callerId, {
      group_id: group.id, group_mode: modeForCapacity(needed)
    });
    if (ctx && ctx.logger) {
      ctx.logger.info(`[dummy] group=${group.id} group_mode ${group.group_mode}->${fresh.group_mode} to seat ${needed}`);
    }
    return fresh;
  } catch (e) {
    if (ctx && ctx.logger) ctx.logger.warn(`[dummy] grow group_mode group=${group.id}: ${e.message}`);
    return group;
  }
}

function modeFromGroup(group, ctx) {
  return {
    // Full choice for the random draw (see matchmaker.pickMatchMap).
    map_ids: matchmaker.sanitizeMapIds(group.map_ids),
    game_mode: group.game_mode || 1,
    match_mode: group.match_mode || 1,
    difficulty: group.difficulty || 0,
    group_mode: group.group_mode != null ? group.group_mode : 0,
    host: (ctx && ctx.localAddress) || ''
  };
}

/** Real member accounts only — dummies have no account row / match handoff,
 *  the match server fills their seats with bots (same as GroupOps start). */
async function realMemberAccounts(group, callerAccount) {
  const out = [];
  const callerId = Number(callerAccount && (callerAccount.uid || callerAccount.account_id) || 0);
  for (const m of (group.members || [])) {
    const id = Number(m.account_id);
    if (!id || dummy.isDummyPlayerId(id)) continue;
    if (id === callerId) { out.push(callerAccount); continue; }
    const acc = await getRepo().getById(id).catch(() => null);
    if (acc) out.push(acc);
  }
  return out;
}

// Groups with an auto-start already claimed in this process (double READY
// presses must not enqueue twice / refresh the queue join time).
const autoStarting = new Set();

/** Mirror of GroupOps startHandler, for a dummy captain who cannot press
 *  START: claim matchmaking state, enqueue the real members as a party,
 *  push GROUP START_NTF + MATCHMAKING START_NTF to everyone. */
async function startGroupMatch(group, ctx) {
  const accounts = await realMemberAccounts(group, ctx.account);
  if (!accounts.length) return false;
  await groups.setMatchmakingState(group.id, true);
  const info = groups.toGroupInfo(group);
  // Downloaded maps per real member (dummies excluded from accounts).
  const realIds = new Set(accounts.map((a) => Number(a.uid || a.account_id || 0)));
  const availableByAccount = new Map();
  for (const m of (group.members || [])) {
    if (realIds.has(Number(m.account_id))) {
      availableByAccount.set(Number(m.account_id),
        matchmaker.sanitizeMapIds(m.available_maps));
    }
  }
  const mode = matchmaker.normalizeMode(modeFromGroup(group, ctx));
  await matchmaker.enqueueParty(accounts, mode, group.id, availableByAccount);
  const avgWait = matchmaker.isTrainingMode(mode) ? 0 : 15;
  groups.broadcast(group, null, EGroup.START_NTF, 'tcp.GroupStartNtf', {
    group_info: info, avg_wait_time_sec: avgWait
  });
  groups.broadcast(group, null, EMatchmaking.START_NTF, 'tcp.MatchmakingStartNtf', {
    map_ids: mode.map_ids, game_mode: mode.game_mode, difficulty: mode.difficulty,
    match_mode: mode.match_mode, avg_wait_time_sec: avgWait
  }, EProtocol.MATCHMAKING);
  ctx.logger.info(`[dummy] auto-start group=${group.id} captain=dummy players=[${accounts.map((a) => a.uid).join(',')}]`);
  return true;
}

/**
 * In a dummy-captain group: when every member is ready (dummies always
 * are, after heal), start matchmaking for the real members. Re-checks the
 * fresh record after the delay so an un-ready/leave in between wins.
 */
/** True when a real member is actually in the matchmaker queue. A group
 *  can carry state=MATCHMAKING with an empty queue (match formed/cancelled
 *  through a path that did not reset it, member left, …) — that stale
 *  state must not lock ready/start forever. */
async function anyRealQueued(group) {
  const bus = getBus();
  if (!bus) return false;
  for (const m of (group.members || [])) {
    const id = Number(m.account_id);
    if (!id || dummy.isDummyPlayerId(id)) continue;
    if (await bus.hget('mmqueue', String(id))) return true;
  }
  return false;
}

async function maybeAutoStart(group, ctx) {
  if (!dummy.enabled() || !dummyCaptain(group)) return false;
  if (Number(group.state) === groups.STATE_MATCHMAKING) {
    if (await anyRealQueued(group)) return false;
    // Stale state, heal — but NOT the ready reset that normally ends a
    // cycle: the caller just pressed READY and that press must stick.
    await groups.setMatchmakingState(group.id, false, { resetReady: false });
    group = { ...group, state: groups.STATE_IDLE };
  }
  if (!(group.members || []).every((m) => m.ready)) return false;
  if (!(group.members || []).some((m) => !dummy.isDummyPlayerId(m.account_id))) return false;
  const groupId = Number(group.id);
  if (autoStarting.has(groupId)) return false;
  autoStarting.add(groupId);
  const run = async () => {
    try {
      const fresh = await groups.get(groupId);
      if (!fresh || !dummyCaptain(fresh)) return;
      if (Number(fresh.state) === groups.STATE_MATCHMAKING && await anyRealQueued(fresh)) return;
      const { group: healed } = await healDummyReady(fresh, ctx, true);
      if (!(healed.members || []).every((m) => m.ready)) return;
      await startGroupMatch(healed, ctx);
    } catch (e) {
      ctx.logger.warn(`[dummy] auto-start group=${groupId}: ${e.message}`);
    } finally {
      autoStarting.delete(groupId);
    }
  };
  const delay = startDelayMs(group);
  if (delay > 0) {
    const t = setTimeout(run, delay);
    if (t.unref) t.unref();
  } else {
    await run();
  }
  return true;
}

/** Un-readying in a dummy-captain group cancels the queued match (the
 *  dummy captain cannot press STOP either). The original GroupOps
 *  READY handler now cancels the queue on un-ready for every group, so
 *  this only fires if that path did not run; either way the shared
 *  stop path resets state + ready flags and broadcasts fresh info. */
async function cancelAutoStart(group, ctx) {
  if (!group || Number(group.state) !== groups.STATE_MATCHMAKING) return false;
  autoStarting.delete(Number(group.id));
  await stopGroupMatchmaking(group, ctx.account.uid);
  ctx.logger.info(`[dummy] auto-start cancelled group=${group.id} by uid=${ctx.account.uid}`);
  return true;
}

/** Original handler lookup for delegation (GroupOps exports an array,
 *  MatchmakingGroupStart a single descriptor). Lazy so load order and
 *  partial overlays can never create a require cycle. */
function originalGroupHandler(subcmd) {
  const mod = require('./GroupOps'); // eslint-disable-line global-require
  const list = Array.isArray(mod) ? mod : [mod];
  const found = list.find((h) => h && h.protocol === EProtocol.GROUP && h.subcmd === subcmd);
  if (!found) throw new Error(`GroupOps handler subcmd=${subcmd} not found`);
  return found.handler;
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
        owner_id: room.owner, room_type: room.room_type || 1
      });
      ctx.logger.info(`[dummy] RoomInvite uid=${ctx.account.uid} -> real ${inviteeId} room=${room.id}`);
      return {};
    }
    // Dummy invitee accepts: seat them in the caller's room record, ready.
    const bus = getBus();
    if (!bus) { ctx.ret = ECustomRoomErr.NOROOM; return {}; }
    const seated = room.members.find((m) => Number(m.account_id) === inviteeId);
    if (seated) {
      // Idempotent re-invite; also heal a not-ready dummy record so the
      // owner's start button is not blocked by a teammate who can never
      // press SETREADY.
      if (!seated.ready) {
        seated.ready = true;
        await bus.hset('rooms', String(room.id), JSON.stringify(room));
        rooms.broadcast(room, null, ECustomRoom.SETREADY_NTF,
          'tcp.RoomSetReadyNtf', rooms.setReadyNtf(room));
      }
      return {};
    }
    if (rooms.playingMembers(room).length >= (room.max_member_num || 8)) {
      ctx.ret = ECustomRoomErr.REACHMAXMEMBERS;
      return {};
    }
    await stealDummyFromRoom(inviteeId, room.id);
    const acc = dummy.dummyAccountById(inviteeId, ctx.account.region);
    // Emptier team first, lowest FREE seat in it (member count is not a
    // seat index: switch-seat/leave can leave gaps, and a colliding seat
    // renders on top of an existing member).
    const perTeamCap = Math.max(1, Math.ceil((room.max_member_num || 8) / 2));
    const counts = [0, 0];
    for (const m of rooms.playingMembers(room)) counts[((m.group_id || 1) - 1) % 2] += 1;
    let groupId = 0; let seat = -1;
    for (const gid of (counts[0] <= counts[1] ? [1, 2] : [2, 1])) {
      const taken = new Set(rooms.playingMembers(room)
        .filter((m) => (m.group_id || 1) === gid).map((m) => m.seat));
      seat = -1;
      for (let s = 0; s < perTeamCap; s += 1) if (!taken.has(s)) { seat = s; break; }
      if (seat >= 0) { groupId = gid; break; }
    }
    if (!groupId) { ctx.ret = ECustomRoomErr.REACHMAXMEMBERS; return {}; }
    const sel = acc.selected_items || {};
    const member = {
      account_id: inviteeId, nickname: acc.nickname,
      head_pic: sel.head_pic || 0, banner_id: sel.banner_id || 0,
      role: 1, group_id: groupId, seat, ready: true,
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
      account_id: Number(acc.uid), nickname: acc.nickname, region: acc.region || 'ID',
      join_time: Math.floor(Date.now() / 1000), level: acc.level || 1,
      avatar_id: sel.avatar_id || 101000001, skin_color: sel.skin_color || 38,
      clothes: Array.isArray(sel.clothes) ? [...sel.clothes] : [], ready: true, rank: acc.rank || 1,
      ranking_points: acc.ranking_points || 0, banner_id: sel.banner_id || 0,
      head_pic: sel.head_pic || 0, role: 0,
      shows: Array.isArray(sel.shows) ? [...sel.shows] : [], available_maps: [1],
      cs_rank: acc.cs_rank || 1, cs_ranking_points: acc.cs_ranking_points || 0, using_version: 0
    };
  };
  const group = {
    id: Number(captainId), // client derives leader from group_id == captain uid
    region: ctx.account.region || captain.region || 'ID',
    auto_group: true,
    group_mode: 3, // QUAD
    map_ids: [1],
    game_mode: 1, // BattleRoyale
    difficulty: 0,
    match_mode: 1,
    group_code: String(100000 + ((Number(captainId) * 7919) % 900000)),
    // Public: a recruit post's join button must let the caller straight
    // in. Private would route GROUP/JOIN to a join request addressed to
    // the dummy captain, who has no client to approve it — the button
    // would hang forever.
    is_public: true,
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
  const accepted = await groups.accept(account, {
    group_id: groupId, available_maps: availableMaps
  });
  const { already } = accepted;
  // groups.accept() seats the joiner ready=false. For a dummy joiner (and
  // any dummy already seated) that is a dead end — no client will ever
  // press READY for them — so force dummy members ready BEFORE the
  // JOIN_NTF, making the first GroupInfo the leader sees startable.
  const { group } = await healDummyReady(accepted.group, ctx, false);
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
      if (group.members.some((m) => Number(m.account_id) === inviteeId)) {
        // Idempotent re-invite — but heal a stuck not-ready dummy (record
        // from before the auto-ready fix) instead of silently returning.
        await healDummyReady(group, ctx, true);
        return {};
      }
      // Inviting from SOLO/DUAL lobby mode must not die on capacity.
      group = await ensureGroupCapacity(group, group.members.length + 1, ctx.account.uid, ctx);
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
    // The Rekrut tab's join button may identify the target by
    // partic_group_id (the recruit post's group_id) with participant_id
    // unset/zero; checking participant_id alone sent those joins to
    // joinRequestOrAccept, which failed JOINNONEXISTENTGROUP because
    // the dummy group had never materialised. Accept either field.
    const participantId = dummy.isDummyPlayerId(reqObj && reqObj.participant_id)
      ? Number(reqObj.participant_id)
      : (dummy.isDummyPlayerId(reqObj && reqObj.partic_group_id)
        ? Number(reqObj.partic_group_id) : Number(reqObj && reqObj.participant_id));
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

// --- group ready / start (dummy-aware delegates) --------------------------------

const groupReadyHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.READY, // 15
  reqType: 'tcp.GroupReadyReq',
  resType: 'tcp.GroupInfo',
  async handler(reqObj, ctx) {
    // Original handler first: sets the caller's ready flag, broadcasts
    // READY_NTF to the others, returns GroupInfo (or ctx.ret on error).
    const res = await originalGroupHandler(EGroup.READY)(reqObj, ctx);
    if (!dummy.enabled() || ctx.ret) return res;
    const group = await groups.getByAccount(ctx.account.uid);
    if (!group || !hasDummyMember(group)) return res;
    const { group: healed } = await healDummyReady(group, ctx, true);
    if (dummyCaptain(healed)) {
      if (reqObj && reqObj.ready) await maybeAutoStart(healed, ctx);
      else await cancelAutoStart(healed, ctx);
    }
    // Caller's own reply must show the dummy teammates ready too.
    return groups.toGroupInfo(healed);
  }
};

const groupStartHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.START, // 9
  reqType: 'tcp.GroupStartReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    if (dummy.enabled()) {
      const group = (reqObj && reqObj.group_id ? await groups.get(reqObj.group_id) : null)
        || await groups.getByAccount(ctx.account.uid);
      if (group && hasDummyMember(group)) {
        // Already queued (e.g. dummy-captain auto-start): a second START
        // would only refresh the queue join time and delay the match.
        if (Number(group.state) === groups.STATE_MATCHMAKING && await anyRealQueued(group)) return {};
        const { group: healed } = await healDummyReady(group, ctx, true);
        await ensureGroupCapacity(healed, healed.members.length, ctx.account.uid, ctx);
      }
    }
    return originalGroupHandler(EGroup.START)(reqObj, ctx);
  }
};

const matchmakingGroupStartHandler = {
  protocol: EProtocol.MATCHMAKING, // 3
  subcmd: EMatchmaking.GROUPSTART, // 3
  reqType: 'MatchmakingGroupStartReq',
  resType: 'MatchmakingStartNtf',
  resCmd: EMatchmaking.START_NTF, // 11, same as the original handler
  async handler(reqObj, ctx) {
    if (dummy.enabled()) {
      const group = (reqObj && reqObj.group_id ? await groups.get(reqObj.group_id) : null)
        || await groups.getByAccount(ctx.account.uid);
      if (group && hasDummyMember(group)) {
        if (Number(group.state) === groups.STATE_MATCHMAKING && await anyRealQueued(group)) {
          // Already matching: answer the START_NTF without re-enqueueing.
          const queuedMode = matchmaker.normalizeMode(modeFromGroup(group, ctx));
          return {
            map_ids: queuedMode.map_ids,
            game_mode: queuedMode.game_mode,
            difficulty: queuedMode.difficulty,
            match_mode: queuedMode.match_mode,
            avg_wait_time_sec: matchmaker.isTrainingMode(queuedMode) ? 0 : 15
          };
        }
        const { group: healed } = await healDummyReady(group, ctx, true);
        await ensureGroupCapacity(healed, healed.members.length, ctx.account.uid, ctx);
        // The original handler prefers req.group_mode over the group's;
        // a stale SOLO value would tag the match solo despite teammates.
        if (reqObj && reqObj.group_mode != null
          && groups.capacityForMode(reqObj.group_mode) < healed.members.length) {
          reqObj.group_mode = modeForCapacity(healed.members.length);
        }
      }
    }
    const mod = require('./MatchmakingGroupStart'); // eslint-disable-line global-require
    return mod.handler(reqObj, ctx);
  }
};

module.exports = [
  likeMsgHandler,
  roomInviteHandler,
  groupInviteHandler,
  groupAcceptHandler,
  groupJoinHandler,
  groupReadyHandler,
  groupStartHandler,
  matchmakingGroupStartHandler
];

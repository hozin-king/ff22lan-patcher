'use strict';

/**
 * _roomops.js — shared custom-room entry logic for the overlay handlers
 * (ROOM JOIN/SPECTATE, GROUP JOINROOM/SPECTATEROOM, ROOM CREATE/START).
 *
 * Why this exists: the client's Bergabung/Spectate buttons do not always
 * send ROOM/JOIN(3). In a group (even the auto solo group) they send
 * GROUP/JOINROOM(19) / GROUP/SPECTATEROOM(20), and Spectate alone sends
 * ROOM/SPECTATE(4) — none of which had a handler in the stock server or
 * the overlay, so both buttons silently did nothing. All four routes now
 * funnel into enterRoom() here:
 *
 *   - dummy rooms materialise on first entry (deterministic template,
 *     dummy members + a dummy spectator, ownership to the first real
 *     playing member so START works);
 *   - entering a different room first leaves the previous one (with the
 *     usual LEAVE/DISMISS broadcasts) instead of corrupting membership;
 *   - re-entering the same room is idempotent: JOIN_NTF is re-broadcast
 *     (it is the client's enter-room gate) and a role change
 *     member<->spectator is applied via switchSeat;
 *   - group/players listed on the request are seated too (real accounts
 *     via the repo, dummies from the roster), best-effort per player;
 *   - spectating an INGAME room pushes the match handoff immediately
 *     (the room record keeps the last match_id/server_addr from START).
 */

const logger = require('../logger');
const { ECustomRoom, ECustomRoomErr } = require('./protocol');
const rooms = require('./rooms');
const matchmaker = require('./matchmaker');
const { getBus } = require('../bus/instance');
const { getRepo } = require('../db/repo');
const dummy = require('../handlers/_dummy');
const activity = require('../handlers/_dummy_activity');

const ROLE_MEMBER = rooms.ROLE_MEMBER;
const ROLE_SPECTATOR = rooms.ROLE_SPECTATOR;
// Same suss secret RoomStart/matchmaker hand the client (hex; the client
// HexStringToByte()s it). Kept in one place for every handoff path.
const MATCH_SECRET = '00112233445566778899aabbccddeeff';
const ROOM_MATCH_MODE = 3; // GameServerMatchMode 3 = CUSTOM ROOM (IsCustomRoom)

async function leavePreviousRoom(accountId, exceptRoomId, ctx) {
  const prevId = await rooms.roomIdOf(accountId);
  if (!prevId || Number(prevId) === Number(exceptRoomId)) return null;
  const res = await rooms.leave(accountId);
  if (!res) return null;
  if (res.dismissed) {
    rooms.broadcast({ members: res.members }, accountId, ECustomRoom.DISMISS_NTF,
      'tcp.RoomDismissNtf', rooms.dismissNtf(res.room, accountId, 2));
  } else {
    rooms.broadcast(res.room, accountId, ECustomRoom.LEAVE_NTF,
      'tcp.RoomLeaveNtf', rooms.leaveNtf(res.room, res.leaver));
  }
  if (ctx && ctx.logger) {
    ctx.logger.info(`[room] uid=${accountId} left room=${prevId} to enter room=${exceptRoomId}`);
  }
  return res;
}

/** Seed/heal a dummy room record. Returns the room or null. */
async function materializeDummyRoom(roomId, ctx) {
  const bus = getBus();
  if (!bus) throw new rooms.RoomError(ECustomRoomErr.NOROOM);
  const existing = await rooms.get(roomId);
  const realMembers = existing
    ? existing.members.filter((m) => !dummy.isDummyPlayerId(m.account_id))
    : [];
  if (existing && realMembers.length) {
    // Heal records materialised before the room_type/spectator repair so
    // the room reappears in its tab and stays spectatable.
    const spec = activity.dummyRoomSpec(roomId);
    let healed = false;
    if (spec && Number(existing.room_type) !== Number(spec.room_type)) {
      existing.room_type = spec.room_type; healed = true;
    }
    if (!(existing.max_spectator_num >= 2)) { existing.max_spectator_num = 4; healed = true; }
    if (healed) await bus.hset('rooms', String(roomId), JSON.stringify(existing));
    return existing;
  }
  const record = activity.dummyRoomRecord(roomId, ctx.account.region);
  if (!record) throw new rooms.RoomError(ECustomRoomErr.NOROOM);
  for (const m of record.members) {
    await leavePreviousRoom(m.account_id, roomId, ctx);
  }
  await bus.hset('rooms', String(roomId), JSON.stringify(record));
  for (const m of record.members) {
    await bus.hset('room:members', String(m.account_id), String(roomId));
  }
  ctx.logger.info(`[dummy] materialised dummy room ${roomId} "${record.name}" ` +
    `type=${record.room_type} mode=${record.game_mode} members=${record.members.length}`);
  return record;
}

async function accountForId(id, ctx) {
  const uid = Number(id);
  if (!uid) return null;
  if (uid === Number(ctx.account.uid)) return ctx.account;
  if (dummy.enabled() && dummy.isDummyPlayerId(uid)) {
    return dummy.dummyAccountById(uid, ctx.account.region);
  }
  return getRepo().getById(uid).catch(() => null);
}

/** Extra accounts to seat with the caller: req.players + group members. */
async function companionAccounts(reqObj, ctx, group) {
  const ids = new Set();
  for (const p of (Array.isArray(reqObj.players) ? reqObj.players : [])) {
    const id = Number(p && (p.account_id || p.uid));
    if (id) ids.add(id);
  }
  if (group && Array.isArray(group.members)) {
    for (const m of group.members) ids.add(Number(m.account_id));
  }
  ids.delete(Number(ctx.account.uid));
  const out = [];
  for (const id of ids) {
    let acc = await accountForId(id, ctx);
    if (!acc && group && Array.isArray(group.members)) {
      // Repo miss (stale/partial record): seat from the group member
      // record itself rather than leaving the teammate behind.
      const m = group.members.find((x) => Number(x.account_id) === id);
      if (m) {
        acc = matchmaker.accountFromSnapshot({
          ...m, uid: id, account_id: id,
          region: m.region || ctx.account.region,
          selected_items: {
            avatar_id: m.avatar_id || 0, skin_color: m.skin_color || 0,
            clothes: m.clothes || [], slots: m.slots || [],
            shows: m.shows || [], head_pic: m.head_pic || 0,
            banner_id: m.banner_id || 0
          }
        });
      }
    }
    if (acc) out.push(acc);
  }
  return out;
}

/**
 * Enter a room as member/spectator. reqObj: {room_id, code, players?}.
 * opts: {role, group} — group seats its members alongside the caller.
 * Broadcasts JOIN_NTF to everyone (incl. joiners) and returns
 * {room, joiner, joiners}. Throws rooms.RoomError on a rule failure.
 */
async function enterRoom(reqObj, ctx, opts = {}) {
  const role = Number(opts.role) === ROLE_SPECTATOR ? ROLE_SPECTATOR : ROLE_MEMBER;
  const roomId = Number(reqObj && reqObj.room_id) || 0;
  if (roomId && dummy.enabled() && activity.isDummyRoomId(roomId)) {
    await materializeDummyRoom(roomId, ctx);
  }
  if (roomId) await leavePreviousRoom(ctx.account.uid, roomId, ctx);

  let room; let joiner;
  try {
    ({ room, joiner } = await rooms.join(ctx.account, reqObj, { role }));
  } catch (e) {
    if (!(e instanceof rooms.RoomError) || e.code !== ECustomRoomErr.ALREADYINROOM || !roomId) throw e;
    // Idempotent re-entry (double tap / invite accept / role flip).
    room = await rooms.get(roomId);
    joiner = room && room.members.find((m) => Number(m.account_id) === Number(ctx.account.uid));
    if (!room || !joiner) throw e;
    const wantSpectator = role === ROLE_SPECTATOR;
    if (wantSpectator !== rooms.isSpectator(joiner) && Number(room.owner) !== Number(ctx.account.uid)) {
      const seatReq = wantSpectator
        ? { room_id: roomId, to_role: ROLE_SPECTATOR }
        : { room_id: roomId, to_role: ROLE_MEMBER, to_room_pos: 0, to_group_pos: 0 };
      if (!wantSpectator) {
        // First free seat across both teams.
        const cap = Math.max(1, Math.ceil((room.max_member_num || 8) / 2));
        outer: for (let t = 0; t < 2; t += 1) {
          for (let sIdx = 0; sIdx < cap; sIdx += 1) {
            const taken = rooms.playingMembers(room).some(
              (m) => (m.group_id || 1) === t + 1 && m.seat === sIdx);
            if (!taken) { seatReq.to_room_pos = t; seatReq.to_group_pos = sIdx; break outer; }
          }
        }
      }
      ({ room } = await rooms.switchSeat(ctx.account, seatReq));
      joiner = room.members.find((m) => Number(m.account_id) === Number(ctx.account.uid));
    }
  }

  // Seat companions (group mates / listed players) as playing members,
  // best-effort: one full/duplicate seat must not block the caller.
  const joiners = [joiner];
  for (const acc of await companionAccounts(reqObj, ctx, opts.group)) {
    if (room.members.some((m) => Number(m.account_id) === Number(acc.uid))) continue;
    try {
      await leavePreviousRoom(acc.uid, room.id, ctx);
      const res = await rooms.join(acc, { room_id: room.id, code: reqObj.code }, { role: ROLE_MEMBER });
      room = res.room;
      joiners.push(res.joiner);
    } catch (e) {
      ctx.logger.info(`[room] companion uid=${acc.uid} not seated in room=${room.id}: ${e.message}`);
    }
  }

  // A dummy owner has no session to press START: hand ownership to the
  // first real playing member. (A real spectator can still start a
  // dummy-owned room — see RoomStart.)
  if (dummy.enabled() && dummy.isDummyPlayerId(room.owner)
      && role === ROLE_MEMBER && !dummy.isDummyPlayerId(ctx.account.uid)) {
    room.owner = Number(ctx.account.uid);
    const bus = getBus();
    if (bus) await bus.hset('rooms', String(room.id), JSON.stringify(room));
    ctx.logger.info(`[dummy] room=${room.id} ownership -> uid=${ctx.account.uid}`);
  }

  rooms.broadcast(room, null, ECustomRoom.JOIN_NTF, 'tcp.RoomJoinNtf', {
    join_player_list: joiners.map((j) => rooms.playerInfo(j, room.map_id)),
    room_info: rooms.toRoomInfo(room)
  });

  // Spectating a match already running: hand off immediately. The
  // recorded address is the STARTER's host; hand the spectator the
  // address on their own socket host instead (embedded static path),
  // so a guest spectator is not sent to 127.0.0.1/relay. A fleet
  // address (host part is not a LAN/loopback stamp we recognise as
  // ours) is kept as recorded.
  if (role === ROLE_SPECTATOR && Number(room.state) === rooms.ROOM_STATE.INGAME
      && room.last_match_id && room.last_server_addr) {
    const ownAddr = ctx.localAddress
      && /^(127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(String(room.last_server_addr))
      ? matchmaker.staticAddr(ctx.localAddress)
      : room.last_server_addr;
    // Reload from the repo first (gateway cache can lag an HTTP
    // character/skill/pet switch), same rule as RoomStart/formMatch.
    const freshAccount = await getRepo().getById(ctx.account.uid)
      .catch(() => null) || ctx.account;
    pushSuss(freshAccount, room, room.last_match_id, ownAddr, joiner);
    ctx.logger.info(`[room] spectate ingame room=${room.id} uid=${ctx.account.uid} ` +
      `-> match=${room.last_match_id} ${ownAddr}`);
  }
  return { room, joiner, joiners };
}

/** Push MATCHMAKINGSUSS_NTF (ROOM/16) to one real account. */
function pushSuss(account, room, matchId, serverAddr, member) {
  const isSpec = member && rooms.isSpectator(member);
  // Spectators carry role=2 in the token claims; a match server that
  // honours it seats them as observer, one that ignores it spawns them
  // as a player — either way the handoff lands them in the match.
  const tokenAccount = isSpec ? { ...account, role: ROLE_SPECTATOR } : account;
  // Normalise Training rooms (stale map 1) and carry the room's
  // group_mode into the token so token and suss agree (duo rooms
  // used to mint token group_mode 3 against suss 1).
  const mode = matchmaker.normalizeMode({
    map_id: room.map_id, game_mode: room.game_mode,
    match_mode: ROOM_MATCH_MODE, difficulty: 0,
    group_mode: Number(room.group_mode || 0)
  });
  const team = isSpec ? 0 : (member && member.group_id) || 0;
  const groupMode = Number(room.game_mode) !== 1 && !Number(room.group_mode)
    ? 3 : Number(room.group_mode || 0);
  const prepareToken = matchmaker.buildPrepareToken(
    tokenAccount, matchId, team, mode);
  rooms.pushToAccount(account.uid || account.account_id, ECustomRoom.MATCHMAKINGSUSS_NTF,
    'MatchmakingSussNtf', {
      match_id: matchId,
      server_addr: serverAddr,
      secret: MATCH_SECRET,
      prepare_token: prepareToken,
      sleep_ms: 1,
      map_id: mode.map_id,
      game_mode: mode.game_mode,
      // Same normalisation as the prepare token: non-BR modes agree on 3.
      group_mode: groupMode,
      match_mode: ROOM_MATCH_MODE,
      level_visual_style: room.level_visual_style || 0,
      difficulty: 0,
      use_cache: false,
      first_login: false
    });
  // Explicit handoff line (never token/secret), joinable against the
  // match server's waiting-island join/countdown/alive logs.
  const uid = account.uid || account.account_id;
  if (Number(mode.game_mode) === 1) {
    logger.info(`[room] waiting-island room-handoff phase=waiting-join room=${room.id} `
      + `match=${matchId} uid=${uid} role=${isSpec ? 'spectator' : 'member'} `
      + `map=${mode.map_id} game=${mode.game_mode} match_mode=${ROOM_MATCH_MODE} `
      + `group=${groupMode} team=${team} addr=${serverAddr} `
      + `countdownSec=30 alive=pending-join`);
  } else {
    logger.info(`[room] handoff phase=waiting-join room=${room.id} `
      + `match=${matchId} uid=${uid} role=${isSpec ? 'spectator' : 'member'} `
      + `map=${mode.map_id} game=${mode.game_mode} match_mode=${ROOM_MATCH_MODE} `
      + `group=${groupMode} team=${team} addr=${serverAddr}`);
  }
}

module.exports = {
  ROLE_MEMBER, ROLE_SPECTATOR, ROOM_MATCH_MODE,
  enterRoom, leavePreviousRoom, materializeDummyRoom, pushSuss
};

'use strict';

/**
 * Lobby Squad / Duo / Trio Group store (EProtocol.GROUP = 5).
 *
 * Mirrors src/tcp/rooms.js using Redis hashes + per-group locks so every
 * gateway node shares one authoritative view of active lobby parties:
 *   groups        hash: groupId -> JSON group record
 *   group:members hash: accountId -> groupId
 *   group:seq     counter for group_id
 */

const config = require('../../config/default');
const logger = require('../logger');
const { getBus } = require('../bus/instance');
const { lookup } = require('../protocol/protos');
const { EProtocol, EGroup, EGroupErr, EGroupLeaveReason, EGroupMode } = require('./protocol');
const { DEFAULT_REGION, nowSecs } = require('../handlers/_shared');
const { groupPetInfo, loadoutSnapshot } = require('../handlers/_skillLoadout');
// Standalone roster/id-space module (no requires of its own, so no cycle):
// needed so ending a matchmaking cycle can tell dummy members (no client
// to press READY, must stay ready) from real members (ready re-arms).
const dummy = require('../handlers/_dummy');

const GROUPS_KEY = 'groups';
const MEMBERS_KEY = 'group:members';
const SEQ_KEY = 'group:seq';

const STATE_IDLE = 0;
const STATE_MATCHMAKING = 1;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class GroupError extends Error {
  constructor(code) { super(`group error ${code}`); this.code = code; }
}

function capacityForMode(mode) {
  switch (Number(mode || 0)) {
    case EGroupMode.SOLO: return 1;
    case EGroupMode.DUAL: return 2;
    case EGroupMode.TRIPLE: return 3;
    case EGroupMode.QUAD: return 4;
    case EGroupMode.PENTA: return 5;
    case EGroupMode.HEXA: return 6;
    case EGroupMode.OCTA: return 8;
    case EGroupMode.DOZEN: return 12;
    default: return 4;
  }
}

async function loadGroup(bus, groupId) {
  if (!groupId) return null;
  const raw = await bus.hget(GROUPS_KEY, String(groupId));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_) { return null; }
}

function saveGroup(bus, group) {
  return bus.hset(GROUPS_KEY, String(group.id), JSON.stringify(group));
}

function deleteGroup(bus, groupId) {
  return bus.hdel(GROUPS_KEY, String(groupId));
}

async function withGroupLock(bus, groupId, fn) {
  const key = `group:lock:${groupId}`;
  const token = `${config.nodeId}#${process.pid}#${Math.random().toString(16).slice(2)}`;
  for (let i = 0; i < 50; i += 1) {
    if (await bus.acquireLock(key, token, 3000)) {
      try { return await fn(); } finally { bus.releaseLock(key, token).catch(() => {}); }
    }
    await sleep(20);
  }
  throw new Error(`group ${groupId} lock timeout`);
}

function makeCode(id) {
  return String(100000 + ((Number(id) * 7919) % 900000));
}

function memberFromAccount(account, availableMaps, ready, usingVersion = 0) {
  const loadout = loadoutSnapshot(account || {});
  return {
    account_id: Number(account.uid || account.account_id || 0),
    nickname: account.nickname || 'Player',
    region: account.region || DEFAULT_REGION,
    join_time: nowSecs(),
    level: account.level || 1,
    exp: account.exp || 0,
    avatar_id: loadout.avatar_id || 102000004,
    skin_color: loadout.skin_color || 0,
    clothes: loadout.clothes,
    slots: loadout.slots,
    profile: loadout.profile,
    skills: loadout.skills,
    selected_pet_id: loadout.selected_pet_id,
    pet: loadout.pet,
    pet_state: loadout.pet_state,
    pet_info: groupPetInfo(account),
    ready: !!ready,
    rank: account.rank || 1,
    ranking_points: account.ranking_points || 0,
    banner_id: loadout.banner_id || 0,
    head_pic: loadout.head_pic || 0,
    role: ((account.role || 0) & ~64) | (account.v_badge ? 64 : 0),
    shows: loadout.shows,
    available_maps: Array.isArray(availableMaps) ? availableMaps.map(Number) : [],
    cs_rank: account.cs_rank || 1,
    cs_ranking_points: account.cs_ranking_points || 0,
    using_version: Number(usingVersion || 0)
  };
}

function toMemberInfo(m, mapIds) {
  const avail = (Array.isArray(m.available_maps) && m.available_maps.length)
    ? m.available_maps
    : (Array.isArray(mapIds) ? mapIds : []);
  return {
    account_id: Number(m.account_id),
    nickname: m.nickname || 'Player',
    region: m.region || DEFAULT_REGION,
    join_time: m.join_time || nowSecs(),
    level: m.level || 1,
    avatar_id: m.avatar_id || 0,
    skin_color: m.skin_color || 0,
    clothes: Array.isArray(m.clothes) ? m.clothes : [],
    ready: !!m.ready,
    rank: m.rank || 1,
    ranking_points: m.ranking_points || 0,
    banner_id: m.banner_id || 0,
    head_pic: m.head_pic || 0,
    role: m.role || 0,
    shows: Array.isArray(m.shows) ? m.shows : [],
    pet_info: m.pet_info || (m.pet ? {
      id: Number(m.pet.id || 0), name: m.pet.name || '',
      level: Number(m.pet.level || 0), skin_id: Number(m.pet.skin_id || 0)
    } : undefined),
    available_maps: avail,
    cs_rank: m.cs_rank || 1,
    cs_ranking_points: m.cs_ranking_points || 0,
    using_version: m.using_version || 0,
    is_emulator: false
  };
}

function toGroupInfo(group) {
  const mapIds = Array.isArray(group.map_ids) && group.map_ids.length ? group.map_ids : [1];
  return {
    group_id: Number(group.id),
    region: group.region || DEFAULT_REGION,
    auto_group: group.auto_group !== false,
    group_mode: Number(group.group_mode != null ? group.group_mode : EGroupMode.QUAD),
    members: (group.members || []).map((m) => toMemberInfo(m, mapIds)),
    map_ids: mapIds,
    game_mode: Number(group.game_mode || 1),
    difficulty: Number(group.difficulty || 0),
    match_mode: Number(group.match_mode || 1),
    group_code: group.group_code || makeCode(group.id),
    is_public: !!group.is_public,
    secret_code: group.secret_code || '',
    required_rank: Number(group.required_rank || 0),
    group_tag: group.group_tag || ''
  };
}

function pushToAccount(accountId, cmd, typeName, obj, protocol = EProtocol.GROUP) {
  const bus = getBus();
  if (!bus) return;
  const T = typeName ? lookup(typeName) : null;
  const content = T ? Buffer.from(T.encode(T.fromObject(obj)).finish()) : Buffer.alloc(0);
  bus.publishPS('gw.push', 'GatewayPush', {
    target_account_id: Number(accountId),
    protocol,
    cmd,
    content
  }).catch((e) => logger.warn(`[group] push uid=${accountId} cmd=${cmd}: ${e.message}`));
}

function broadcast(group, exceptId, cmd, typeName, obj, protocol = EProtocol.GROUP) {
  for (const m of (group.members || [])) {
    if (m.remote) continue; // anggota cloud jauh: bukan klien server ini
    if (exceptId != null && Number(m.account_id) === Number(exceptId)) continue;
    pushToAccount(m.account_id, cmd, typeName, obj, protocol);
  }
}

async function leaveInternal(bus, accountId, reason = EGroupLeaveReason.NORMAL) {
  accountId = Number(accountId);
  const groupId = Number(await bus.hget(MEMBERS_KEY, String(accountId)) || 0);
  if (!groupId) return null;

  return withGroupLock(bus, groupId, async () => {
    const group = await loadGroup(bus, groupId);
    await bus.hdel(MEMBERS_KEY, String(accountId));
    if (!group) return null;
    const idx = group.members.findIndex((m) => Number(m.account_id) === accountId);
    const leaver = idx >= 0 ? group.members[idx] : null;
    if (idx >= 0) group.members.splice(idx, 1);

    const localLeft = group.members.filter((m) => !m.remote);
    if (localLeft.length === 0) {
      // Tersisa hanya anggota remote cloud (atau kosong): grup lokal
      // bubar, roster jauh hidup di cloud/server mereka sendiri.
      await deleteGroup(bus, group.id);
      logger.info(`[group] DISMISS id=${group.id} (last local member ${accountId} left)`);
      return { group, leaver, dismissed: true, reason };
    }
    if (group.members[0] && !group.members[0].remote) {
      group.members[0].ready = true; // promote/keep captain ready
    } else {
      localLeft[0].ready = true;
    }
    await saveGroup(bus, group);
    logger.info(`[group] LEAVE id=${group.id} uid=${accountId} left=${group.members.length}`);
    return { group, leaver, dismissed: false, reason };
  });
}

async function create(account, req) {
  const bus = getBus();
  if (!bus) throw new GroupError(EGroupErr.CREATEGROUPFAIL);
  const accountId = Number(account.uid || account.account_id || 0);

  // Gracefully leave any stale/previous group before creating a new one so lobby toggles stay responsive.
  const prev = await leaveInternal(bus, accountId, EGroupLeaveReason.NORMAL);
  if (prev && !prev.dismissed) {
    broadcast(prev.group, accountId, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', {
      leaver_id: accountId,
      reason: prev.reason,
      group_info: toGroupInfo(prev.group)
    });
  }

  // The Free Fire client derives UIModelGroup.IsGroupLeader strictly from
  // GroupInfo.group_id == UIModelUser.AccountID (verified at 0x029274d4).
  const id = accountId;
  const mapIds = Array.isArray(req.map_ids) && req.map_ids.length ? req.map_ids.map(Number) : [1];
  const group = {
    id,
    region: account.region || DEFAULT_REGION,
    auto_group: true,
    group_mode: Number(req.group_mode != null ? req.group_mode : EGroupMode.QUAD),
    map_ids: mapIds,
    game_mode: Number(req.game_mode || 1),
    difficulty: Number(req.difficulty || 0),
    match_mode: Number(req.match_mode || 1),
    group_code: makeCode(id),
    is_public: false,
    secret_code: '',
    required_rank: Number(req.required_rank || 0),
    group_tag: req.group_tag || '',
    state: STATE_IDLE,
    members: [memberFromAccount(account, req.available_maps && req.available_maps.length ? req.available_maps : mapIds, true)],
    createdAt: Date.now()
  };

  await saveGroup(bus, group);
  await bus.hset(MEMBERS_KEY, String(accountId), String(id));
  logger.info(`[group] CREATE id=${id} captain=${accountId} mode=${group.game_mode} group_mode=${group.group_mode} maps=[${mapIds.join(',')}]`);
  return group;
}

async function getByAccount(accountId) {
  const bus = getBus();
  if (!bus || !accountId) return null;
  const groupId = Number(await bus.hget(MEMBERS_KEY, String(accountId)) || 0);
  if (!groupId) return null;
  return loadGroup(bus, groupId);
}

async function get(groupId) {
  const bus = getBus();
  if (!bus || !groupId) return null;
  return loadGroup(bus, Number(groupId));
}

async function invite(account, req) {
  const bus = getBus();
  if (!bus) throw new GroupError(EGroupErr.NOGROUP);
  const inviterId = Number(account.uid || account.account_id || 0);
  const inviteeId = Number(req.invitee_id || 0);
  if (!inviteeId || inviteeId === inviterId) throw new GroupError(EGroupErr.CANNOTINVITESELF);
  if (!(await bus.getNode(inviteeId))) throw new GroupError(EGroupErr.INVITEEALREADYOFFLINE);
  if (await bus.hget(MEMBERS_KEY, String(inviteeId))) throw new GroupError(EGroupErr.INVITEEALREADYINGROUP);

  const groupId = Number(await bus.hget(MEMBERS_KEY, String(inviterId)) || 0);
  if (!groupId) throw new GroupError(EGroupErr.NOTINGROUP);
  const group = await loadGroup(bus, groupId);
  if (!group) throw new GroupError(EGroupErr.NOGROUP);
  const cap = capacityForMode(group.group_mode);
  if (group.members.length >= cap) throw new GroupError(EGroupErr.REACHMAXMEMBER);

  const inviterMember = group.members.find((m) => Number(m.account_id) === inviterId) || memberFromAccount(account, group.map_ids, true);
  pushToAccount(inviteeId, EGroup.INVITE_NTF, 'tcp.GroupInviteNtf', {
    group_id: Number(group.id),
    inviter_info: toMemberInfo(inviterMember, group.map_ids),
    map_ids: group.map_ids,
    game_mode: group.game_mode,
    group_mode: group.group_mode,
    match_mode: group.match_mode,
    secret_code: group.secret_code || ''
  });
  logger.info(`[group] INVITE id=${group.id} from=${inviterId} to=${inviteeId}`);
  return group;
}

async function findGroupByTarget(bus, groupId, groupCode, participantId) {
  if (groupId) return loadGroup(bus, Number(groupId));
  if (participantId) {
    const gid = Number(await bus.hget(MEMBERS_KEY, String(participantId)) || 0);
    if (gid) return loadGroup(bus, gid);
  }
  if (groupCode) {
    const all = await bus.hgetall(GROUPS_KEY);
    for (const raw of Object.values(all || {})) {
      let g; try { g = JSON.parse(raw); } catch (_) { continue; }
      if (g && g.group_code === String(groupCode)) return g;
    }
  }
  return null;
}

async function accept(account, req) {
  const bus = getBus();
  if (!bus) throw new GroupError(EGroupErr.NOGROUP);
  const accountId = Number(account.uid || account.account_id || 0);

  const target = await findGroupByTarget(bus, req.group_id, req.group_code, req.inviter_account_id);
  if (!target) throw new GroupError(EGroupErr.JOINNONEXISTENTGROUP);

  const prevId = Number(await bus.hget(MEMBERS_KEY, String(accountId)) || 0);
  if (prevId && prevId !== Number(target.id)) {
    const prev = await leaveInternal(bus, accountId, EGroupLeaveReason.NORMAL);
    if (prev && !prev.dismissed) {
      broadcast(prev.group, accountId, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', {
        leaver_id: accountId,
        reason: prev.reason,
        group_info: toGroupInfo(prev.group)
      });
    }
  }

  return withGroupLock(bus, target.id, async () => {
    const group = await loadGroup(bus, target.id);
    if (!group) throw new GroupError(EGroupErr.JOINNONEXISTENTGROUP);
    const existing = group.members.find((m) => Number(m.account_id) === accountId);
    if (existing) return { group, joiner: existing, already: true };
    if (group.members.length >= capacityForMode(group.group_mode)) throw new GroupError(EGroupErr.REACHMAXMEMBER);

    const joiner = memberFromAccount(account, req.available_maps && req.available_maps.length ? req.available_maps : group.map_ids, false);
    group.members.push(joiner);
    await saveGroup(bus, group);
    await bus.hset(MEMBERS_KEY, String(accountId), String(group.id));
    logger.info(`[group] ACCEPT id=${group.id} uid=${accountId} members=${group.members.length}`);
    return { group, joiner, already: false };
  });
}

async function joinRequestOrAccept(account, req) {
  const bus = getBus();
  if (!bus) throw new GroupError(EGroupErr.NOGROUP);
  const accountId = Number(account.uid || account.account_id || 0);
  const participantId = Number(req.participant_id || 0);
  if (participantId === accountId) throw new GroupError(EGroupErr.CANNOTJOINSELF);
  const target = await findGroupByTarget(bus, req.partic_group_id, '', participantId);
  if (!target) throw new GroupError(EGroupErr.JOINNONEXISTENTGROUP);
  if (target.is_public) {
    return { mode: 'joined', ...(await accept(account, { group_id: target.id, available_maps: req.available_maps })) };
  }
  const captain = target.members[0];
  if (captain) {
    pushToAccount(captain.account_id, EGroup.JOINREQUEST_NTF, 'tcp.GroupJoinRequestNtf', {
      joiner_id: accountId,
      available_maps: Array.isArray(req.available_maps) ? req.available_maps : target.map_ids,
      nickname: account.nickname || req.nickname || 'Player',
      rank: account.rank || req.rank || 1,
      ranking_points: account.ranking_points || req.ranking_points || 0,
      target_type: req.target_type || 0,
      cs_rank: account.cs_rank || req.cs_rank || 1,
      cs_ranking_points: account.cs_ranking_points || req.cs_ranking_points || 0
    });
  }
  return { mode: 'requested', group: target };
}

async function leave(accountId, reason = EGroupLeaveReason.NORMAL) {
  const bus = getBus();
  if (!bus) return null;
  return leaveInternal(bus, accountId, reason);
}

async function kick(captainId, targetId) {
  const bus = getBus();
  if (!bus) throw new GroupError(EGroupErr.NOGROUP);
  captainId = Number(captainId);
  targetId = Number(targetId);
  if (!targetId || targetId === captainId) throw new GroupError(EGroupErr.CANNOTKICKSELF);
  const groupId = Number(await bus.hget(MEMBERS_KEY, String(captainId)) || 0);
  if (!groupId) throw new GroupError(EGroupErr.NOTINGROUP);

  return withGroupLock(bus, groupId, async () => {
    const group = await loadGroup(bus, groupId);
    if (!group || !group.members.length) throw new GroupError(EGroupErr.NOGROUP);
    if (Number(group.members[0].account_id) !== captainId) throw new GroupError(EGroupErr.NOTGROUPCAPTAIN);
    const idx = group.members.findIndex((m) => Number(m.account_id) === targetId);
    if (idx < 0) throw new GroupError(EGroupErr.NOTINGROUP);
    group.members.splice(idx, 1);
    await bus.hdel(MEMBERS_KEY, String(targetId));
    await saveGroup(bus, group);
    logger.info(`[group] KICKOUT id=${group.id} captain=${captainId} target=${targetId}`);
    return group;
  });
}

async function setReady(accountId, ready) {
  const bus = getBus();
  if (!bus) throw new GroupError(EGroupErr.NOGROUP);
  accountId = Number(accountId);
  const groupId = Number(await bus.hget(MEMBERS_KEY, String(accountId)) || 0);
  if (!groupId) throw new GroupError(EGroupErr.NOTINGROUP);
  return withGroupLock(bus, groupId, async () => {
    const group = await loadGroup(bus, groupId);
    if (!group) throw new GroupError(EGroupErr.NOGROUP);
    const m = group.members.find((x) => Number(x.account_id) === accountId);
    if (!m) throw new GroupError(EGroupErr.NOTINGROUP);
    m.ready = !!ready;
    await saveGroup(bus, group);
    logger.info(`[group] READY id=${group.id} uid=${accountId} ready=${m.ready}`);
    return group;
  });
}

// Overlay: presence-aware change. The TCP router decodes requests with
// protobuf defaults:true, so an absent group_mode arrives as 0 (SOLO) and
// absent auto_group as false. Applying those defaults meant every
// GroupChange that only switched mode card (BR classic/ranked) silently
// reset duo/squad back to solo and killed auto-group -- "BR classic
// tidak bisa duo/squad". Callers that decoded the raw bytes pass the
// list of fields actually present; internal callers pass plain objects
// whose keys are the intent.
async function change(captainId, req, present) {
  const has = (k) => (Array.isArray(present) ? present.includes(k) : req[k] != null);
  const bus = getBus();
  if (!bus) throw new GroupError(EGroupErr.NOGROUP);
  captainId = Number(captainId);
  const groupId = Number(req.group_id || (await bus.hget(MEMBERS_KEY, String(captainId))) || 0);
  if (!groupId) throw new GroupError(EGroupErr.NOTINGROUP);
  return withGroupLock(bus, groupId, async () => {
    const group = await loadGroup(bus, groupId);
    if (!group || !group.members.length) throw new GroupError(EGroupErr.NOGROUP);
    const isCaptain = Number(group.members[0].account_id) === captainId;
    // Dummy-captain groups: the dummy cannot press mode cards, so a real
    // member's mode selection must apply or auto-start queues the stale
    // BR record the group was born with (CS Ranked -> BR Bermuda).
    const dummyCaptainModeChange = !isCaptain && group.ff22_dummy
      && group.members.some((m) => Number(m.account_id) === captainId)
      && (req.game_mode || req.match_mode || (Array.isArray(req.map_ids) && req.map_ids.length));
    if (!isCaptain && !dummyCaptainModeChange) throw new GroupError(EGroupErr.NOTGROUPCAPTAIN);
    if (has('auto_group')) group.auto_group = !!req.auto_group;
    if (has('group_mode')) {
      if (group.members.length > capacityForMode(req.group_mode)) throw new GroupError(EGroupErr.INVALIDGROUPMODE);
      group.group_mode = Number(req.group_mode);
    }
    if (req.game_mode) group.game_mode = Number(req.game_mode);
    if (Array.isArray(req.map_ids) && req.map_ids.length) group.map_ids = req.map_ids.map(Number);
    if (has('difficulty')) group.difficulty = Number(req.difficulty);
    if (req.match_mode) group.match_mode = Number(req.match_mode);
    // Canonical CS Ranked triple in the stored record itself.
    if (Number(group.match_mode) === 6) {
      group.game_mode = 15;
      group.map_ids = [1];
    }
    if (has('required_rank')) group.required_rank = Number(req.required_rank);
    if (has('group_tag')) group.group_tag = req.group_tag;
    await saveGroup(bus, group);
    logger.info(`[group] CHANGE id=${group.id} mode=${group.game_mode} group_mode=${group.group_mode} match_mode=${group.match_mode} maps=[${group.map_ids.join(',')}]`);
    return group;
  });
}

async function setPubPvt(captainId, isPublic) {
  const bus = getBus();
  if (!bus) throw new GroupError(EGroupErr.NOGROUP);
  captainId = Number(captainId);
  const groupId = Number(await bus.hget(MEMBERS_KEY, String(captainId)) || 0);
  if (!groupId) throw new GroupError(EGroupErr.NOTINGROUP);
  return withGroupLock(bus, groupId, async () => {
    const group = await loadGroup(bus, groupId);
    if (!group || !group.members.length) throw new GroupError(EGroupErr.NOGROUP);
    if (Number(group.members[0].account_id) !== captainId) throw new GroupError(EGroupErr.NOTGROUPCAPTAIN);
    group.is_public = !!isPublic;
    await saveGroup(bus, group);
    return group;
  });
}

async function changeAvailableMaps(accountId, groupId, availableMaps) {
  const bus = getBus();
  if (!bus) throw new GroupError(EGroupErr.NOGROUP);
  accountId = Number(accountId);
  const gid = Number(groupId || (await bus.hget(MEMBERS_KEY, String(accountId))) || 0);
  if (!gid) throw new GroupError(EGroupErr.NOTINGROUP);
  return withGroupLock(bus, gid, async () => {
    const group = await loadGroup(bus, gid);
    if (!group) throw new GroupError(EGroupErr.NOGROUP);
    const m = group.members.find((x) => Number(x.account_id) === accountId);
    if (!m) throw new GroupError(EGroupErr.NOTINGROUP);
    m.available_maps = Array.isArray(availableMaps) ? availableMaps.map(Number) : [];
    await saveGroup(bus, group);
    return group;
  });
}

/**
 * Re-arm the lobby ready cycle in place: the captain is always ready
 * (create/leave-promotion convention) and dummy members stay ready (no
 * client will ever press READY for them), but every real non-captain
 * member goes back to not-ready so their Siap button works again.
 */
function resetReadyForNextMatch(group) {
  let captainDone = false;
  for (const m of (group.members || [])) {
    if (m.remote) continue; // ready remote milik cloud, jangan diubah lokal
    m.ready = !captainDone || dummy.isDummyPlayerId(m.account_id);
    captainDone = true;
  }
  return group;
}

/**
 * Set the matchmaking state. Going idle ENDS the matchmaking cycle, so
 * it also resets member ready flags (see resetReadyForNextMatch):
 * previously no cancel path reset them, GroupInfo kept showing every
 * member ready=true after ready -> cancel, and the client's Siap
 * button stayed in its ready/disabled state forever ("siap lalu batal
 * match, tidak bisa siap lagi"; a dummy captain also never re-auto-
 * started because that needs a fresh READY press). Every cycle end
 * funnels through here — GROUP STOP, GROUPCANCEL, CANCEL, un-ready,
 * match formed — so resetting here fixes all of them at once.
 * opts.resetReady=false is only for healing a stale MATCHMAKING state
 * mid-READY-press, where the press itself must stay ready.
 */
async function setMatchmakingState(groupId, active, opts = {}) {
  const bus = getBus();
  if (!bus || !groupId) return null;
  return withGroupLock(bus, groupId, async () => {
    const group = await loadGroup(bus, groupId);
    if (!group) return null;
    group.state = active ? STATE_MATCHMAKING : STATE_IDLE;
    if (!active && opts.resetReady !== false) resetReadyForNextMatch(group);
    await saveGroup(bus, group);
    return group;
  });
}

/**
 * Refresh one member's pet snapshot from the account document.
 *
 * Member records are snapshotted at create/join, so a pet equipped (or
 * renamed/reskinned) over HTTP afterwards never reached the lobby group:
 * GroupMemberInfo.pet_info kept the create-time value (usually none) and
 * the pet stayed invisible beside the character until the player left
 * and rejoined the group.  The pet HTTP handlers call this after saving
 * and broadcast CHANGE_NTF with the returned group.  Returns the updated
 * group, or null when the account is in no group.
 */
async function refreshMemberPet(account) {
  const bus = getBus();
  if (!bus || !account) return null;
  const accountId = Number(account.uid || account.account_id || 0);
  if (!accountId) return null;
  const gid = Number(await bus.hget(MEMBERS_KEY, String(accountId)) || 0);
  if (!gid) return null;
  return withGroupLock(bus, gid, async () => {
    const group = await loadGroup(bus, gid);
    if (!group) return null;
    const m = (group.members || [])
      .find((x) => Number(x.account_id) === accountId);
    if (!m) return null;
    const loadout = loadoutSnapshot(account);
    m.selected_pet_id = loadout.selected_pet_id;
    m.pet = loadout.pet;
    m.pet_state = loadout.pet_state;
    m.pet_info = groupPetInfo(account);
    await saveGroup(bus, group);
    return group;
  });
}

async function runOp(ctx, body, onErr = {}) {
  try {
    return await body();
  } catch (e) {
    if (e instanceof GroupError) {
      ctx.ret = e.code;
      return onErr;
    }
    ctx.logger.error(`[tcp] group op failed: ${e.stack || e}`);
    ctx.ret = EGroupErr.CREATEGROUPFAIL;
    return onErr;
  }
}

// --- cermin lobby cloud (jarak jauh) ---------------------------------------
// Grup lokal id = host_uid. Anggota cloud yang tidak terhubung ke
// server ini ditandai remote=true: tampil di roster, tapi tidak
// menerima push lokal dan tidak ikut antrean match (GroupOps START
// menyaringnya; match jarak jauh tetap butuh LAN/VPN). Pemetaan
// group:members hanya untuk anggota lokal.
function memberFromCloud(cm, isLocal, account, mapIds) {
  if (isLocal && account) {
    const m = memberFromAccount(account, mapIds, !!cm.ready);
    m.remote = false;
    return m;
  }
  const joined = Number(cm.joined_at || 0);
  return {
    account_id: Number(cm.uid),
    nickname: cm.nickname || 'Player',
    region: cm.region || DEFAULT_REGION,
    join_time: joined > 1000000000000 ? Math.floor(joined / 1000)
      : (joined > 0 ? joined : nowSecs()),
    level: Number(cm.level || 1),
    avatar_id: Number(cm.avatar_id || 102000004),
    skin_color: 0,
    clothes: [],
    ready: !!cm.ready,
    rank: Number(cm.rank || 1),
    ranking_points: Number(cm.ranking_points || 0),
    banner_id: Number(cm.banner_id || 0),
    head_pic: Number(cm.head_pic || 0),
    role: 0,
    shows: [],
    available_maps: Array.isArray(mapIds) ? mapIds.map(Number) : [],
    cs_rank: 1,
    cs_ranking_points: 0,
    using_version: 0,
    remote: !isLocal
  };
}

async function mirrorCloudRoster({ hostUid, lobby, localUid, account }) {
  const bus = getBus();
  if (!bus || !lobby) return null;
  hostUid = Number(hostUid || lobby.host_uid || 0);
  localUid = Number(localUid || 0);
  if (!hostUid || !localUid) return null;
  const cloudMembers = (Array.isArray(lobby.members) ? lobby.members : [])
    .filter((m) => m && Number(m.uid));
  const inRoster = cloudMembers.some((m) => Number(m.uid) === localUid);

  // Tamu yang sudah tidak ada di roster cloud (dikeluarkan/host
  // menutup): cermin lokal dibersihkan pemanggil.
  const existing0 = await loadGroup(bus, hostUid);
  if (!inRoster && localUid !== hostUid && existing0
      && existing0.cloud_lobby_id != null) {
    return { group: existing0, closedForMe: true, added: [], removed: [] };
  }
  if (!inRoster) return null;

  // Pindah dari grup lokal lain dulu (pola accept()).
  const prevId = Number(await bus.hget(MEMBERS_KEY, String(localUid)) || 0);
  if (prevId && prevId !== hostUid) {
    const prev = await leaveInternal(bus, localUid, EGroupLeaveReason.NORMAL);
    if (prev && !prev.dismissed) {
      broadcast(prev.group, localUid, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', {
        leaver_id: localUid,
        reason: EGroupLeaveReason.NORMAL,
        group_info: toGroupInfo(prev.group)
      });
    }
  }

  return withGroupLock(bus, hostUid, async () => {
    const mapIds = Array.isArray(lobby.map_ids) && lobby.map_ids.length
      ? lobby.map_ids.map(Number) : [1];
    let group = await loadGroup(bus, hostUid);
    const added = [];
    const removed = [];
    let readyChanged = false;
    let created = false;

    const isLocalMember = async (uid) => uid === localUid
      || !!(await bus.getNode(uid).catch(() => null));

    if (!group) {
      created = true;
      const members = [];
      for (const cm of cloudMembers) {
        const uid = Number(cm.uid);
        members.push(memberFromCloud(cm, await isLocalMember(uid),
          uid === localUid ? account : null, mapIds));
        if (uid !== localUid) added.push(uid);
      }
      group = {
        id: hostUid,
        region: (account && account.region) || DEFAULT_REGION,
        auto_group: true,
        group_mode: Number(lobby.group_mode != null ? lobby.group_mode : EGroupMode.QUAD),
        map_ids: mapIds,
        game_mode: Number(lobby.game_mode || 1),
        difficulty: 0,
        match_mode: Number(lobby.match_mode || 1),
        group_code: makeCode(hostUid),
        is_public: false,
        secret_code: '',
        required_rank: 0,
        group_tag: '',
        state: STATE_IDLE,
        members,
        createdAt: Date.now(),
        cloud_lobby_id: lobby.id,
        cloud_host_uid: hostUid
      };
    } else {
      group.cloud_lobby_id = lobby.id;
      group.cloud_host_uid = hostUid;
      const rosterIds = new Set(cloudMembers.map((m) => Number(m.uid)));
      for (const cm of cloudMembers) {
        const uid = Number(cm.uid);
        const local = await isLocalMember(uid);
        const existing = group.members.find(
          (m) => Number(m.account_id) === uid);
        if (!existing) {
          group.members.push(memberFromCloud(cm, local,
            uid === localUid ? account : null, group.map_ids));
          if (uid !== localUid) added.push(uid);
          continue;
        }
        if (cm.nickname) existing.nickname = cm.nickname;
        if (cm.level) existing.level = Number(cm.level);
        if (cm.head_pic) existing.head_pic = Number(cm.head_pic);
        if (cm.banner_id) existing.banner_id = Number(cm.banner_id);
        if (cm.ranking_points) {
          existing.ranking_points = Number(cm.ranking_points);
        }
        if (!!existing.ready !== !!cm.ready) {
          existing.ready = !!cm.ready;
          if (uid !== localUid) readyChanged = true;
        }
        existing.remote = !local;
      }
      // Anggota remote yang hilang dari roster cloud dikeluarkan;
      // anggota lokal non-cloud (gabung LAN) dipertahankan.
      group.members = group.members.filter((m) => {
        if (m.remote && !rosterIds.has(Number(m.account_id))) {
          removed.push(Number(m.account_id));
          return false;
        }
        return true;
      });
    }

    await saveGroup(bus, group);
    await bus.hset(MEMBERS_KEY, String(localUid), String(hostUid));
    logger.info(`[group] CERMIN-CLOUD id=${hostUid} uid=${localUid} anggota=${group.members.length} remote=${group.members.filter((m) => m.remote).length}`);
    return { group, created, added, removed, readyChanged };
  });
}

async function clearCloudMirror({ hostUid, localUid }) {
  const bus = getBus();
  if (!bus) return null;
  hostUid = Number(hostUid || 0);
  localUid = Number(localUid || 0);
  if (!hostUid) return null;
  return withGroupLock(bus, hostUid, async () => {
    const group = await loadGroup(bus, hostUid);
    if (!group) return null;
    const removedRemote = (group.members || [])
      .filter((m) => m.remote).map((m) => Number(m.account_id));
    if (localUid !== hostUid) {
      // Cermin tamu: hapus grup lokal + pemetaan anggota lokalnya.
      for (const m of (group.members || [])) {
        if (m.remote) continue;
        const mapped = Number(
          await bus.hget(MEMBERS_KEY, String(m.account_id)) || 0);
        if (mapped === hostUid) {
          await bus.hdel(MEMBERS_KEY, String(m.account_id));
        }
      }
      await deleteGroup(bus, hostUid);
      logger.info(`[group] CERMIN-CLOUD BERSIH id=${hostUid} uid=${localUid}`);
      return { group, deleted: true, removedRemote };
    }
    group.members = (group.members || []).filter((m) => !m.remote);
    delete group.cloud_lobby_id;
    delete group.cloud_host_uid;
    await saveGroup(bus, group);
    logger.info(`[group] CERMIN-CLOUD BERSIH id=${hostUid} host tetap lokal`);
    return { group, deleted: false, removedRemote };
  });
}

async function handleDisconnect(accountId) {
  try {
    const res = await leave(accountId, EGroupLeaveReason.OFFLINE);
    if (!res) return;
    if (!res.dismissed) {
      broadcast(res.group, accountId, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', {
        leaver_id: Number(accountId),
        reason: EGroupLeaveReason.OFFLINE,
        group_info: toGroupInfo(res.group)
      });
    }
  } catch (e) {
    logger.warn(`[group] disconnect cleanup uid=${accountId}: ${e.message}`);
  }
}

/** Field names actually present on the wire (router decode uses
 *  defaults:true, which hides absence). Returns null when undecodable. */
function presentFields(typeName, buf) {
  try {
    const T = lookup(typeName);
    if (!T || !buf || !buf.length) return [];
    return Object.keys(T.decode(buf));
  } catch (_) { return null; }
}

module.exports = {
  STATE_IDLE,
  STATE_MATCHMAKING,
  GroupError,
  capacityForMode,
  toGroupInfo,
  toMemberInfo,
  pushToAccount,
  broadcast,
  create,
  get,
  getByAccount,
  invite,
  accept,
  joinRequestOrAccept,
  leave,
  kick,
  setReady,
  change,
  presentFields,
  setPubPvt,
  changeAvailableMaps,
  setMatchmakingState,
  refreshMemberPet,
  resetReadyForNextMatch,
  runOp,
  handleDisconnect,
  mirrorCloudRoster,
  clearCloudMirror
};

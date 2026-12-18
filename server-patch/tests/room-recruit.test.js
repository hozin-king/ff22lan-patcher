'use strict';

/**
 * Test for the custom-room + recruitment repair. Run AFTER applying the
 * overlay onto a copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/room-recruit.test.js
 *
 * Regressions covered (Kas device report):
 *   - Casual tab empty: dummy rooms shipped room_type=0 (no tab). Every
 *     tab (Casual/League/Pet Mania/Pet Rumble) now lists joinable rooms
 *     and RoomListReq room_type/room_tab_type/game_modes filters hold.
 *   - Bergabung/Spectate dead: ROOM/SPECTATE(4), GROUP/JOINROOM(19) and
 *     GROUP/SPECTATEROOM(20) had no handler. All entry routes now seat
 *     the caller and broadcast JOIN_NTF with the caller in
 *     join_player_list; spectators project into RoomInfo.spectators.
 *   - Cannot play/start: dummy-owned room start by a real member or
 *     spectator, handoff (MATCHMAKINGSUSS_NTF) to real members AND
 *     spectators, spectate-while-INGAME immediate handoff, player-made
 *     room defaults (room_type/spectators), create-while-in-room,
 *     switch-seat member<->spectator.
 *   - Rekrut tab empty / Rekrut button dead: dummy recruit posts carry
 *     group_id (seeded backlog + ambient), a real recruit post is
 *     relayed with group_id/extra_info/msg_type intact, and a dummy
 *     answers by joining the recruiter's group ready.
 *
 * Throwaway SQLite + embedded bus + mock ctx; pushes captured via
 * bus.publishPS (gw.push). No match server: handoff is asserted at the
 * suss push, which is where the lobby's responsibility ends.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
process.env.FF22_DUMMY_CHAT_DELAY_MS = '0';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-room-recruit-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const dummy = require('../src/handlers/_dummy');
const activity = require('../src/handlers/_dummy_activity');
const { getBus } = require('../src/bus/instance');
const { lookup } = require('../src/protocol/protos');

const logger = { info() {}, warn() {}, error() {} };
function makeAccount(uid, nickname = 'KasReal') {
  return {
    uid, account_id: uid, nickname, region: 'ID',
    level: 30, exp: 0, liked: 10, ranking_points: 1500, max_ranking_points: 1500,
    selected_items: { avatar_id: 101000001, banner_id: 901000036, head_pic: 902000011, clothes: [], slots: [], shows: [] },
    profile: { profiles: [{ avatar_id: 101000001, is_selected: true, clothes: [], equiped_skills: [] }] },
    clan: { id: 0, name: null, role: 'none', rank: 0, points: 0, members: [] },
    friends: [], virtual_friends: [], requests: [], mails: []
  };
}
function makeCtx(account, extra = {}) {
  const ctx = {
    account, logger, saves: 0, ret: 0,
    savePlayer() { ctx.saves += 1; return account; },
    ...extra
  };
  return ctx;
}
function roundTrip(typeName, obj) {
  const T = lookup(typeName);
  assert.ok(T, `proto type ${typeName} must resolve`);
  const bytes = T.encode(T.fromObject(obj)).finish();
  assert.ok(bytes.length > 0, `${typeName} must encode non-empty`);
  return T.toObject(T.decode(bytes), { longs: Number, enums: Number, defaults: true });
}
const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  const bus = getBus();
  assert.ok(bus, 'embedded bus present');
  const pushes = [];
  const origPublish = bus.publishPS.bind(bus);
  bus.publishPS = async (type, payloadType, obj) => {
    if (type === 'gw.push') pushes.push(obj);
    return origPublish(type, payloadType, obj);
  };
  const pushCount = (uid, protocol, cmd) => pushes.filter((p) =>
    Number(p.target_account_id) === Number(uid) && p.protocol === protocol && p.cmd === cmd).length;
  const lastPushObj = (uid, protocol, cmd, typeName) => {
    const hits = pushes.filter((p) => Number(p.target_account_id) === Number(uid)
      && p.protocol === protocol && p.cmd === cmd);
    assert.ok(hits.length, `push ${protocol}/${cmd} -> ${uid} exists`);
    const T = lookup(typeName);
    return T.toObject(T.decode(hits[hits.length - 1].content),
      { longs: Number, enums: Number, defaults: true });
  };

  const rooms = require('../src/tcp/rooms');
  const groups = require('../src/tcp/groups');
  const roomList = require('../src/tcp/handlers/RoomList').handler;
  const roomJoin = require('../src/tcp/handlers/RoomJoin').handler;
  const spectateMod = require('../src/tcp/handlers/RoomSpectate');
  const byRoute = Object.fromEntries(spectateMod.map((h) => [`${h.protocol}:${h.subcmd}`, h.handler]));
  const roomCreate = require('../src/tcp/handlers/RoomCreate').handler;
  const roomStart = require('../src/tcp/handlers/RoomStart').handler;
  const getRoomList = require('../src/handlers/GetRoomList').handler;
  const BASE = activity.DUMMY_ROOM_ID_BASE;

  // --- 1. Every tab lists rooms; filters hold -----------------------------
  const accA = makeAccount(10000201);
  const all = (await roomList({}, makeCtx(accA))).room_list;
  assert.ok(all.length >= 16, `room list populated (${all.length})`);
  assert.ok(all.every((r) => Number(r.room_type) !== 0), 'no room_type=0 (tab-less) rooms');
  assert.ok(all.every((r) => r.cur_member_num < r.max_member_num), 'every listed room has a free seat');
  assert.ok(all.every((r) => r.cur_spectator_num < r.max_spectator_num), 'every listed room can be spectated');
  const tab = async (req) => (await roomList(req, makeCtx(accA))).room_list;
  const casual = await tab({ room_tab_type: 1 });
  assert.ok(casual.length >= 5 && casual.every((r) => r.room_type === 1), 'Casual tab filled, type=1 only');
  assert.ok(casual.some((r) => r.game_mode === 15), 'Casual has CS');
  assert.ok(casual.some((r) => r.game_mode === 24), 'Casual has TDM');
  assert.ok(casual.some((r) => r.game_mode === 23 && r.map_id === 7), 'Casual has Training');
  const league = await tab({ room_tab_type: 2 });
  assert.ok(league.length >= 3 && league.every((r) => r.room_type === 2), 'League tab filled');
  const petMania = await tab({ room_tab_type: 3 });
  assert.ok(petMania.length >= 2 && petMania.every((r) => r.room_type === 7 && r.game_mode === 37 && r.map_id === 8),
    'Pet Mania tab filled (type7/mode37/map8)');
  const petRumble = await tab({ room_tab_type: 5 });
  assert.ok(petRumble.length >= 2 && petRumble.every((r) => r.room_type === 9 && r.game_mode === 44 && r.map_id === 12),
    'Pet Rumble tab filled (type9/mode44/map12)');
  const byType = await tab({ room_type: 1, game_modes: [15, 43] });
  assert.ok(byType.length && byType.every((r) => r.room_type === 1 && [15, 43].includes(r.game_mode)),
    'room_type+game_modes filter');
  const httpCasual = (await getRoomList({ room_tab_type: 1 }, makeCtx(accA))).room_list;
  assert.strictEqual(httpCasual.length, casual.length, 'HTTP GetRoomList mirrors TCP tab filter');
  roundTrip('tcp.RoomListRes', { room_list: all });

  // --- 2. Join dummy Casual room: JOIN_NTF gate + ownership + start -------
  const csRoomId = casual.find((r) => r.game_mode === 15).id;
  let ctx = makeCtx(accA);
  await roomJoin({ room_id: csRoomId }, ctx);
  assert.strictEqual(ctx.ret, 0, 'join dummy CS room ok');
  let room = await rooms.get(csRoomId);
  assert.strictEqual(room.owner, accA.uid, 'ownership transferred to first real member');
  assert.ok(room.members.some((m) => m.account_id === accA.uid && m.role === 1), 'caller seated as member');
  const joinNtf = lastPushObj(accA.uid, 14, 5, 'tcp.RoomJoinNtf');
  assert.ok(joinNtf.join_player_list.some((p) => p.account_id === accA.uid),
    'JOIN_NTF join_player_list contains joiner (enter-room gate)');
  assert.strictEqual(joinNtf.room_info.room_type, 1, 'RoomInfo room_type casual');
  assert.ok(joinNtf.room_info.spectators.length >= 1, 'dummy spectator projected in RoomInfo');
  roundTrip('tcp.RoomInfo', rooms.toRoomInfo(room));

  // Idempotent re-join (double tap) still broadcasts, no error.
  const before = pushCount(accA.uid, 14, 5);
  ctx = makeCtx(accA);
  await roomJoin({ room_id: csRoomId }, ctx);
  assert.strictEqual(ctx.ret, 0, 're-join idempotent');
  assert.ok(pushCount(accA.uid, 14, 5) > before, 're-join re-broadcasts JOIN_NTF');

  // Start: suss handoff to the real member (dummies skipped).
  ctx = makeCtx(accA);
  await roomStart({ room_id: csRoomId }, ctx);
  assert.strictEqual(ctx.ret, 0, 'start dummy room ok');
  assert.ok(pushCount(accA.uid, 14, 16) >= 1, 'MATCHMAKINGSUSS_NTF pushed to starter');
  const suss = lastPushObj(accA.uid, 14, 16, 'MatchmakingSussNtf');
  assert.strictEqual(suss.game_mode, 15);
  assert.strictEqual(suss.match_mode, 3, 'custom-room match_mode');
  assert.ok(suss.server_addr && suss.prepare_token, 'suss carries addr+token');
  room = await rooms.get(csRoomId);
  assert.strictEqual(room.state, 2, 'room INGAME after start');
  assert.ok(room.last_match_id && room.last_server_addr, 'running match remembered for spectators');

  // --- 3. Spectate INGAME room: immediate handoff -------------------------
  const accB = makeAccount(10000202, 'Penonton');
  ctx = makeCtx(accB);
  await byRoute['14:4']({ room_id: csRoomId }, ctx); // ROOM/SPECTATE
  assert.strictEqual(ctx.ret, 0, 'spectate ingame ok');
  room = await rooms.get(csRoomId);
  const specB = room.members.find((m) => m.account_id === accB.uid);
  assert.ok(specB && specB.role === 2, 'spectator seated role=2');
  assert.ok(pushCount(accB.uid, 14, 16) >= 1, 'spectator handed off to running match');
  const infoB = rooms.toRoomInfo(room);
  assert.ok(infoB.spectators.some((p) => p.account_id === accB.uid), 'spectator in RoomInfo.spectators');
  assert.ok(!infoB.groups.some((g) => g.members.some((p) => p.account_id === accB.uid)),
    'spectator not in a team seat');

  // --- 4. GROUP/JOINROOM + SPECTATEROOM (Bergabung/Spectate in a group) ---
  const accC = makeAccount(10000203, 'KaptenGrup');
  const accD = makeAccount(10000204, 'AnggotaGrup');
  const grp = await groups.create(accC, { group_mode: 3 });
  await groups.accept(accD, { group_id: grp.id, available_maps: [1] });
  const petRoomId = petMania[0].id;
  ctx = makeCtx(accC);
  await byRoute['5:19']({ room_id: petRoomId, group_id: grp.id }, ctx); // GROUP/JOINROOM
  assert.strictEqual(ctx.ret, 0, 'group joinroom pet mania ok');
  room = await rooms.get(petRoomId);
  assert.ok(room.members.some((m) => m.account_id === accC.uid && m.role === 1), 'captain seated');
  assert.ok(room.members.some((m) => m.account_id === accD.uid && m.role === 1), 'group mate seated too');
  assert.strictEqual(room.owner, accC.uid, 'pet room ownership to real captain');
  assert.strictEqual(room.room_type, 7, 'pet mania room_type kept');
  // Start pet room: handoff carries mode 37.
  ctx = makeCtx(accC);
  await roomStart({ room_id: petRoomId }, ctx);
  assert.strictEqual(ctx.ret, 0, 'start pet mania ok');
  assert.strictEqual(lastPushObj(accC.uid, 14, 16, 'MatchmakingSussNtf').game_mode, 37);

  const accE = makeAccount(10000205, 'NontonPet');
  ctx = makeCtx(accE);
  await byRoute['5:20']({ room_id: petRumble[0].id }, ctx); // GROUP/SPECTATEROOM
  assert.strictEqual(ctx.ret, 0, 'group spectateroom pet rumble ok');
  room = await rooms.get(petRumble[0].id);
  assert.ok(room.members.some((m) => m.account_id === accE.uid && m.role === 2), 'pet rumble spectator seated');
  // Spectator of a dummy-owned room can start it (takes ownership).
  ctx = makeCtx(accE);
  await roomStart({ room_id: petRumble[0].id }, ctx);
  assert.strictEqual(ctx.ret, 0, 'spectator starts dummy-owned room');
  assert.strictEqual(lastPushObj(accE.uid, 14, 16, 'MatchmakingSussNtf').game_mode, 44);
  room = await rooms.get(petRumble[0].id);
  assert.strictEqual(room.owner, accE.uid, 'ownership moved to starting spectator');

  // --- 5. Player-made room: defaults, spectate, switch seat, start --------
  const accF = makeAccount(10000206, 'HostSendiri');
  ctx = makeCtx(accF);
  // Host was spectating elsewhere first: create must not dead-end.
  await byRoute['14:4']({ room_id: league[0].id }, makeCtx(accF));
  const created = await roomCreate(
    { map_id: 1, game_mode: 24, group_mode: 3, room_name: 'TDM Kas', max_member_num: 8, max_spectator_num: 0 },
    ctx);
  assert.strictEqual(ctx.ret, 0, 'create while in another room ok');
  assert.strictEqual(created.room_type, 1, 'created room defaults to Casual tab');
  assert.ok(created.max_spectator_num >= 2, 'created room spectatable by default');
  const myRoomId = created.id;
  const accG = makeAccount(10000207, 'TamuRoom');
  ctx = makeCtx(accG);
  await byRoute['14:4']({ room_id: myRoomId }, ctx);
  assert.strictEqual(ctx.ret, 0, 'spectate player room ok');
  // Switch spectator -> member seat, then member -> spectator, then back.
  ctx = makeCtx(accG);
  let sw = await rooms.runOp(ctx, async () => {
    const r = await rooms.switchSeat(accG, { room_id: myRoomId, to_role: 1, to_room_pos: 1, to_group_pos: 0 });
    return r.room;
  });
  assert.ok(sw.members.find((m) => m.account_id === accG.uid).role === 1, 'spectator -> member seat');
  await rooms.switchSeat(accG, { room_id: myRoomId, to_role: 2 });
  room = await rooms.get(myRoomId);
  assert.ok(room.members.find((m) => m.account_id === accG.uid).role === 2, 'member -> spectator bench');
  await rooms.switchSeat(accG, { room_id: myRoomId, to_role: 1, to_room_pos: 0, to_group_pos: 1 });
  // Host starts TDM: both real players handed off.
  ctx = makeCtx(accF);
  await roomStart({ room_id: myRoomId }, ctx);
  assert.strictEqual(ctx.ret, 0, 'start player TDM room ok');
  assert.strictEqual(lastPushObj(accF.uid, 14, 16, 'MatchmakingSussNtf').game_mode, 24);
  assert.ok(pushCount(accG.uid, 14, 16) >= 1, 'member handed off');

  // Joining a second room leaves the first (no stale membership).
  const accH = makeAccount(10000208, 'PindahRoom');
  await roomJoin({ room_id: casual[0].id }, makeCtx(accH));
  const firstRoom = casual[0].id;
  await roomJoin({ room_id: league[1].id }, makeCtx(accH));
  assert.strictEqual(await rooms.roomIdOf(accH.uid), league[1].id, 'membership moved');
  const first = await rooms.get(firstRoom);
  assert.ok(!first || !first.members.some((m) => m.account_id === accH.uid),
    'no stale seat in previous room');

  // --- 6. Rekrut: dummy posts, relay intact, dummy joins recruiter --------
  const dummyChat = require('../src/tcp/_dummyChat');
  dummyChat.clearWorldHistory();
  const seeded = dummyChat.seedWorldHistory(Date.now(), 'ID');
  assert.ok(seeded > 0, 'world history seeded');
  const hist = dummyChat.worldHistory(30);
  const recruitPosts = hist.filter((m) => Number(m.group_id) !== 0);
  assert.ok(recruitPosts.length >= 2, `seeded backlog has recruit posts (${recruitPosts.length})`);
  assert.ok(recruitPosts.every((m) => dummy.isDummyPlayerId(m.group_id)
    && dummy.isDummyPlayerId(m.sender_id)), 'recruit group_id = dummy captain (joinable)');
  roundTrip('tcp.TextMsgReq', recruitPosts[0]);
  // Ambient schedule keeps posting recruit messages.
  let ambientRecruit = 0;
  for (let slot = 0; slot < 9; slot += 1) {
    if (dummyChat.ambientForSlot(slot, 'ID').groupId) ambientRecruit += 1;
  }
  assert.strictEqual(ambientRecruit, 3, 'every third ambient slot is a recruit post');

  // Real recruit post relayed intact + dummy joins the recruiter's group.
  const channel = require('../src/tcp/handlers/ChannelChat');
  const textHandler = channel.find((h) => h.subcmd === 1).handler;
  const accI = makeAccount(10000209, 'Perekrut');
  const myGroup = await groups.create(accI, { group_mode: 0 }); // SOLO: must grow
  const sentMsgs = [];
  const fakeGateway = {
    sessions: new Map(), chatSessions: new Map(),
    notifyEntry(entry, protocol, cmd, typeName, obj) { sentMsgs.push(obj); return true; },
    notify(uid, protocol, cmd, typeName, obj) { sentMsgs.push(obj); return true; }
  };
  const entryI = { account: accI, worldChat: true, worldChannelId: 1, worldLang: 'id' };
  fakeGateway.sessions.set(accI.uid, entryI);
  ctx = makeCtx(accI, { entry: entryI, gateway: fakeGateway, connKind: 'chat' });
  await textHandler({
    channel_type: 5, channel_id: 1, content: 'rekrut squad kurang 2',
    group_id: myGroup.id, extra_info: '{"mode":1}', msg_type: 0, channel_lang: 'id'
  }, ctx);
  const relayed = sentMsgs.find((m) => m.sender_id === accI.uid);
  assert.ok(relayed, 'recruit post relayed (echo)');
  assert.strictEqual(relayed.group_id, myGroup.id, 'group_id preserved (Rekrut tab + join button)');
  assert.strictEqual(relayed.extra_info, '{"mode":1}', 'extra_info preserved');
  await tick(); await tick();
  const afterGroup = await groups.get(myGroup.id);
  const dummyMate = afterGroup.members.find((m) => dummy.isDummyPlayerId(m.account_id));
  assert.ok(dummyMate, 'dummy answered recruit by joining the group');
  assert.strictEqual(dummyMate.ready, true, 'recruited dummy ready');
  assert.ok(groups.capacityForMode(afterGroup.group_mode) >= afterGroup.members.length,
    'solo group grew to seat the recruit');

  console.log('room-recruit.test.js: ALL PASS');
  console.log(`  tabs casual=${casual.length} league=${league.length} petMania=${petMania.length} ` +
    `petRumble=${petRumble.length} recruitSeeded=${recruitPosts.length} dummyMate=${dummyMate.account_id}`);
})().catch((e) => { console.error(e); process.exit(1); });

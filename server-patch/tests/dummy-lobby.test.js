'use strict';

/**
 * Test for the FF22_DUMMY lobby invite/ready/start repair
 * (ZDummySocialTcp GROUP INVITE/ACCEPT/JOIN/READY/START,
 * MATCHMAKING GROUPSTART, ROOM INVITE).
 * Run AFTER applying the overlay onto a copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/dummy-lobby.test.js
 *
 * Regression covered: groups.accept() seats joiners ready=false and a
 * dummy has no client to press READY, so an invited dummy teammate blocked
 * the leader's start button forever; and in a dummy-captain group nobody
 * ever pressed START after the real player readied up.
 *
 * Throwaway SQLite + embedded bus + mock ctx; no real account, no network.
 * Pushes are captured by wrapping bus.publishPS (gw.push), the matchmaker
 * queue is inspected directly (mmqueue hash) — no match is formed.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
process.env.FF22_DUMMY_CHAT_DELAY_MS = '0';
process.env.FF22_DUMMY_START_DELAY_MS = '0'; // auto-start immediate in tests
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-dummy-lobby-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const dummy = require('../src/handlers/_dummy');
const { getBus } = require('../src/bus/instance');
const { lookup } = require('../src/protocol/protos');

const logger = { info() {}, warn() {}, error() {} };
function makeAccount(overrides = {}) {
  return Object.assign({
    uid: 10000001, account_id: 10000001, nickname: 'KasReal', region: 'ID',
    level: 30, exp: 0, liked: 10, ranking_points: 1500, max_ranking_points: 1500,
    selected_items: { avatar_id: 101000001, banner_id: 901000036, head_pic: 902000011, clothes: [], slots: [], shows: [] },
    profile: { profiles: [{ avatar_id: 101000001, is_selected: true, clothes: [], equiped_skills: [] }] },
    clan: { id: 0, name: null, role: 'none', rank: 0, points: 0, members: [] },
    friends: [], virtual_friends: [], requests: [], mails: []
  }, overrides);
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

(async () => {
  const bus = getBus();
  assert.ok(bus, 'embedded bus present');
  // Capture every gw.push (group/room/matchmaking notifications).
  const pushes = [];
  const origPublish = bus.publishPS.bind(bus);
  bus.publishPS = async (type, payloadType, obj) => {
    if (type === 'gw.push') pushes.push(obj);
    return origPublish(type, payloadType, obj);
  };
  const pushCount = (uid, protocol, cmd) => pushes.filter((p) =>
    Number(p.target_account_id) === Number(uid) && p.protocol === protocol && p.cmd === cmd).length;

  const tcpSocial = require('../src/tcp/handlers/ZDummySocialTcp');
  const byRoute = Object.fromEntries(tcpSocial.map((h) => [`${h.protocol}:${h.subcmd}`, h.handler]));
  const groups = require('../src/tcp/groups');
  const rooms = require('../src/tcp/rooms');
  const roster = dummy.dummyAccounts('ID');
  const queued = async (uid) => !!(await bus.hget('mmqueue', String(uid)));

  // --- 1. Invite dummy into caller's group: seated READY -------------------
  const accHost = makeAccount({ uid: 10000101, account_id: 10000101 });
  const dummyA = roster[3];
  await byRoute['5:2']({ invitee_id: dummyA.uid }, makeCtx(accHost));
  let group = await groups.getByAccount(accHost.uid);
  assert.ok(group, 'host group auto-created on invite');
  const seatedA = group.members.find((m) => m.account_id === dummyA.uid);
  assert.ok(seatedA, 'invited dummy seated');
  assert.strictEqual(seatedA.ready, true, 'invited dummy is READY (start button unblocked)');
  assert.ok(group.members.every((m) => m.ready), 'whole group ready after invite');
  const joinInfo = roundTrip('tcp.GroupInfo', groups.toGroupInfo(group));
  assert.strictEqual(
    joinInfo.members.find((m) => m.account_id === dummyA.uid).ready, true,
    'GroupInfo wire shows dummy ready');

  // Re-invite idempotent + heals a stuck not-ready dummy record.
  await groups.setReady(dummyA.uid, false); // simulate pre-fix record
  await byRoute['5:2']({ invitee_id: dummyA.uid }, makeCtx(accHost));
  group = await groups.getByAccount(accHost.uid);
  assert.strictEqual(group.members.filter((m) => m.account_id === dummyA.uid).length, 1,
    're-invite does not duplicate');
  assert.strictEqual(group.members.find((m) => m.account_id === dummyA.uid).ready, true,
    're-invite heals not-ready dummy');

  // --- 2. Invite dummy while in SOLO mode: capacity grows ------------------
  const accSolo = makeAccount({ uid: 10000102, account_id: 10000102 });
  const soloGroup = await groups.create(accSolo, { group_mode: 0 }); // SOLO, cap 1
  assert.strictEqual(groups.capacityForMode(soloGroup.group_mode), 1);
  const dummyB = roster[4];
  const ctxSolo = makeCtx(accSolo);
  await byRoute['5:2']({ invitee_id: dummyB.uid }, ctxSolo);
  assert.strictEqual(ctxSolo.ret, 0, 'solo invite does not error');
  group = await groups.getByAccount(accSolo.uid);
  assert.ok(group.members.some((m) => m.account_id === dummyB.uid && m.ready),
    'dummy seated ready despite SOLO mode');
  assert.ok(groups.capacityForMode(group.group_mode) >= 2, 'group_mode grew to seat teammate');

  // --- 3. Host START with dummy teammate: real player queued ---------------
  pushes.length = 0;
  const ctxStart = makeCtx(accHost);
  await byRoute['5:9']({ group_id: accHost.uid }, ctxStart); // group_id == captain uid
  assert.ok(await queued(accHost.uid), 'host queued by GROUP START');
  assert.ok(!(await queued(dummyA.uid)), 'dummy not queued (no account/handoff)');
  assert.ok(pushCount(accHost.uid, 5, 10) >= 1, 'GROUP START_NTF pushed to host');
  assert.ok(pushCount(accHost.uid, 3, 11) >= 1, 'MATCHMAKING START_NTF pushed to host');
  // Second START while queued: no re-enqueue (join time preserved).
  const queuedAt = JSON.parse(await bus.hget('mmqueue', String(accHost.uid))).joinedAt;
  await byRoute['5:9']({ group_id: accHost.uid }, makeCtx(accHost));
  assert.strictEqual(
    JSON.parse(await bus.hget('mmqueue', String(accHost.uid))).joinedAt, queuedAt,
    'repeat START does not refresh queue join time');
  await bus.hdel('mmqueue', String(accHost.uid));
  await groups.setMatchmakingState(accHost.uid, false);

  // --- 4. Accept dummy captain invite -> READY auto-starts -----------------
  const accGuest = makeAccount({ uid: 10000103, account_id: 10000103 });
  const captain = roster[0];
  await byRoute['5:4']({ group_id: captain.uid, inviter_account_id: captain.uid }, makeCtx(accGuest));
  group = await groups.getByAccount(accGuest.uid);
  assert.ok(group && Number(group.id) === captain.uid, 'guest in dummy-captain group');
  assert.ok(group.members.filter((m) => dummy.isDummyPlayerId(m.account_id)).every((m) => m.ready),
    'dummy captain + teammate ready');
  assert.strictEqual(group.members.find((m) => m.account_id === accGuest.uid).ready, false,
    'guest starts not-ready (own READY button)');
  assert.ok(!(await queued(accGuest.uid)), 'not queued before READY');

  pushes.length = 0;
  const readyRes = await byRoute['5:15']({ ready: true }, makeCtx(accGuest));
  assert.ok(readyRes.members.every((m) => m.ready), 'READY reply shows everyone ready');
  assert.ok(await queued(accGuest.uid), 'dummy captain auto-started: guest queued');
  group = await groups.getByAccount(accGuest.uid);
  assert.strictEqual(Number(group.state), groups.STATE_MATCHMAKING, 'group state = matchmaking');
  assert.ok(pushCount(accGuest.uid, 5, 10) >= 1, 'GROUP START_NTF pushed to guest');
  assert.ok(pushCount(accGuest.uid, 3, 11) >= 1, 'MATCHMAKING START_NTF pushed to guest');
  roundTrip('tcp.GroupInfo', readyRes);

  // Un-ready cancels the queued match.
  await byRoute['5:15']({ ready: false }, makeCtx(accGuest));
  assert.ok(!(await queued(accGuest.uid)), 'un-ready cancels queue');
  group = await groups.getByAccount(accGuest.uid);
  assert.strictEqual(Number(group.state), groups.STATE_IDLE, 'group back to idle after un-ready');

  // Ready again re-starts (stale-state proof), GROUPSTART then is a no-op ack.
  await byRoute['5:15']({ ready: true }, makeCtx(accGuest));
  assert.ok(await queued(accGuest.uid), 're-ready auto-starts again');
  const guestQueuedAt = JSON.parse(await bus.hget('mmqueue', String(accGuest.uid))).joinedAt;
  const mmRes = await byRoute['3:3'](
    { group_id: captain.uid, group_mode: 0, map_ids: [1], game_mode: 1, match_mode: 1 },
    makeCtx(accGuest));
  assert.ok(mmRes && mmRes.avg_wait_time_sec === 15, 'GROUPSTART ack while already matching');
  assert.strictEqual(
    JSON.parse(await bus.hget('mmqueue', String(accGuest.uid))).joinedAt, guestQueuedAt,
    'GROUPSTART while queued does not re-enqueue');
  await bus.hdel('mmqueue', String(accGuest.uid));
  await groups.setMatchmakingState(captain.uid, false);

  // --- 5. Join dummy directly -> READY auto-starts --------------------------
  const accJoiner = makeAccount({ uid: 10000104, account_id: 10000104 });
  const captain2 = roster[10];
  await byRoute['5:33']({ participant_id: captain2.uid }, makeCtx(accJoiner));
  assert.strictEqual(Number((await groups.getByAccount(accJoiner.uid)).id), captain2.uid);
  await byRoute['5:15']({ ready: true }, makeCtx(accJoiner));
  assert.ok(await queued(accJoiner.uid), 'join-dummy + ready auto-starts');
  await bus.hdel('mmqueue', String(accJoiner.uid));
  await groups.setMatchmakingState(captain2.uid, false);

  // --- 6. MATCHMAKING GROUPSTART with dummy teammate (host captain) --------
  const accMm = makeAccount({ uid: 10000105, account_id: 10000105 });
  const dummyC = roster[5];
  await byRoute['5:2']({ invitee_id: dummyC.uid }, makeCtx(accMm));
  await groups.setReady(dummyC.uid, false); // stuck record must heal on start
  const mmStart = await byRoute['3:3'](
    { group_id: accMm.uid, group_mode: 0, map_ids: [1], game_mode: 1, match_mode: 1 },
    makeCtx(accMm));
  assert.ok(mmStart && mmStart.avg_wait_time_sec === 15, 'GROUPSTART returns START_NTF');
  assert.ok(await queued(accMm.uid), 'host queued by GROUPSTART');
  const mmEntry = JSON.parse(await bus.hget('mmqueue', String(accMm.uid)));
  assert.ok(groups.capacityForMode(mmEntry.mode.group_mode) >= 2,
    'stale SOLO group_mode corrected for teammate match');
  group = await groups.getByAccount(accMm.uid);
  assert.strictEqual(group.members.find((m) => m.account_id === dummyC.uid).ready, true,
    'GROUPSTART heals dummy ready');
  await bus.hdel('mmqueue', String(accMm.uid));
  await groups.setMatchmakingState(accMm.uid, false);

  // --- 7. Room invite dummy: ready, free seat, heal on re-invite ------------
  const accRoom = makeAccount({ uid: 10000106, account_id: 10000106 });
  const room = await rooms.create(accRoom, {
    room_name: 'lobby-test', map_id: 1, game_mode: 15, group_mode: 3, max_member_num: 8
  });
  // Occupy team1 seats 0 and 2 (gap at 1) via a second real member record.
  const gapRoom = await rooms.get(room.id);
  gapRoom.members.push({
    account_id: 10000199, nickname: 'Gap', head_pic: 0, banner_id: 0, role: 1,
    group_id: 1, seat: 2, ready: true, rank: 1, cs_rank: 1
  });
  gapRoom.members.push({
    account_id: 10000198, nickname: 'Gap2', head_pic: 0, banner_id: 0, role: 1,
    group_id: 2, seat: 0, ready: true, rank: 1, cs_rank: 1
  });
  await bus.hset('rooms', String(room.id), JSON.stringify(gapRoom));
  const dummyD = roster[6];
  await byRoute['14:22']({ invitee_id: dummyD.uid }, makeCtx(accRoom));
  let roomNow = await rooms.get(room.id);
  const roomDummy = roomNow.members.find((m) => m.account_id === dummyD.uid);
  assert.ok(roomDummy && roomDummy.ready === true, 'room dummy seated ready');
  const seats = roomNow.members.map((m) => `${m.group_id}:${m.seat}`);
  assert.strictEqual(new Set(seats).size, seats.length, 'no seat collision in room');
  // Heal: flip dummy not-ready in the record, re-invite.
  roomNow.members.find((m) => m.account_id === dummyD.uid).ready = false;
  await bus.hset('rooms', String(room.id), JSON.stringify(roomNow));
  await byRoute['14:22']({ invitee_id: dummyD.uid }, makeCtx(accRoom));
  roomNow = await rooms.get(room.id);
  assert.strictEqual(roomNow.members.find((m) => m.account_id === dummyD.uid).ready, true,
    'room re-invite heals dummy ready');
  assert.strictEqual(roomNow.members.filter((m) => m.account_id === dummyD.uid).length, 1,
    'room re-invite idempotent');

  // --- 8. Router: Z-module wins ready/start/groupstart ----------------------
  const tcpRouter = require('../src/tcp/router');
  assert.strictEqual(tcpRouter.routes.get('5:15').fn, byRoute['5:15'], 'dummy READY wins over GroupOps');
  assert.strictEqual(tcpRouter.routes.get('5:9').fn, byRoute['5:9'], 'dummy START wins over GroupOps');
  assert.strictEqual(tcpRouter.routes.get('3:3').fn, byRoute['3:3'], 'dummy GROUPSTART wins');
  assert.strictEqual(tcpRouter.routes.get('5:2').fn, byRoute['5:2'], 'dummy INVITE still wins');

  // --- 9. Flag off: ready/start delegate to original behaviour --------------
  process.env.FF22_DUMMY = '0';
  const accOff = makeAccount({ uid: 10000107, account_id: 10000107 });
  await groups.create(accOff, {});
  const offRes = await byRoute['5:15']({ ready: true }, makeCtx(accOff));
  assert.ok(offRes && Array.isArray(offRes.members), 'flag-off READY delegates (GroupInfo)');
  assert.ok(!(await queued(accOff.uid)), 'flag-off READY does not auto-start');
  process.env.FF22_DUMMY = '1';

  console.log('dummy-lobby.test.js: ALL PASS');
  console.log('  invite-ready=1 solo-grow=1 host-start=1 accept-ready-autostart=1 ' +
    'unready-cancel=1 join-autostart=1 groupstart-heal=1 room-ready-seat=1 flag-off=1');
  process.exit(0);
})().catch((err) => {
  console.error('dummy-lobby.test.js: FAIL');
  console.error(err);
  process.exit(1);
});

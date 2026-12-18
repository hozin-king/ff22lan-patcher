'use strict';

/**
 * Regression: lobby Siap (READY) button dies after ready -> cancel match.
 *
 * Root family: no cancel path reset the lobby cycle. GROUP STOP /
 * MATCHMAKING GROUPCANCEL / MATCHMAKING CANCEL removed the queue entry
 * (CANCEL not even the group state) but every member stayed ready=true
 * in the group record and in the GroupStopNtf group_info, so the client
 * kept the Siap button in its ready/disabled state and the player could
 * never ready again (a dummy captain also never re-auto-started, since
 * that needs a fresh READY press). Un-readying in a real-captain group
 * did not cancel the queue at all. cancel/enqueue were also
 * fire-and-forget, so a late queue hdel could delete a re-ready enqueue.
 *
 * Covered cycles (each repeated): dummy-captain ready->CANCEL->ready,
 * ready->GROUP STOP->ready, ready->GROUPCANCEL->ready, un-ready cancels,
 * real captain+member+dummy start->un-ready/start->STOP/start->
 * GROUPCANCEL, solo+dummy GROUPSTART->CANCEL/DROPMATCH->GROUPSTART,
 * and ready->match formed (suss)->ready->match formed again.
 *
 * Run AFTER applying the overlay onto a copy of the server tree:
 *   FF22_DUMMY=1 node tests/ready-cancel-cycle.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
process.env.FF22_DUMMY_CHAT_DELAY_MS = '0';
process.env.FF22_DUMMY_START_DELAY_MS = '0';
process.env.MM_TIMEOUT_MS = '100'; // solo timeout: form match fast in §6
process.env.MM_TICK_MS = '50';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-ready-cancel-'));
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
  return { account, logger, ret: 0, localAddress: '127.0.0.1', ...extra };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  function lastStopInfo(uid) {
    const p = [...pushes].reverse().find((x) =>
      Number(x.target_account_id) === Number(uid) && x.protocol === 5 && x.cmd === 12);
    assert.ok(p, `GroupStopNtf pushed to ${uid}`);
    const T = lookup('tcp.GroupStopNtf');
    const obj = T.toObject(T.decode(p.content), { longs: Number, defaults: true });
    return obj.group_info;
  }

  const tcpSocial = require('../src/tcp/handlers/ZDummySocialTcp');
  const groupOps = require('../src/tcp/handlers/GroupOps');
  const byRoute = {};
  for (const h of groupOps) byRoute[`${h.protocol}:${h.subcmd}`] = h.handler;
  for (const h of tcpSocial) byRoute[`${h.protocol}:${h.subcmd}`] = h.handler; // Z wins
  for (const file of ['MatchmakingCancel', 'MatchmakingGroupCancel', 'MatchmakingDropMatch']) {
    const mod = require(`../src/tcp/handlers/${file}`);
    for (const h of (Array.isArray(mod) ? mod : [mod])) {
      byRoute[`${h.protocol}:${h.subcmd}`] = h.handler;
    }
  }
  assert.ok(byRoute['3:13'], 'MASSGROUPCANCEL routed');
  const groups = require('../src/tcp/groups');
  const matchmaker = require('../src/tcp/matchmaker');
  const roster = dummy.dummyAccounts('ID');
  const queued = async (uid) => !!(await bus.hget('mmqueue', String(uid)));
  const member = (group, uid) => group.members.find((m) => Number(m.account_id) === Number(uid));

  async function assertCycleReset(uid, captainUid, label) {
    assert.ok(!(await queued(uid)), `${label}: queue entry removed`);
    const group = await groups.getByAccount(uid);
    assert.ok(group, `${label}: group still exists`);
    assert.strictEqual(Number(group.state), groups.STATE_IDLE, `${label}: state idle`);
    if (Number(uid) !== Number(captainUid)) {
      assert.strictEqual(member(group, uid).ready, false,
        `${label}: real member ready reset (Siap re-armed)`);
    }
    for (const m of group.members) {
      if (dummy.isDummyPlayerId(m.account_id)) {
        assert.strictEqual(m.ready, true, `${label}: dummy ${m.account_id} stays ready`);
      }
    }
    assert.strictEqual(group.members[0].ready, true, `${label}: captain stays ready`);
    return group;
  }

  // --- 1. Dummy captain: ready -> MATCHMAKING CANCEL -> ready (x3) ---------
  const accGuest = makeAccount({ uid: 10000201, account_id: 10000201 });
  const captain = roster[0];
  await byRoute['5:4']({ group_id: captain.uid, inviter_account_id: captain.uid }, makeCtx(accGuest));
  for (let cycle = 1; cycle <= 3; cycle += 1) {
    const res = await byRoute['5:15']({ ready: true }, makeCtx(accGuest));
    assert.ok(res.members.every((m) => m.ready), `§1 cycle${cycle}: READY reply all ready`);
    assert.ok(await queued(accGuest.uid), `§1 cycle${cycle}: dummy captain auto-started, guest queued`);
    pushes.length = 0;
    await byRoute['3:2']({}, makeCtx(accGuest)); // MATCHMAKING CANCEL
    await assertCycleReset(accGuest.uid, captain.uid, `§1 cycle${cycle} CANCEL`);
    const info = lastStopInfo(accGuest.uid);
    assert.strictEqual(info.members.find((m) => m.account_id === accGuest.uid).ready, false,
      `§1 cycle${cycle}: GroupStopNtf group_info shows guest not-ready`);
    assert.ok(pushCount(accGuest.uid, 3, 14) >= 0, 'stop ntf accounting');
  }
  // Un-ready also cancels, then ready re-starts.
  await byRoute['5:15']({ ready: true }, makeCtx(accGuest));
  assert.ok(await queued(accGuest.uid), '§1: queued before un-ready');
  await byRoute['5:15']({ ready: false }, makeCtx(accGuest));
  await assertCycleReset(accGuest.uid, captain.uid, '§1 un-ready');
  await byRoute['5:15']({ ready: true }, makeCtx(accGuest));
  assert.ok(await queued(accGuest.uid), '§1: ready again after un-ready re-queues');

  // --- 2. Dummy captain: GROUP STOP -> ready again --------------------------
  pushes.length = 0;
  await byRoute['5:11']({ group_id: captain.uid }, makeCtx(accGuest)); // GROUP STOP
  await assertCycleReset(accGuest.uid, captain.uid, '§2 GROUP STOP');
  assert.strictEqual(
    lastStopInfo(accGuest.uid).members.find((m) => m.account_id === accGuest.uid).ready, false,
    '§2: GroupStopNtf group_info shows guest not-ready');
  await byRoute['5:15']({ ready: true }, makeCtx(accGuest));
  assert.ok(await queued(accGuest.uid), '§2: ready after GROUP STOP re-queues');

  // --- 3. Dummy captain: GROUPCANCEL -> ready again -------------------------
  pushes.length = 0;
  await byRoute['3:4']({ group_id: captain.uid }, makeCtx(accGuest)); // GROUPCANCEL
  await assertCycleReset(accGuest.uid, captain.uid, '§3 GROUPCANCEL');
  assert.strictEqual(
    lastStopInfo(accGuest.uid).members.find((m) => m.account_id === accGuest.uid).ready, false,
    '§3: GroupStopNtf group_info shows guest not-ready (not stale)');
  await byRoute['5:15']({ ready: true }, makeCtx(accGuest));
  assert.ok(await queued(accGuest.uid), '§3: ready after GROUPCANCEL re-queues');
  await byRoute['3:2']({}, makeCtx(accGuest));
  await assertCycleReset(accGuest.uid, captain.uid, '§3 cleanup CANCEL');

  // --- 4. Real captain + real member + dummy teammate -----------------------
  const accCap = makeAccount({ uid: 10000202, account_id: 10000202 });
  const accMem = makeAccount({ uid: 10000203, account_id: 10000203, nickname: 'MemberReal' });
  await groups.create(accCap, { group_mode: 3 });
  await byRoute['5:4']({ group_id: accCap.uid }, makeCtx(accMem)); // member accepts
  const dummyMate = roster[5];
  await byRoute['5:2']({ invitee_id: dummyMate.uid }, makeCtx(accCap)); // dummy joins ready
  let group = await groups.getByAccount(accCap.uid);
  assert.strictEqual(member(group, accMem.uid).ready, false, '§4: member starts not-ready');
  assert.strictEqual(member(group, dummyMate.uid).ready, true, '§4: dummy teammate ready');

  async function memberReadyAndStart(label) {
    await byRoute['5:15']({ ready: true }, makeCtx(accMem));
    await byRoute['5:9']({ group_id: accCap.uid }, makeCtx(accCap)); // GROUP START
    assert.ok(await queued(accCap.uid), `${label}: captain queued`);
    assert.ok(await queued(accMem.uid), `${label}: member queued`);
    assert.ok(!(await queued(dummyMate.uid)), `${label}: dummy not queued`);
  }
  // 4a: un-ready while queued cancels the whole party queue.
  await memberReadyAndStart('§4a start');
  await byRoute['5:15']({ ready: false }, makeCtx(accMem));
  assert.ok(!(await queued(accMem.uid)), '§4a: un-ready removes member from queue');
  assert.ok(!(await queued(accCap.uid)), '§4a: un-ready cancels party queue (captain too)');
  await assertCycleReset(accMem.uid, accCap.uid, '§4a un-ready');
  // 4b: ready+start again, captain GROUP STOP resets member ready.
  await memberReadyAndStart('§4b start');
  pushes.length = 0;
  await byRoute['5:11']({ group_id: accCap.uid }, makeCtx(accCap));
  assert.ok(!(await queued(accCap.uid)) && !(await queued(accMem.uid)), '§4b: STOP dequeues party');
  await assertCycleReset(accMem.uid, accCap.uid, '§4b STOP');
  assert.strictEqual(
    lastStopInfo(accMem.uid).members.find((m) => m.account_id === accMem.uid).ready, false,
    '§4b: member sees not-ready in GroupStopNtf');
  // 4c: ready+start again, GROUPCANCEL resets; repeat once more.
  for (let cycle = 1; cycle <= 2; cycle += 1) {
    await memberReadyAndStart(`§4c cycle${cycle} start`);
    await byRoute['3:4']({ group_id: accCap.uid }, makeCtx(accCap));
    assert.ok(!(await queued(accCap.uid)) && !(await queued(accMem.uid)),
      `§4c cycle${cycle}: GROUPCANCEL dequeues party`);
    await assertCycleReset(accMem.uid, accCap.uid, `§4c cycle${cycle} GROUPCANCEL`);
  }
  // 4d: member MATCHMAKING CANCEL also ends party search + resets.
  await memberReadyAndStart('§4d start');
  await byRoute['3:2']({}, makeCtx(accMem));
  assert.ok(!(await queued(accCap.uid)) && !(await queued(accMem.uid)),
    '§4d: member CANCEL dequeues party');
  await assertCycleReset(accMem.uid, accCap.uid, '§4d CANCEL');

  // --- 5. Real captain + dummy: GROUPSTART -> CANCEL/DROPMATCH -> again -----
  const accSolo = makeAccount({ uid: 10000204, account_id: 10000204 });
  const dummySolo = roster[6];
  await byRoute['5:2']({ invitee_id: dummySolo.uid }, makeCtx(accSolo));
  for (const [label, route] of [['CANCEL', '3:2'], ['DROPMATCH', '3:6'], ['GROUPCANCEL', '3:4'], ['MASSGROUPCANCEL', '3:13']]) {
    const res = await byRoute['3:3'](
      { group_id: accSolo.uid, group_mode: 3, map_ids: [1], game_mode: 1, match_mode: 1 },
      makeCtx(accSolo));
    assert.ok(res && res.avg_wait_time_sec === 15, `§5 ${label}: GROUPSTART ack`);
    assert.ok(await queued(accSolo.uid), `§5 ${label}: queued after GROUPSTART`);
    await byRoute[route]({ group_id: accSolo.uid }, makeCtx(accSolo));
    assert.ok(!(await queued(accSolo.uid)), `§5 ${label}: dequeued`);
    group = await groups.getByAccount(accSolo.uid);
    assert.strictEqual(Number(group.state), groups.STATE_IDLE, `§5 ${label}: state idle`);
    assert.strictEqual(member(group, dummySolo.uid).ready, true, `§5 ${label}: dummy stays ready`);
  }

  // --- 6. Match formed resets ready; ready again forms another match -------
  // Reuse dummy-captain guest from §1 (currently not-ready, idle).
  matchmaker.startService();
  try {
    for (let cycle = 1; cycle <= 2; cycle += 1) {
      pushes.length = 0;
      await byRoute['5:15']({ ready: true }, makeCtx(accGuest));
      assert.ok(await queued(accGuest.uid), `§6 cycle${cycle}: queued`);
      const deadline = Date.now() + 5000;
      while (pushCount(accGuest.uid, 3, 5) < 1 && Date.now() < deadline) await sleep(50);
      assert.ok(pushCount(accGuest.uid, 3, 5) >= 1, `§6 cycle${cycle}: MatchmakingSussNtf pushed`);
      assert.ok(!(await queued(accGuest.uid)), `§6 cycle${cycle}: claimed off queue`);
      await assertCycleReset(accGuest.uid, captain.uid, `§6 cycle${cycle} match formed`);
    }
  } finally {
    await matchmaker.stopService();
  }

  // --- 7. cancel/enqueue are awaitable (no late hdel eating re-ready) ------
  const accRace = makeAccount({ uid: 10000205, account_id: 10000205 });
  const enq = matchmaker.enqueue(accRace, null, { map_ids: [1], game_mode: 1, match_mode: 1 });
  assert.ok(enq && typeof enq.then === 'function', '§7: enqueue returns a promise');
  await enq;
  assert.ok(await queued(accRace.uid), '§7: queued after awaited enqueue');
  const can = matchmaker.cancel(accRace.uid);
  assert.ok(can && typeof can.then === 'function', '§7: cancel returns a promise');
  await can;
  assert.ok(!(await queued(accRace.uid)), '§7: dequeued after awaited cancel');
  await matchmaker.enqueue(accRace, null, { map_ids: [1], game_mode: 1, match_mode: 1 });
  assert.ok(await queued(accRace.uid), '§7: re-enqueue after cancel sticks');
  await matchmaker.cancelMany([accRace.uid]);
  assert.ok(!(await queued(accRace.uid)), '§7: cancelMany awaited');

  // --- 8. Leave/kick mid-search do not strand state or queue ---------------
  // 8a: solo captain + dummy searching, captain leaves -> cycle ends.
  const accLeave = makeAccount({ uid: 10000206, account_id: 10000206 });
  const dummyLeave = roster[7];
  await byRoute['5:2']({ invitee_id: dummyLeave.uid }, makeCtx(accLeave));
  await byRoute['5:9']({ group_id: accLeave.uid }, makeCtx(accLeave));
  assert.ok(await queued(accLeave.uid), '§8a: queued before leave');
  await byRoute['5:7']({}, makeCtx(accLeave)); // GROUP LEAVE
  assert.ok(!(await queued(accLeave.uid)), '§8a: leaver dequeued');
  group = await groups.get(accLeave.uid);
  assert.ok(group, '§8a: dummy survivors keep group record');
  assert.strictEqual(Number(group.state), groups.STATE_IDLE, '§8a: state idle after leave');
  assert.strictEqual(member(group, dummyLeave.uid).ready, true, '§8a: dummy stays ready');
  // 8b: kick a queued member -> member dequeued, captain search continues.
  await memberReadyAndStart('§8b start');
  await byRoute['5:35']({ kickout_id: accMem.uid }, makeCtx(accCap)); // KICKOUT
  assert.ok(!(await queued(accMem.uid)), '§8b: kicked member dequeued');
  assert.ok(await queued(accCap.uid), '§8b: captain still queued');
  group = await groups.getByAccount(accCap.uid);
  assert.strictEqual(Number(group.state), groups.STATE_MATCHMAKING, '§8b: search continues');
  await byRoute['5:11']({ group_id: accCap.uid }, makeCtx(accCap));
  assert.ok(!(await queued(accCap.uid)), '§8b: cleanup STOP dequeues captain');

  // --- 9. Un-ready cancels party queue even if group state desynced -------
  // State record forced idle (resetReady:false keeps flags) while the
  // party queue entries survive: un-ready must still dequeue everybody
  // and re-arm ready, not just drop the caller's entry.
  const accCap2 = makeAccount({ uid: 10000207, account_id: 10000207 });
  const accMem2 = makeAccount({ uid: 10000208, account_id: 10000208, nickname: 'MemberDua' });
  await groups.create(accCap2, { group_mode: 3 });
  await byRoute['5:4']({ group_id: accCap2.uid }, makeCtx(accMem2));
  await byRoute['5:15']({ ready: true }, makeCtx(accMem2));
  await byRoute['5:9']({ group_id: accCap2.uid }, makeCtx(accCap2)); // GROUP START
  assert.ok(await queued(accCap2.uid) && await queued(accMem2.uid), '§9: party queued');
  await groups.setMatchmakingState(accCap2.uid, false, { resetReady: false });
  group = await groups.getByAccount(accCap2.uid);
  assert.strictEqual(Number(group.state), groups.STATE_IDLE, '§9: state desynced idle');
  assert.strictEqual(member(group, accMem2.uid).ready, true, '§9: member still ready');
  await byRoute['5:15']({ ready: false }, makeCtx(accMem2));
  assert.ok(!(await queued(accMem2.uid)), '§9: un-ready dequeues member');
  assert.ok(!(await queued(accCap2.uid)), '§9: un-ready dequeues captain too');
  await assertCycleReset(accMem2.uid, accCap2.uid, '§9 un-ready desync');
  // And ready+start works again after that.
  await byRoute['5:15']({ ready: true }, makeCtx(accMem2));
  await byRoute['5:9']({ group_id: accCap2.uid }, makeCtx(accCap2));
  assert.ok(await queued(accCap2.uid) && await queued(accMem2.uid),
    '§9: ready+start re-queues after desync cancel');
  await byRoute['3:2']({}, makeCtx(accMem2));
  await assertCycleReset(accMem2.uid, accCap2.uid, '§9 cleanup CANCEL');

  console.log('ready-cancel-cycle.test.js: ALL PASS');
  console.log('  dummy-captain cancel/stop/groupcancel/unready cycles=1 real-party=1 ' +
    'solo-dummy=1 match-formed-reset=1 awaitable-queue=1 leave-kick=1 unready-desync=1');
  process.exit(0);
})().catch((err) => {
  console.error('ready-cancel-cycle.test.js: FAIL');
  console.error(err);
  process.exit(1);
});

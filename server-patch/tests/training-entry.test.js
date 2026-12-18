'use strict';

/**
 * Training entry repair (map 7 / game_mode 23 / match_mode 5).
 * Run AFTER applying the overlay onto a copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/training-entry.test.js
 *
 * Roots covered (Kas: "tidak bisa masuk Training"):
 *   - Training queued like CS: solo waited MM_TIMEOUT_MS (10s) because
 *     MIN_PLAYERS=2. It must form on the next tick (party-complete),
 *     proven here with MM_TIMEOUT_MS=60000 so only the Training
 *     instant path can form it; a CS control must NOT form.
 *   - Stale/default companions (empty map_ids -> map 1, group record
 *     changed BR->Training keeping map_ids [1] / match_mode 1) handed
 *     the match server map 1 + mode 23, which setupMatch never flags
 *     as Training. Suss + token + START_NTF must all say 7/23/5.
 *   - Duo group_mode 1: token carried 1 while suss forced 3.
 *   - Custom-room Training keeps match_mode 3, map repaired to 7,
 *     token/suss group_mode agree.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
process.env.MM_TIMEOUT_MS = '60000'; // only instant-Training may form
process.env.MM_TICK_MS = '60000'; // kick-on-enqueue must form Training, not the poll
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
delete process.env.MATCH_PUBLIC_HOST;
delete process.env.SERVER_PUBLIC_HOST;
delete process.env.PUBLIC_IP;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-training-entry-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const { getBus } = require('../src/bus/instance');
const { lookup } = require('../src/protocol/protos');
const logger = { info() {}, warn() {}, error() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeAccount(uid, nickname = 'KasReal') {
  return {
    uid, account_id: uid, nickname, region: 'ID', level: 30, exp: 0,
    ranking_points: 1500,
    selected_items: { avatar_id: 101000001, banner_id: 901000036, head_pic: 902000011, clothes: [], slots: [], shows: [] },
    profile: { profiles: [{ avatar_id: 101000001, is_selected: true, clothes: [], equiped_skills: [] }] }
  };
}
function tokenClaims(token) {
  const seg = String(token).split('.')[1];
  return JSON.parse(Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
}

(async () => {
  const bus = getBus();
  assert.ok(bus, 'embedded bus present');
  const pushes = [];
  const origPublish = bus.publishPS.bind(bus);
  bus.publishPS = async (type, payloadType, obj) => {
    if (type === 'gw.push') pushes.push(obj);
    return origPublish(type, payloadType, obj);
  };
  const sussFor = (uid, protocol = 3, cmd = 5) => {
    const hits = pushes.filter((p) => Number(p.target_account_id) === Number(uid)
      && p.protocol === protocol && p.cmd === cmd);
    if (!hits.length) return null;
    const T = lookup('MatchmakingSussNtf');
    return T.toObject(T.decode(hits[hits.length - 1].content),
      { longs: Number, enums: Number, defaults: true });
  };
  async function waitSuss(uid, protocol, cmd, tries = 40) {
    let s = null;
    for (let i = 0; i < tries && !s; i += 1) { await sleep(100); s = sussFor(uid, protocol, cmd); }
    return s;
  }
  const ctxFor = (account) => ({ account, logger, localAddress: '192.168.1.50', ret: 0 });

  const matchmaker = require('../src/tcp/matchmaker');
  const mmStart = require('../src/tcp/handlers/MatchmakingStart').handler;
  const groupStart = require('../src/tcp/handlers/MatchmakingGroupStart').handler;
  const groups = require('../src/tcp/groups');
  matchmaker.startService();

  // --- 1. Solo Training forms instantly despite 60s timeout -------------
  const accA = makeAccount(10000401);
  const ntfA = await mmStart({ map_ids: [7], game_mode: 23, match_mode: 5 }, ctxFor(accA));
  assert.deepStrictEqual(ntfA.map_ids, [7]);
  assert.strictEqual(ntfA.match_mode, 5);
  assert.strictEqual(ntfA.avg_wait_time_sec, 0, 'training avg wait is instant');
  const sussA = await waitSuss(accA.uid);
  assert.ok(sussA, 'solo Training formed without waiting MM_TIMEOUT_MS');
  assert.strictEqual(sussA.map_id, 7);
  assert.strictEqual(sussA.game_mode, 23);
  assert.strictEqual(sussA.match_mode, 5);
  assert.strictEqual(sussA.server_addr, '192.168.1.50:10100');
  const claimsA = tokenClaims(sussA.prepare_token);
  assert.deepStrictEqual(
    [claimsA.map_id, claimsA.game_mode, claimsA.match_mode, claimsA.group_mode],
    [7, 23, 5, sussA.group_mode], 'token agrees with suss');

  // --- 2. CS control does NOT form instantly (minPlayers/timeout kept) --
  const accCs = makeAccount(10000402);
  mmStart({ map_ids: [1], game_mode: 15, match_mode: 1 }, ctxFor(accCs));
  await sleep(700);
  assert.strictEqual(sussFor(accCs.uid), null, 'solo CS still waits (no instant bypass)');
  matchmaker.cancel(accCs.uid);

  // --- 3. Solo Training with empty map_ids repaired to map 7 ------------
  const accB = makeAccount(10000403);
  const ntfB = await mmStart({ map_ids: [], game_mode: 23, match_mode: 5 }, ctxFor(accB));
  assert.deepStrictEqual(ntfB.map_ids, [7], 'START_NTF map repaired');
  const sussB = await waitSuss(accB.uid);
  assert.ok(sussB && sussB.map_id === 7 && sussB.match_mode === 5,
    'empty map_ids Training suss is 7/23/5, not map 1');
  assert.strictEqual(tokenClaims(sussB.prepare_token).map_id, 7);

  // --- 4. Group stale triple (BR record -> Training) + duo group_mode ---
  const accC = makeAccount(10000404, 'Kapten');
  const accD = makeAccount(10000405, 'Duo');
  const grp = await groups.create(accC, { group_mode: 1, map_ids: [1], game_mode: 1, match_mode: 1 });
  await groups.accept(accD, { group_id: grp.id, available_maps: [1] });
  await groups.change(accC.uid, { group_id: grp.id, game_mode: 23, match_mode: 5 }); // maps stay [1]
  const ntfC = await groupStart(
    { group_id: grp.id, map_ids: [1], game_mode: 23, match_mode: 1, group_mode: 1 },
    ctxFor(accC));
  assert.deepStrictEqual(ntfC.map_ids, [7], 'group START_NTF map repaired');
  assert.strictEqual(ntfC.match_mode, 5);
  assert.strictEqual(ntfC.avg_wait_time_sec, 0);
  const [sussC, sussD] = [await waitSuss(accC.uid), await waitSuss(accD.uid)];
  assert.ok(sussC && sussD, 'duo Training party both handed off');
  assert.strictEqual(sussC.match_id, sussD.match_id, 'party formed ONE match (not split)');
  for (const s of [sussC, sussD]) {
    assert.deepStrictEqual([s.map_id, s.game_mode, s.match_mode], [7, 23, 5]);
    assert.strictEqual(s.group_mode, 1, 'duo group_mode kept in suss');
    assert.strictEqual(tokenClaims(s.prepare_token).group_mode, 1, 'token group_mode agrees');
    assert.strictEqual(tokenClaims(s.prepare_token).map_id, 7);
  }

  // --- 5. GROUP/START from stale group record ---------------------------
  const accE = makeAccount(10000406);
  const grpE = await groups.create(accE, { group_mode: 0, map_ids: [1], game_mode: 23, match_mode: 1 });
  const groupOps = require('../src/tcp/handlers/GroupOps');
  const startHandler = groupOps.find((h) => h.subcmd === 9); // GROUP/START
  await startHandler.handler({ group_id: grpE.id }, ctxFor(accE));
  const sussE = await waitSuss(accE.uid);
  assert.ok(sussE, 'GROUP/START Training formed instantly');
  assert.deepStrictEqual([sussE.map_id, sussE.game_mode, sussE.match_mode], [7, 23, 5]);

  // --- 6. Custom-room Training: map repaired, match_mode 3 kept ---------
  const rooms = require('../src/tcp/rooms');
  const roomStart = require('../src/tcp/handlers/RoomStart').handler;
  const accF = makeAccount(10000407, 'HostTrain');
  const room = await rooms.create(accF, {
    room_name: 'Train', map_id: 1, game_mode: 23, group_mode: 1,
    max_member_num: 8, room_type: 1
  });
  assert.strictEqual(room.map_id, 7, 'room record map repaired at create');
  await roomStart({ room_id: room.id }, ctxFor(accF));
  const sussF = await waitSuss(accF.uid, 14, 16); // ROOM/MATCHMAKINGSUSS_NTF
  assert.ok(sussF, 'room Training handoff pushed');
  assert.deepStrictEqual([sussF.map_id, sussF.game_mode, sussF.match_mode], [7, 23, 3],
    'room Training keeps custom-room match_mode 3');
  assert.strictEqual(sussF.group_mode, 1);
  const claimsF = tokenClaims(sussF.prepare_token);
  assert.deepStrictEqual([claimsF.map_id, claimsF.match_mode, claimsF.group_mode], [7, 3, 1],
    'room token agrees with suss');

  await matchmaker.stopService();
  console.log('training-entry.test.js: ALL PASS');
  console.log('  instantKick=1 avgWait=0 csControlWaits=1 emptyMaps=7 staleGroup=7/23/5 duoGroupMode=1 partyOneMatch=1 room=7/23/3');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

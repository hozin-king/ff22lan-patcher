'use strict';

/**
 * Test for the shared match-handoff repair (all modes). Run AFTER
 * applying the overlay onto a copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/match-handoff.test.js
 *
 * Roots covered (Kas: "semua mode tidak work"):
 *   - START retries overwrote joinedAt, pushing the solo timeout back
 *     forever -> no match ever formed for 1 real player + bots.
 *   - suss server_addr derived from env/UDP-probe host instead of the
 *     address the client already reached us on (ctx.localAddress).
 *   - formMatch skipped players whose presence key expired (after
 *     claiming them off the queue) and players missing from the repo.
 *   - solo CS queue hardcoded group_mode 0 (token/suss disagreement);
 *     dummy teammates must never be queued by group start.
 *
 * Embedded bus + mock ctx; the matchmaker service runs with a short
 * timeout/tick. Handoff asserted at the gw.push suss, where the lobby's
 * responsibility ends (match-server UDP join is not exercised).
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
process.env.MM_TIMEOUT_MS = '300';
process.env.MM_TICK_MS = '50';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
delete process.env.MATCH_PUBLIC_HOST;
delete process.env.SERVER_PUBLIC_HOST;
delete process.env.PUBLIC_IP;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-match-handoff-'));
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
  const sussFor = (uid) => {
    const hits = pushes.filter((p) => Number(p.target_account_id) === Number(uid)
      && p.protocol === 3 && p.cmd === 5); // MATCHMAKING / MATCHMAKINGSUSS_NTF
    if (!hits.length) return null;
    const T = lookup('MatchmakingSussNtf');
    return T.toObject(T.decode(hits[hits.length - 1].content),
      { longs: Number, enums: Number, defaults: true });
  };

  const matchmaker = require('../src/tcp/matchmaker');
  const mmStart = require('../src/tcp/handlers/MatchmakingStart').handler;
  matchmaker.startService();

  // --- 1. Solo CS: retry preserves joinedAt, timeout forms, host addr -----
  const accA = makeAccount(10000301);
  const ctxA = { account: accA, logger, localAddress: '192.168.1.50', ret: 0 };
  const req = { map_ids: [1], game_mode: 15, match_mode: 1 };
  mmStart(req, ctxA);
  await sleep(80);
  const q1 = JSON.parse(await bus.hget('mmqueue', String(accA.uid)));
  assert.ok(q1 && q1.joinedAt, 'queued');
  assert.strictEqual(q1.mode.host, '192.168.1.50', 'reachable host stamped on queue mode');
  assert.strictEqual(q1.mode.group_mode, 3, 'solo CS group_mode squad, not 0');
  await sleep(120);
  mmStart(req, ctxA); // client retry while searching
  await sleep(80);
  const q2raw = await bus.hget('mmqueue', String(accA.uid));
  if (q2raw) {
    assert.strictEqual(JSON.parse(q2raw).joinedAt, q1.joinedAt,
      'START retry does not push joinedAt back');
  }
  // No presence key set for accA: formMatch must push anyway.
  let suss = null;
  for (let i = 0; i < 40 && !suss; i += 1) { await sleep(100); suss = sussFor(accA.uid); }
  assert.ok(suss, 'solo CS match formed after timeout and suss pushed (presence miss tolerated)');
  assert.strictEqual(suss.server_addr, '192.168.1.50:10100', 'suss addr = reachable host');
  assert.strictEqual(suss.game_mode, 15);
  assert.strictEqual(suss.group_mode, 3);
  const claims = tokenClaims(suss.prepare_token);
  assert.strictEqual(claims.game_mode, 15);
  assert.strictEqual(claims.group_mode, 3, 'token group_mode agrees with suss');
  assert.strictEqual(claims.aid, accA.uid);
  assert.ok(!(await bus.hget('mmqueue', String(accA.uid))), 'claimed off queue');

  // --- 2. Solo BR + Training + TDM form too (all modes) -------------------
  for (const [uid, mode, map] of [[10000302, 1, 1], [10000303, 23, 7], [10000304, 24, 1], [10000305, 43, 11]]) {
    const acc = makeAccount(uid);
    mmStart({ map_ids: [map], game_mode: mode, match_mode: 1 },
      { account: acc, logger, localAddress: '192.168.1.50', ret: 0 });
    let s = null;
    for (let i = 0; i < 40 && !s; i += 1) { await sleep(100); s = sussFor(uid); }
    assert.ok(s, `mode ${mode} match formed`);
    assert.strictEqual(s.game_mode, mode);
    assert.strictEqual(s.map_id, map);
    assert.strictEqual(s.server_addr, '192.168.1.50:10100');
  }

  // --- 3. Group start with dummy teammate: only real queued ---------------
  const groups = require('../src/tcp/groups');
  const dummy = require('../src/handlers/_dummy');
  const accC = makeAccount(10000306, 'Kapten');
  const grp = await groups.create(accC, { group_mode: 3, game_mode: 15, map_ids: [1] });
  const dummyMate = dummy.dummyAccounts('ID')[0];
  await groups.accept(dummyMate, { group_id: grp.id, available_maps: [1] });
  const groupStart = require('../src/tcp/handlers/MatchmakingGroupStart').handler;
  await groupStart({ group_id: grp.id, map_ids: [1], game_mode: 15, match_mode: 1, group_mode: 3 },
    { account: accC, logger, localAddress: '192.168.1.50', ret: 0 });
  await sleep(80);
  assert.ok(await bus.hget('mmqueue', String(accC.uid)), 'real captain queued');
  assert.ok(!(await bus.hget('mmqueue', String(dummyMate.uid))), 'dummy teammate NOT queued');
  let sC = null;
  for (let i = 0; i < 40 && !sC; i += 1) { await sleep(100); sC = sussFor(accC.uid); }
  assert.ok(sC, 'group CS match formed for real captain');
  assert.strictEqual(sC.server_addr, '192.168.1.50:10100');

  await matchmaker.stopService();
  console.log('match-handoff.test.js: ALL PASS');
  console.log(`  soloCS addr=${suss.server_addr} modes=15,1,23,24,43 groupDummySkipped=1`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

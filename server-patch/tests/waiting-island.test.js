'use strict';

/**
 * Waiting-island handoff test. Run AFTER applying the overlay onto a
 * copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/waiting-island.test.js
 *
 * Roots covered (Kas: waiting island kosong, countdown 00:30 diam,
 * ALIVE 0):
 *   - a queue mode without match_mode used to mint suss match_mode=1
 *     against token match_mode=0; normalizeMode now defaults once, so
 *     queue/suss/token agree (room 3 / Training 5 / CS Ranked 6 kept);
 *   - every BR handoff (matchmaker + custom room) logs one explicit
 *     [waiting-island] line with phase/match/uid/mode/team/address and
 *     never the token/secret, joinable against the match server's
 *     join/countdown/alive logs.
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-waiting-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');
const fullLogFile = path.join(tmpDir, 'ff22-full.log');
process.env.FF22_FULL_LOG_FILE = fullLogFile;

const { getBus } = require('../src/bus/instance');
const { lookup } = require('../src/protocol/protos');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeAccount(uid, nickname = 'KasReal') {
  return {
    uid, account_id: uid, nickname, region: 'ID', level: 30, exp: 0,
    ranking_points: 2900,
    selected_items: { avatar_id: 101000001, banner_id: 901000036, head_pic: 902000011, clothes: [], slots: [], shows: [] },
    profile: { profiles: [{ avatar_id: 101000001, is_selected: true, clothes: [], equiped_skills: [] }] }
  };
}
function tokenClaims(token) {
  const seg = String(token).split('.')[1];
  return JSON.parse(Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
}

(async () => {
  const matchmaker = require('../src/tcp/matchmaker');

  // --- normalizeMode: one default, special triples preserved -----------
  assert.strictEqual(matchmaker.normalizeMode({ game_mode: 1 }).match_mode, 1,
    'BR missing match_mode defaults to 1');
  assert.strictEqual(matchmaker.normalizeMode({ game_mode: 1, match_mode: 0 }).match_mode, 1);
  assert.strictEqual(matchmaker.normalizeMode({ game_mode: 1, match_mode: 2 }).match_mode, 2,
    'BR-Ranked preserved');
  assert.strictEqual(matchmaker.normalizeMode({ game_mode: 1, match_mode: 3 }).match_mode, 3,
    'custom room preserved');
  assert.deepStrictEqual(
    (({ map_id, game_mode, match_mode }) => [map_id, game_mode, match_mode])(
      matchmaker.normalizeMode({ game_mode: 23 })),
    [7, 23, 5], 'Training triple preserved');
  assert.deepStrictEqual(
    (({ map_id, game_mode, match_mode }) => [map_id, game_mode, match_mode])(
      matchmaker.normalizeMode({ match_mode: 6 })),
    [1, 15, 6], 'CS Ranked triple preserved');

  // --- Matchmaker handoff without match_mode: suss == token ------------
  const bus = getBus();
  assert.ok(bus, 'embedded bus present');
  const pushes = [];
  const origPublish = bus.publishPS.bind(bus);
  bus.publishPS = async (type, payloadType, obj) => {
    if (type === 'gw.push') pushes.push(obj);
    return origPublish(type, payloadType, obj);
  };
  const Suss = lookup('MatchmakingSussNtf');
  matchmaker.startService();
  const acc = makeAccount(10000501, 'WaitingSolo');
  await bus.hset('mmhost', String(acc.uid), '127.0.0.1');
  // Deliberately no match_mode: the old suss/token disagreement case.
  await matchmaker.enqueue(acc, null,
    { map_ids: [1], game_mode: 1, group_mode: 0, host: '127.0.0.1' });
  let suss = null;
  for (let i = 0; i < 50 && !suss; i += 1) {
    const hits = pushes.filter((p) => Number(p.target_account_id) === acc.uid
      && p.protocol === 3 && p.cmd === 5);
    if (hits.length) {
      suss = Suss.toObject(Suss.decode(hits[hits.length - 1].content),
        { longs: Number, enums: Number, bytes: Buffer, defaults: true });
    } else await sleep(100);
  }
  assert.ok(suss, 'BR match formed without match_mode');
  assert.deepStrictEqual(
    [suss.map_id, suss.game_mode, suss.match_mode, suss.group_mode],
    [1, 1, 1, 0], 'suss triple defaulted once');
  const claims = tokenClaims(suss.prepare_token);
  assert.deepStrictEqual(
    [claims.map_id, claims.game_mode, claims.match_mode, claims.group_mode],
    [1, 1, 1, 0], 'token agrees with suss (was match_mode=0)');
  assert.strictEqual(claims.mid, suss.match_id);
  await matchmaker.stopService();

  // --- Custom-room BR handoff: same explicit log, room triple kept -----
  const rooms = require('../src/tcp/rooms');
  const roomops = require('../src/tcp/_roomops');
  const roomPushes = [];
  const origPush = rooms.pushToAccount;
  rooms.pushToAccount = (uid, cmd, type, obj) => roomPushes.push({ uid, cmd, type, obj });
  try {
    roomops.pushSuss(makeAccount(10000502, 'RoomBR'),
      { id: 77, map_id: 1, game_mode: 1, group_mode: 1 },
      424242, '127.0.0.1:10100', { account_id: 10000502, group_id: 2 });
  } finally {
    rooms.pushToAccount = origPush;
  }
  assert.strictEqual(roomPushes.length, 1, 'room suss pushed');
  const roomSuss = roomPushes[0].obj;
  assert.deepStrictEqual(
    [roomSuss.map_id, roomSuss.game_mode, roomSuss.match_mode, roomSuss.group_mode],
    [1, 1, 3, 1], 'room BR suss triple/group preserved');
  const roomClaims = tokenClaims(roomSuss.prepare_token);
  assert.deepStrictEqual(
    [roomClaims.map_id, roomClaims.game_mode, roomClaims.match_mode,
     roomClaims.group_mode, roomClaims.team],
    [1, 1, 3, 1, 2], 'room token agrees with suss');

  // --- Full log: explicit waiting-island lines, no token/secret --------
  const log = fs.readFileSync(fullLogFile, 'utf8');
  assert(log.includes('waiting-island handoff phase=waiting-join'),
    'matchmaker waiting-island handoff logged');
  assert(log.includes(`match=${suss.match_id}`) && log.includes(`uid=${acc.uid}`),
    'handoff log carries match+uid');
  assert(log.includes('countdownSec=30') && log.includes('alive=pending-join'),
    'handoff log carries countdown/alive state');
  assert(log.includes('waiting-island room-handoff phase=waiting-join room=77'),
    'room waiting-island handoff logged');
  assert(!/eyJ[A-Za-z0-9_-]{8,}\./.test(log), 'no JWT in full log');
  assert(!/prepare_token=[^<\s]/.test(log) && !/secret=[0-9a-f]{16,}/.test(log),
    'no token/secret values in full log');

  console.log('waiting-island.test.js: ALL PASS');
  console.log(`  match=${suss.match_id} suss/token match_mode=1 room=77/424242 logLines=waiting-island x2`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

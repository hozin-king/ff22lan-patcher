'use strict';

/**
 * Test for the random-map draw. Run AFTER applying the overlay onto a
 * copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/random-map.test.js
 *
 * Covered:
 *   - unit: pickMatchMap draws from choice ∩ downloaded ∩ supported;
 *     BR supported is Bermuda (map 1) only until FF22_SUPPORTED_MAPS
 *     names a map with proven match-server nav, so a picked+downloaded
 *     unsupported map is excluded and reported, never forced; an
 *     empty draw falls back to Bermuda; mode-bound maps (Training 7,
 *     Lone Wolf 11) are not pulled into that fallback by a member
 *     record whose available_maps defaults to [1].
 *   - integration: MatchmakingStart / MatchmakingGroupStart /
 *     GroupOps START preserve the full map_ids choice and the
 *     members' available_maps in the queue (party = intersection,
 *     stamped identically so the party cannot split), and the suss +
 *     prepare_token carry the one drawn map.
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
delete process.env.FF22_SUPPORTED_MAPS;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-random-map-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const { getBus } = require('../src/bus/instance');
const { lookup } = require('../src/protocol/protos');
const logger = { info() {}, warn() {}, error() {} };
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
  const pick = matchmaker.pickMatchMap;
  const entry = (mapIds, available, gameMode = 1) => ({
    mode: { map_ids: mapIds, available_maps: available, game_mode: gameMode, match_mode: 1 }
  });

  // --- 1. Unit: honest supported set (Bermuda nav only) ----------------
  assert.deepStrictEqual(matchmaker.sanitizeMapIds([2, '1', 2, 0, -3, 'x']), [2, 1]);
  let p = pick(entry([1, 2], [1, 2]).mode, [entry([1, 2], [1, 2])], () => 0.99);
  assert.strictEqual(p.map_id, 1, 'unsupported map 2 never drawn');
  assert.deepStrictEqual(p.candidates, [1]);
  assert.deepStrictEqual(p.unsupported, [2], 'picked+downloaded but unsupported is reported');
  assert.strictEqual(p.fallback, false);

  p = pick(entry([2, 3], [2, 3]).mode, [entry([2, 3], [2, 3])]);
  assert.strictEqual(p.map_id, 1, 'only-unsupported choice falls back to Bermuda');
  assert.strictEqual(p.fallback, true);
  assert.deepStrictEqual(p.unsupported, [2, 3]);

  p = pick(entry([1, 2], [2]).mode, [entry([1, 2], [2])]);
  assert.strictEqual(p.map_id, 1, 'Bermuda not downloaded + map 2 unsupported -> fallback');
  assert.strictEqual(p.fallback, true);

  p = pick({ map_ids: [], available_maps: [], game_mode: 1, match_mode: 1 }, []);
  assert.strictEqual(p.map_id, 1, 'empty choice defaults to Bermuda');
  assert.strictEqual(p.fallback, false);

  // --- 2. Unit: proven extra maps join the draw (FF22_SUPPORTED_MAPS) --
  process.env.FF22_SUPPORTED_MAPS = '2,3';
  const draws = [0, 0.5, 0.99].map((r) => pick(
    entry([3, 1, 2], [1, 2, 3]).mode, [entry([3, 1, 2], [1, 2, 3])], () => r).map_id);
  assert.deepStrictEqual(draws, [3, 1, 2], 'draw actually varies over choice ∩ downloaded ∩ supported');
  p = pick(entry([1, 2], [1]).mode, [entry([1, 2], [1])], () => 0.99);
  assert.strictEqual(p.map_id, 1, 'supported but not downloaded is not drawn');
  // Intersection across entries: guest has only Bermuda downloaded.
  p = pick(entry([1, 2], [1, 2]).mode,
    [entry([1, 2], [1, 2]), entry([2, 1], [1])], () => 0.99);
  assert.deepStrictEqual(p.candidates, [1], 'party intersection restricts the draw');
  assert.strictEqual(p.map_id, 1);
  // Unknown downloaded (client sent none) restricts nothing.
  p = pick(entry([2], []).mode, [entry([2], [])], () => 0);
  assert.strictEqual(p.map_id, 2, 'unknown available_maps is not "downloaded nothing"');
  delete process.env.FF22_SUPPORTED_MAPS;

  // --- 3. Unit: mode-bound maps survive available_maps=[1] records -----
  p = pick({ map_ids: [1], available_maps: [1], game_mode: 23, match_mode: 5 },
    [{ mode: { map_ids: [1], available_maps: [1], game_mode: 23, match_mode: 5 } }]);
  assert.strictEqual(p.map_id, 7, 'Training stays map 7');
  assert.strictEqual(p.fallback, false);
  p = pick(entry([11], [1], 43).mode, [entry([11], [1], 43)]);
  assert.strictEqual(p.map_id, 11, 'Lone Wolf stays map 11');
  p = pick(entry([2], [2], 15).mode, [entry([2], [2], 15)]);
  assert.strictEqual(p.map_id, 1, 'CS choice without proven support falls back to catalogue map 1');
  assert.deepStrictEqual(p.unsupported, [2]);
  p = pick(entry([8], [1], 37).mode, [entry([8], [1], 37)]);
  assert.strictEqual(p.map_id, 8, 'unknown non-BR mode keeps the client map (no invented restriction)');
  assert.strictEqual(p.supported, null);

  // --- 4. Integration: queue preservation + drawn map in suss/token ----
  const bus = getBus();
  assert.ok(bus, 'embedded bus present');
  const pushes = [];
  const origPublish = bus.publishPS.bind(bus);
  bus.publishPS = async (type, payloadType, obj) => {
    if (type === 'gw.push') pushes.push(obj);
    return origPublish(type, payloadType, obj);
  };
  const Suss = lookup('MatchmakingSussNtf');
  const sussFor = (uid) => {
    const hits = pushes.filter((x) => Number(x.target_account_id) === Number(uid)
      && x.protocol === 3 && x.cmd === 5);
    if (!hits.length) return null;
    return Suss.toObject(Suss.decode(hits[hits.length - 1].content),
      { longs: Number, enums: Number, bytes: Buffer, defaults: true });
  };
  const waitSuss = async (uid) => {
    for (let i = 0; i < 50; i += 1) {
      const s = sussFor(uid);
      if (s) return s;
      await sleep(100);
    }
    return null;
  };
  const ctxFor = (account) => ({ account, logger, localAddress: '127.0.0.1', ret: 0 });

  const groups = require('../src/tcp/groups');
  const mmStart = require('../src/tcp/handlers/MatchmakingStart').handler;
  const groupStart = require('../src/tcp/handlers/MatchmakingGroupStart').handler;
  const { EGroup } = require('../src/tcp/protocol');
  const groupOpsStart = require('../src/tcp/handlers/GroupOps')
    .find((h) => h.subcmd === EGroup.START).handler;

  // Solo: multi choice + downloaded maps in the request itself.
  const accSolo = makeAccount(10000501, 'SoloMaps');
  const ntfSolo = await mmStart(
    { map_ids: [2, 1], available_maps: [1, 2], game_mode: 1, match_mode: 1, group_mode: 0 },
    ctxFor(accSolo));
  assert.deepStrictEqual(ntfSolo.map_ids, [2, 1], 'START_NTF keeps the full choice');

  // Party via MatchmakingGroupStart: guest downloaded Bermuda only.
  const accHost = makeAccount(10000502, 'HostMaps');
  const accGuest = makeAccount(10000503, 'GuestMaps');
  const grp = await groups.create(accHost,
    { group_mode: 3, game_mode: 1, match_mode: 2, map_ids: [2, 1], available_maps: [1, 2] });
  await groups.accept(accGuest, { group_id: grp.id, available_maps: [1] });
  const ntfParty = await groupStart(
    { group_id: grp.id, map_ids: [2, 1], game_mode: 1, match_mode: 2, group_mode: 3 },
    ctxFor(accHost));
  assert.deepStrictEqual(ntfParty.map_ids, [2, 1], 'group START_NTF keeps the full choice');

  // Party via GroupOps START: choice + downloads only in group record.
  const accHost2 = makeAccount(10000504, 'HostMaps2');
  const accGuest2 = makeAccount(10000505, 'GuestMaps2');
  const grp2 = await groups.create(accHost2,
    { group_mode: 3, game_mode: 1, match_mode: 1, map_ids: [3, 1], available_maps: [1, 3] });
  await groups.accept(accGuest2, { group_id: grp2.id, available_maps: [1, 3] });
  await groupOpsStart({ group_id: grp2.id }, ctxFor(accHost2));

  await sleep(150); // enqueue writes are fire-and-forget
  const queued = await bus.hgetall('mmqueue');
  const qMode = (uid) => JSON.parse(queued[String(uid)]).mode;
  assert.deepStrictEqual(qMode(accSolo.uid).map_ids, [2, 1], 'queue keeps solo choice');
  assert.deepStrictEqual(qMode(accSolo.uid).available_maps, [1, 2], 'queue keeps solo downloads');
  for (const uid of [accHost.uid, accGuest.uid]) {
    assert.deepStrictEqual(qMode(uid).map_ids, [2, 1], 'queue keeps party choice');
    assert.deepStrictEqual(qMode(uid).available_maps, [1],
      'party available_maps is the member intersection, identical on both entries');
  }
  assert.deepStrictEqual(qMode(accGuest.uid).own_available_maps, [1]);
  assert.deepStrictEqual(qMode(accHost.uid).own_available_maps, [1, 2]);
  assert.deepStrictEqual(qMode(accHost2.uid).map_ids, [3, 1], 'GroupOps queue keeps group choice');
  assert.deepStrictEqual(qMode(accGuest2.uid).available_maps, [1, 3]);

  matchmaker.startService();
  const [sSolo, sHost, sGuest, sHost2, sGuest2] = await Promise.all(
    [accSolo, accHost, accGuest, accHost2, accGuest2].map((a) => waitSuss(a.uid)));
  assert.ok(sSolo && sHost && sGuest && sHost2 && sGuest2, 'all matches formed');
  for (const s of [sSolo, sHost, sGuest, sHost2, sGuest2]) {
    assert.strictEqual(s.map_id, 1, 'drawn map is Bermuda (only proven BR nav)');
    assert.strictEqual(tokenClaims(s.prepare_token).map_id, 1, 'token agrees with suss');
  }
  assert.strictEqual(sHost.match_id, sGuest.match_id, 'party formed ONE match');
  assert.strictEqual(sHost2.match_id, sGuest2.match_id, 'GroupOps party formed ONE match');
  assert.notStrictEqual(sSolo.match_id, sHost.match_id);

  // --- 5. Integration: unsupported-only solo falls back, still plays ---
  const accFallback = makeAccount(10000506, 'FallbackMaps');
  await mmStart(
    { map_ids: [2], available_maps: [2], game_mode: 1, match_mode: 1, group_mode: 0 },
    ctxFor(accFallback));
  const sFallback = await waitSuss(accFallback.uid);
  assert.ok(sFallback, 'fallback match formed');
  assert.strictEqual(sFallback.map_id, 1, 'unsupported-only choice plays Bermuda, not map 2');
  assert.strictEqual(tokenClaims(sFallback.prepare_token).map_id, 1);

  // --- 6. Integration: proven extra map is really drawn ---------------
  process.env.FF22_SUPPORTED_MAPS = '2';
  const realRandom = Math.random;
  Math.random = () => 0.99; // draw the last candidate
  try {
    const accDraw = makeAccount(10000507, 'DrawMaps');
    await mmStart(
      { map_ids: [1, 2], available_maps: [1, 2], game_mode: 1, match_mode: 1, group_mode: 0 },
      ctxFor(accDraw));
    const sDraw = await waitSuss(accDraw.uid);
    assert.ok(sDraw, 'draw match formed');
    assert.strictEqual(sDraw.map_id, 2, 'FF22_SUPPORTED_MAPS map joins and wins the draw');
    assert.strictEqual(tokenClaims(sDraw.prepare_token).map_id, 2, 'token carries drawn map');
  } finally {
    Math.random = realRandom;
    delete process.env.FF22_SUPPORTED_MAPS;
  }

  // --- 7. Integration: Training/Lone Wolf not pulled to Bermuda -------
  const accTrain = makeAccount(10000508, 'TrainMaps');
  await mmStart(
    { map_ids: [], available_maps: [1], game_mode: 23, match_mode: 5, group_mode: 0 },
    ctxFor(accTrain));
  const sTrain = await waitSuss(accTrain.uid);
  assert.ok(sTrain && sTrain.map_id === 7, 'Training suss is map 7');
  const accWolf = makeAccount(10000509, 'WolfMaps');
  await mmStart(
    { map_ids: [11], available_maps: [1], game_mode: 43, match_mode: 1, group_mode: 0 },
    ctxFor(accWolf));
  const sWolf = await waitSuss(accWolf.uid);
  assert.ok(sWolf && sWolf.map_id === 11, 'Lone Wolf suss is map 11');

  await matchmaker.stopService();
  console.log('random-map.test.js: ALL PASS');
  console.log('  unit=draw/unsupported/fallback/env/intersection/mode-bound '
    + 'queue=solo+party+groupops suss/token=bermuda fallback=1 draw=2 training=7 wolf=11');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

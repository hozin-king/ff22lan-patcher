'use strict';

/**
 * Test for the BR / BR-Ranked reconnect handoff repair. Run AFTER
 * applying the overlay onto a copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/br-handoff.test.js
 *
 * Roots covered (Kas: "BR/BR-Ranked reconnect tidak bisa main"):
 *   - prepare_token TTL was 600s while the Go match server enforces
 *     exp; a BR match runs past 10 minutes, so a mid-match reconnect
 *     was rejected at cmd 440. TTL now has a 4h floor.
 *   - suss server_addr came from entries[0] (captain's socket host)
 *     for the whole match: a guest in a host-captain party got
 *     127.0.0.1 and depended on the guest UDP relay for join and
 *     every reconnect. Each player now gets their own host address
 *     (gateway mmhost stamp; queue stamp as fallback).
 *   - BR casual (match_mode 1) and BR-Ranked (match_mode 2) token and
 *     suss agree on map/game/match/group mode.
 *
 * Embedded bus + mock ctx; handoff asserted at the gw.push suss.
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-br-handoff-'));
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
    const hits = pushes.filter((p) => Number(p.target_account_id) === Number(uid)
      && p.protocol === 3 && p.cmd === 5);
    if (!hits.length) return null;
    const last = hits[hits.length - 1];
    return Suss.toObject(Suss.decode(last.content),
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

  const matchmaker = require('../src/tcp/matchmaker');
  matchmaker.startService();
  const mmStart = require('../src/tcp/handlers/MatchmakingStart').handler;

  // --- 1. Solo BR-Ranked (match_mode 2, squad group_mode 3), guest host ---
  const accRanked = makeAccount(10000401, 'RankedSolo');
  await bus.hset('mmhost', String(accRanked.uid), '192.168.1.50');
  mmStart({ map_ids: [1], game_mode: 1, match_mode: 2, group_mode: 3 },
    { account: accRanked, logger, localAddress: '192.168.1.50', ret: 0 });
  const sRanked = await waitSuss(accRanked.uid);
  assert.ok(sRanked, 'BR-Ranked match formed');
  assert.deepStrictEqual(
    [sRanked.map_id, sRanked.game_mode, sRanked.match_mode, sRanked.group_mode],
    [1, 1, 2, 3], 'BR-Ranked suss triple');
  assert.strictEqual(sRanked.server_addr, '192.168.1.50:10100');
  const cRanked = tokenClaims(sRanked.prepare_token);
  assert.deepStrictEqual(
    [cRanked.map_id, cRanked.game_mode, cRanked.match_mode, cRanked.group_mode],
    [1, 1, 2, 3], 'BR-Ranked token agrees with suss');
  assert.strictEqual(cRanked.mid, sRanked.match_id);
  assert.ok(cRanked.exp - cRanked.iat >= 4 * 3600,
    `token TTL ${cRanked.exp - cRanked.iat}s covers a full BR match + reconnect`);

  // --- 2. Solo BR casual (match_mode 1, solo group_mode 0), host phone ---
  const accCasual = makeAccount(10000402, 'CasualSolo');
  await bus.hset('mmhost', String(accCasual.uid), '127.0.0.1');
  mmStart({ map_ids: [1], game_mode: 1, match_mode: 1, group_mode: 0 },
    { account: accCasual, logger, localAddress: '127.0.0.1', ret: 0 });
  const sCasual = await waitSuss(accCasual.uid);
  assert.ok(sCasual, 'BR casual match formed');
  assert.deepStrictEqual(
    [sCasual.map_id, sCasual.game_mode, sCasual.match_mode, sCasual.group_mode],
    [1, 1, 1, 0], 'BR casual suss triple');
  assert.strictEqual(sCasual.server_addr, '127.0.0.1:10100');
  assert.ok(tokenClaims(sCasual.prepare_token).exp
    - tokenClaims(sCasual.prepare_token).iat >= 4 * 3600, 'casual token TTL floor');

  // --- 3. Host captain + guest member BR-Ranked party ---------------------
  // Captain reached us on 127.0.0.1, guest on the host LAN IP. The old
  // handoff gave BOTH the captain's 127.0.0.1 (guest via UDP relay).
  const groups = require('../src/tcp/groups');
  const accHost = makeAccount(10000403, 'HostKapten');
  const accGuest = makeAccount(10000404, 'GuestMember');
  await bus.hset('mmhost', String(accHost.uid), '127.0.0.1');
  await bus.hset('mmhost', String(accGuest.uid), '192.168.1.50');
  const grp = await groups.create(accHost, { group_mode: 3, game_mode: 1, map_ids: [1] });
  await groups.accept(accGuest, { group_id: grp.id, available_maps: [1] });
  const groupStart = require('../src/tcp/handlers/MatchmakingGroupStart').handler;
  await groupStart(
    { group_id: grp.id, map_ids: [1], game_mode: 1, match_mode: 2, group_mode: 3 },
    { account: accHost, logger, localAddress: '127.0.0.1', ret: 0 });
  const [sHost, sGuest] = [await waitSuss(accHost.uid), await waitSuss(accGuest.uid)];
  assert.ok(sHost && sGuest, 'party BR-Ranked both handed off');
  assert.strictEqual(sHost.match_id, sGuest.match_id, 'party formed ONE match');
  assert.strictEqual(sHost.server_addr, '127.0.0.1:10100', 'host gets loopback');
  assert.strictEqual(sGuest.server_addr, '192.168.1.50:10100',
    'guest gets host LAN address, not captain loopback/relay');
  assert.strictEqual(tokenClaims(sHost.prepare_token).team,
    tokenClaims(sGuest.prepare_token).team, 'party shares one BR team');
  assert.ok(tokenClaims(sGuest.prepare_token).team > 0, 'party team assigned');
  for (const s of [sHost, sGuest]) {
    assert.deepStrictEqual([s.game_mode, s.match_mode, s.group_mode], [1, 2, 3]);
  }

  await matchmaker.stopService();
  console.log('br-handoff.test.js: ALL PASS');
  console.log(`  ranked=${sRanked.server_addr} casual=${sCasual.server_addr} `
    + `party host=${sHost.server_addr} guest=${sGuest.server_addr} `
    + `tokenTTL=${cRanked.exp - cRanked.iat}s`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

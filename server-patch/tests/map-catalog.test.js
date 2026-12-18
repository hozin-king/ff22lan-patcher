'use strict';

/**
 * Smoke/unit test for the downloaded-map catalogue overlay. Run AFTER
 * applying the overlay onto a copy of the server tree:
 *
 *   node tests/map-catalog.test.js
 *
 * Mock ctx only; no account, no network. Covers: BR map ids proven
 * from the 1.70 client config (mode_id=1 rows), display-name honesty,
 * available_maps normalisation/intersection, FF22_BR_MAPS switches,
 * GameOpeningInfo per-map BR entries, and protobuf round-trip.
 */

const assert = require('assert');

const { lookup } = require('../src/protocol/protos');
const catalog = require('../src/tcp/_mapcatalog');
const gameOpening = require('../src/tcp/handlers/GameOpeningInfo');

const logger = { info() {}, warn() {}, error() {} };
const ctx = { account: { uid: 10000001 }, logger, localAddress: '127.0.0.1' };

function roundTrip(typeName, obj) {
  const T = lookup(typeName);
  assert(T, `proto type ${typeName} must resolve`);
  const buf = Buffer.from(T.encode(T.fromObject(obj)).finish());
  return T.toObject(T.decode(buf), { defaults: true });
}

function catalogue() {
  return gameOpening.handler({ region: 'ID', language: 'en' }, ctx)
    .opening_info_list.gameOpeningInfos;
}

(() => {
  // --- Proven BR ids: mode_id=1 + is_open rows of the client config ---
  assert.deepStrictEqual(catalog.BR_MAPS.map((m) => m.mapId), [1, 3, 4, 5, 14, 21]);
  assert.deepStrictEqual(catalog.BR_MAPS.map((m) => m.configId),
    [1001, 3001, 4001, 5001, 14001, 21001]);
  // Display names only where MapType proves them; null elsewhere.
  assert.strictEqual(catalog.mapLabel(1), 'Bermuda');
  assert.strictEqual(catalog.mapLabel(3), 'Paradise');
  assert.strictEqual(catalog.mapLabel(4), 'Sonoran');
  assert.strictEqual(catalog.mapById(5).displayName, null);
  assert.strictEqual(catalog.mapById(14).displayName, null);
  assert.strictEqual(catalog.mapById(21).displayName, null);
  assert.strictEqual(catalog.mapLabel(5), 'NeoParadise'); // internal fallback
  // Only Bermuda is proven end-to-end; the rest stay experimental.
  assert.deepStrictEqual(
    catalog.BR_MAPS.filter((m) => m.support === 'proven').map((m) => m.mapId), [1]);
  // Map 2 (Hyakki, EMapName only) and 99 (Random) are not BR maps.
  assert.strictEqual(catalog.isBrMap(2), false);
  assert.strictEqual(catalog.isKnownMap(2), true);
  assert.strictEqual(catalog.isBrMap(99), false);
  assert.strictEqual(catalog.isBrMap(7), false); // Training

  // --- available_maps normalisation / intersection --------------------
  assert.deepStrictEqual(catalog.normalizeMapIds([3, '1', 3, 99, 0, -1, 777, 'x']), [3, 1]);
  assert.deepStrictEqual(catalog.normalizeMapIds(null), []);
  assert.deepStrictEqual(catalog.normalizeMapIds([777], { knownOnly: false }), [777]);
  assert.deepStrictEqual(catalog.brMapsFrom([21, 1, 7]).map((m) => m.mapId), [1, 21]);
  // Both members downloaded Bermuda+Paradise -> both playable.
  assert.deepStrictEqual(
    catalog.commonBrMaps([[1, 3], [3, 1, 4]]).map((m) => m.mapId), [1, 3]);
  // A member without Paradise vetoes it; no report = no veto.
  assert.deepStrictEqual(
    catalog.commonBrMaps([[1, 3], [1]]).map((m) => m.mapId), [1]);
  assert.deepStrictEqual(
    catalog.commonBrMaps([[], null]).map((m) => m.mapId), [1, 3, 4, 5, 14, 21]);

  // --- FF22_BR_MAPS switches ------------------------------------------
  assert.deepStrictEqual(catalog.advertisedBrMaps({}).map((m) => m.mapId),
    [1, 3, 4, 5, 14, 21]);
  assert.deepStrictEqual(catalog.advertisedBrMaps({ FF22_BR_MAPS: '0' }).map((m) => m.mapId), [1]);
  assert.deepStrictEqual(catalog.advertisedBrMaps({ FF22_BR_MAPS: '3' }).map((m) => m.mapId), [1, 3]);
  assert.deepStrictEqual(catalog.advertisedBrMaps({ FF22_BR_MAPS: '21,777' }).map((m) => m.mapId), [1, 21]);

  // --- GameOpeningInfo: BR entry per map, both match modes ------------
  delete process.env.FF22_BR_MAPS;
  delete process.env.FF22_LONEWOLF;
  delete process.env.FF22_CSRANKED;
  const modes = catalogue();
  const ranked = modes.filter((m) => m.game_mode === 1 && m.match_mode === 2);
  const classic = modes.filter((m) => m.game_mode === 1 && m.match_mode === 1);
  assert.deepStrictEqual(ranked.map((m) => m.map_id), [1, 3, 4, 5, 14, 21]);
  assert.deepStrictEqual(classic.map((m) => m.map_id), [1, 3, 4, 5, 14, 21]);
  assert.strictEqual(ranked[0].name, 'Bermuda');
  assert.strictEqual(ranked[1].name, 'Paradise');
  assert.strictEqual(ranked[0].is_new, false, 'proven Bermuda is not new');
  assert(ranked.slice(1).every((m) => m.is_new), 'experimental maps flagged is_new');
  assert(modes.every((m) => m.visual_map && m.match_mode_image), 'posters non-empty');
  assert.strictEqual(new Set(modes.map((m) => m.sort_id)).size, modes.length, 'sort_id unique');
  assert.strictEqual(modes.length, 16, '6 ranked + 6 classic + CS-Ranked + CS + LW + Training');
  // Non-BR entries unchanged.
  assert(modes.some((m) => m.map_id === 1 && m.game_mode === 15 && m.match_mode === 6));
  assert(modes.some((m) => m.map_id === 11 && m.game_mode === 43));
  assert(modes.some((m) => m.map_id === 7 && m.game_mode === 23 && m.match_mode === 5));

  const decoded = roundTrip('GameOpeningInfoRes',
    gameOpening.handler({ region: 'ID', language: 'en' }, ctx));
  const dModes = decoded.opening_info_list.gameOpeningInfos;
  assert.strictEqual(dModes.length, 16);
  assert.deepStrictEqual(
    dModes.filter((m) => m.game_mode === 1 && m.match_mode === 1).map((m) => m.map_id),
    [1, 3, 4, 5, 14, 21]);
  assert.strictEqual(dModes[1].name, 'Paradise', 'proto name field survives round-trip');

  // Kill switch restores Bermuda-only BR; restriction keeps 1+3.
  process.env.FF22_BR_MAPS = '0';
  const off = catalogue();
  assert.strictEqual(off.length, 6, 'BR_MAPS=0: original 6-entry catalogue');
  assert(off.filter((m) => m.game_mode === 1).every((m) => m.map_id === 1));
  process.env.FF22_BR_MAPS = '1,3';
  const restricted = catalogue();
  assert.deepStrictEqual(
    restricted.filter((m) => m.game_mode === 1 && m.match_mode === 1).map((m) => m.map_id),
    [1, 3]);
  delete process.env.FF22_BR_MAPS;

  console.log('map-catalog.test.js: ALL PASS');
  console.log(`  brMaps=${catalog.BR_MAPS.map((m) => `${m.mapId}:${catalog.mapLabel(m.mapId)}/${m.support}`).join(' ')} catalogue=${modes.length} off=${off.length}`);
})();

'use strict';

/**
 * Purgatory audit test (18 Dec 2026). Run AFTER applying the overlay
 * onto a copy of the server tree:
 *
 *   node tests/purgatory-map.test.js
 *
 * Findings this pins (see src/tcp/_mapcatalog.js for provenance):
 *   - No local file proves the 'Purgatory' label. The candidate is
 *     map 3 (Azores, config 3001, SCENE_PVP_AZORES) via the stock
 *     server manual.js shard comment + map 3 -> 3001 code, but
 *     MapType_Paradise=3001 is the proven label, so map 3 keeps it.
 *   - Match-server nav/collider/spawn/loot is proven for Bermuda
 *     (map 1) only; there is no Azores/Purgatory world in
 *     libmatchserver. Map 3 therefore stays experimental: it is
 *     selectable in the client 'Pilih Map' picker once downloaded
 *     (client-side; the default GameOpeningInfo catalogue carries
 *     one Bermuda card per BR match mode because per-map entries
 *     broke the card grid on device, 18 Dec 2026) but excluded
 *     from the random draw, reported as
 *     unsupported, and never forced — an unsupported-only choice
 *     falls back to Bermuda. It also gets no custom-room create
 *     rule, so a room cannot hand it to the match server either.
 *   - FF22_SUPPORTED_MAPS=3 is the explicit opt-in once nav data
 *     for map 3 is proven and device-tested; this test only checks
 *     that the opt-in mechanism works, not that map 3 is playable.
 */

const assert = require('assert');

delete process.env.FF22_SUPPORTED_MAPS;
delete process.env.FF22_BR_MAPS;
delete process.env.FF22_ROOM_MODES;

const catalog = require('../src/tcp/_mapcatalog');
const gameOpening = require('../src/tcp/handlers/GameOpeningInfo');
const roomCreateRule = require('../src/tcp/handlers/RoomCreateRule');
const matchmaker = require('../src/tcp/matchmaker');

const logger = { info() {}, warn() {}, error() {} };
const ctx = { account: { uid: 10000001 }, logger, localAddress: '127.0.0.1' };
const entry = (mapIds, available) => ({
  mode: { map_ids: mapIds, available_maps: available, game_mode: 1, match_mode: 1 }
});

(async () => {
  // --- Candidate identity: map 3, proven label kept, experimental -----
  const m3 = catalog.mapById(3);
  assert(m3, 'map 3 is a known BR map');
  assert.strictEqual(m3.configId, 3001);
  assert.strictEqual(m3.internalName, 'Azores');
  assert.strictEqual(m3.scene, 'SCENE_PVP_AZORES');
  assert.strictEqual(catalog.mapLabel(3), 'Paradise',
    'proven MapType label kept; Purgatory is not proven locally');
  assert.strictEqual(m3.support, 'experimental', 'map 3 nav is not proven');
  assert.deepStrictEqual(
    catalog.BR_MAPS.filter((m) => m.support === 'proven').map((m) => m.mapId), [1],
    'Bermuda remains the only proven BR map');

  // --- Default catalogue: one Bermuda card per BR match mode ---------
  // (per-map entries squeezed/clipped the client card grid on device;
  // map 3 choice rides the client picker + map_ids/available_maps.)
  const modes = gameOpening.handler({ region: 'ID', language: 'en' }, ctx)
    .opening_info_list.gameOpeningInfos;
  assert.strictEqual(modes.length, 6, 'one card per mode by default');
  for (const matchMode of [1, 2]) {
    const br = modes.filter((m) => m.game_mode === 1 && m.match_mode === matchMode);
    assert.deepStrictEqual(br.map((m) => m.map_id), [1],
      `BR match_mode ${matchMode}: single Bermuda card, no map-3 duplicate`);
  }
  // Explicit opt-in still advertises map 3, flagged experimental.
  process.env.FF22_BR_MAPS = 'all';
  try {
    const all = gameOpening.handler({ region: 'ID', language: 'en' }, ctx)
      .opening_info_list.gameOpeningInfos;
    for (const matchMode of [1, 2]) {
      const e = all.find((m) => m.game_mode === 1 && m.match_mode === matchMode && m.map_id === 3);
      assert(e, `opt-in: map 3 advertised for BR match_mode ${matchMode}`);
      assert.strictEqual(e.is_new, true, 'experimental map flagged is_new');
      assert.strictEqual(e.name, 'Paradise');
    }
  } finally {
    delete process.env.FF22_BR_MAPS;
  }

  // --- Excluded from the random draw, reported, never forced ----------
  let p = matchmaker.pickMatchMap(entry([1, 3], [1, 3]).mode,
    [entry([1, 3], [1, 3])], () => 0.99);
  assert.strictEqual(p.map_id, 1, 'map 3 never drawn without proven nav');
  assert.deepStrictEqual(p.candidates, [1]);
  assert.deepStrictEqual(p.unsupported, [3],
    'picked+downloaded map 3 is reported unsupported (formMatch logs it)');
  assert.strictEqual(p.fallback, false);

  p = matchmaker.pickMatchMap(entry([3], [3]).mode, [entry([3], [3])]);
  assert.strictEqual(p.map_id, 1, 'Purgatory-only choice falls back to Bermuda');
  assert.strictEqual(p.fallback, true);
  assert.deepStrictEqual(p.unsupported, [3]);

  assert.deepStrictEqual(matchmaker.supportedMapsForMode({ game_mode: 1 }), [1],
    'default supported BR set is Bermuda only');

  // --- No custom-room create rule hands map 3 to the match server -----
  const rules = (await roomCreateRule.handler({}, ctx)).room_create_rules;
  assert(rules.some((r) => r.game_mode === 1 && r.map_id === 1),
    'BR custom room on Bermuda is offered');
  assert(!rules.some((r) => r.game_mode === 1 && r.map_id === 3),
    'no BR custom-room rule for map 3 until its nav is proven');

  // --- Explicit opt-in mechanism (not a playability claim) ------------
  process.env.FF22_SUPPORTED_MAPS = '3';
  try {
    assert.deepStrictEqual(matchmaker.supportedMapsForMode({ game_mode: 1 }), [1, 3]);
    p = matchmaker.pickMatchMap(entry([1, 3], [1, 3]).mode,
      [entry([1, 3], [1, 3])], () => 0.99);
    assert.strictEqual(p.map_id, 3, 'opted-in map 3 joins the draw');
    assert.deepStrictEqual(p.unsupported, []);
  } finally {
    delete process.env.FF22_SUPPORTED_MAPS;
  }

  console.log('purgatory-map.test.js: ALL PASS');
  console.log('  candidate=map3/Azores/3001 label=Paradise(proven) support=experimental '
    + 'catalogue=bermuda-card-only(opt-in=all) draw=excluded+unsupported fallback=1 roomRule=none optIn=FF22_SUPPORTED_MAPS=3');
  process.exit(0); // matchmaker/bus keep redis-retry timers alive
})().catch((e) => { console.error(e); process.exit(1); });

'use strict';

/**
 * Smoke/unit test for the Lone Wolf mode overlay. Run AFTER applying the
 * overlay onto a copy of the server tree:
 *
 *   node tests/mode.test.js
 *
 * Mock ctx only; no account, no network. Exits non-zero on first failure.
 * Covers: GameOpeningInfo catalogue (+FF22_LONEWOLF=0 kill switch),
 * RoomCreateRule list, protobuf encode->decode round-trip of both
 * responses, and Fight Club round-count decoding (roomsettings).
 */

const assert = require('assert');

const { lookup } = require('../src/protocol/protos');
const gameOpening = require('../src/tcp/handlers/GameOpeningInfo');
const roomCreateRule = require('../src/tcp/handlers/RoomCreateRule');
const roomsettings = require('../src/tcp/roomsettings');

const logger = { info() {}, warn() {}, error() {} };
const ctx = { account: { uid: 10000001 }, logger, localAddress: '127.0.0.1' };

function roundTrip(typeName, obj) {
  const T = lookup(typeName);
  assert(T, `proto type ${typeName} must resolve`);
  const buf = Buffer.from(T.encode(T.fromObject(obj)).finish());
  return T.toObject(T.decode(buf), { defaults: true });
}

(async () => {
  // --- GameOpeningInfo: ONE card per mode (device screenshot 18 Dec
  // 2026: 16 per-map entries squeezed/clipped/overlapping; the client
  // does not group duplicates). Map choice/random ride map_ids +
  // available_maps, not extra catalogue entries (map-catalog.test.js).
  delete process.env.FF22_LONEWOLF;
  delete process.env.FF22_BR_MAPS;
  delete process.env.FF22_CSRANKED;
  const res = gameOpening.handler({ region: 'ID', language: 'en' }, ctx);
  const modes = res.opening_info_list.gameOpeningInfos;
  assert.strictEqual(modes.length, 6, 'catalogue has 6 entries (one card per mode)');
  const keys = modes.map((m) => `${m.map_id}/${m.game_mode}/${m.match_mode}`);
  assert.deepStrictEqual(keys, [
    '1/1/2', '1/1/1', '1/15/6', '1/15/1', '11/43/1', '7/23/5'
  ]);
  assert.deepStrictEqual(modes.map((m) => m.tips),
    ['BR-Ranked', 'BR', 'CS-Ranked', 'CS', 'Lone Wolf', 'Training']);
  assert.strictEqual(
    new Set(modes.map((m) => `${m.game_mode}/${m.match_mode}`)).size, 6,
    'no duplicate (game_mode, match_mode): no duplicate cards');
  const lw = modes[4];
  assert.strictEqual(lw.tips, 'Lone Wolf');
  assert.strictEqual(lw.player_count_limit, '1');
  assert(lw.visual_map && lw.match_mode_image, 'poster urls non-empty');
  assert.strictEqual(new Set(modes.map((m) => m.sort_id)).size, 6, 'sort_id unique');

  const decoded = roundTrip('GameOpeningInfoRes', res);
  const dModes = decoded.opening_info_list.gameOpeningInfos;
  assert.strictEqual(dModes.length, 6);
  assert.strictEqual(dModes[4].map_id, 11);
  assert.strictEqual(dModes[4].game_mode, 43);
  assert.strictEqual(dModes[4].match_mode, 1);

  // Kill switch restores the original catalogue exactly.
  process.env.FF22_LONEWOLF = '0';
  process.env.FF22_BR_MAPS = '0';
  const off = gameOpening.handler({}, ctx).opening_info_list.gameOpeningInfos;
  assert.strictEqual(off.length, 5, 'LW+BR-maps off, CS-Ranked still on');
  assert(!off.some((m) => m.game_mode === 43));
  process.env.FF22_CSRANKED = '0';
  const offBoth = gameOpening.handler({}, ctx).opening_info_list.gameOpeningInfos;
  assert.strictEqual(offBoth.length, 4, 'all kill switches: original catalogue');
  delete process.env.FF22_LONEWOLF;
  delete process.env.FF22_CSRANKED;
  delete process.env.FF22_BR_MAPS;

  // --- RoomCreateRule: CS/LW/BR/TDM/Training x Casual/League -------------
  delete process.env.FF22_ROOM_MODES;
  const rules = (await roomCreateRule.handler({}, ctx)).room_create_rules;
  assert.strictEqual(rules.length, 10, '5 modes x casual/league');
  for (const mode of [15, 43, 1, 24, 23]) {
    assert.strictEqual(rules.filter((r) => r.game_mode === mode).length, 2, `mode ${mode} casual+league`);
  }
  assert(rules.every((r) => r.spectators[0] === 2), 'default spectators=2 (Spectate works)');
  assert(rules.some((r) => r.game_mode === 23 && r.map_id === 7), 'training map7/mode23');
  assert(rules.some((r) => r.game_mode === 24 && r.map_id === 1), 'tdm map1/mode24');
  const lwRules = rules.filter((r) => r.game_mode === 43);
  assert.strictEqual(lwRules.length, 2, 'LW rule for casual + league');
  for (const r of lwRules) {
    assert.strictEqual(r.map_id, 11);
    assert.strictEqual(r.group_mode, 0);
    assert.deepStrictEqual(r.members, [2, 4]);
    assert.strictEqual(r.min_member_cnt, 2);
  }
  assert.strictEqual(rules.filter((r) => r.game_mode === 15).length, 2, 'CS rules intact');

  const dRules = roundTrip('proto.RoomCreateRuleRes', await roomCreateRule.handler({}, ctx));
  assert.strictEqual(dRules.room_create_rules.length, 10);
  assert(dRules.room_create_rules.some((r) => r.map_id === 11 && r.game_mode === 43));

  process.env.FF22_LONEWOLF = '0';
  process.env.FF22_ROOM_MODES = '0';
  const offRules = (await roomCreateRule.handler({}, ctx)).room_create_rules;
  assert.strictEqual(offRules.length, 2, 'kill switches: CS-only rules');
  delete process.env.FF22_LONEWOLF;
  delete process.env.FF22_ROOM_MODES;

  // --- Fight Club round count decoding -----------------------------------
  // room_setting2 bits 6-7 = index; TABLES.fightClubRound {1:9,2:11,3:13}.
  for (const [idx, rounds] of [[1, 9], [2, 11], [3, 13]]) {
    const s = roomsettings.decodeRoomSettings({ room_setting: 0, room_setting2: idx << 6 });
    assert.strictEqual(s.fightClubRoundCount, rounds, `fightClub idx ${idx} -> ${rounds}`);
    assert.strictEqual(s.roundCount, undefined, 'CS roundNum untouched');
  }
  const unset = roomsettings.decodeRoomSettings({ room_setting: 0, room_setting2: 0 });
  assert.strictEqual(unset.fightClubRoundCount, undefined, 'unset -> match default');

  console.log('mode.test.js: ALL PASS');
  console.log(`  catalogue=${keys.join(' ')} rules=${rules.length} lwRules=${lwRules.length}`);
})().catch((e) => { console.error(e); process.exit(1); });

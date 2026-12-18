'use strict';

/**
 * v2.20.0 device-log regressions (18 Dec 2026 full log). Run AFTER
 * applying the overlay onto a copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/v220-regressions.test.js
 *
 * Roots covered:
 *   - LoginGetBroadcast had no overlay: lobby marquee stayed the stock
 *     "SMOKEY DEV WELCOMES YOU ALL" (en/ME, 97 B); random marquee +
 *     blinking colourful name never reached the endpoint the client
 *     actually calls (GetScrollMarquee was never called in the log).
 *   - ClanInfo.misc='' -> client LitJson InvalidOperationException in
 *     ClanInfo.GetExtendTimeFromMiscellaneous on GetRandomClanList.
 *   - Selected pet 1300000119 with pet_skin_id=0/pet_skill_id=0 on
 *     every path; GetPetList skins all pet_id=0/is_selected=false and
 *     skills empty, so the client had nothing selectable.
 *   - 25 unknown reqType 'null' warnings; 10 endpoints returned an
 *     empty generic stub (resBytes=0). Overlay-owned reqTypes are now
 *     'Empty' and the 10 stubs have explicit shaped handlers.
 */

const assert = require('assert');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;

const { lookup } = require('../src/protocol/protos');
const loginGetBroadcast = require('../src/handlers/LoginGetBroadcast');
const dummy = require('../src/handlers/_dummy');
const {
  normalizePetState,
  selectedPetInfo,
  petLogFields,
  defaultPetSkinId
} = require('../src/handlers/_skillLoadout');
const getPetList = require('../src/handlers/GetPetList');
const lobbyStubs = require('../src/handlers/LobbyStubs');

function roundTrip(typeName, obj) {
  const type = lookup(typeName);
  assert.ok(type, `proto type ${typeName}`);
  const err = type.verify(obj);
  assert.strictEqual(err, null, `${typeName} verify: ${err}`);
  const bytes = type.encode(type.fromObject(obj)).finish();
  assert.ok(bytes.length > 0, `${typeName} encodes non-empty`);
  return type.toObject(type.decode(bytes), { defaults: true });
}

(async () => {
  const account = {
    uid: 976414067, account_id: 976414067, nickname: 'hozinking',
    region: 'ID', all_items_unlocked: true,
    selected_pet_id: 1300000119,
    pet_state: { selected_pet_id: 1300000119, pets: {} },
    backpack: { items: [] }
  };
  const ctx = { account, logger: { info() {}, warn() {}, error() {} } };

  // --- LoginGetBroadcast: no SMOKEY, ind/ID, random + blink name ---
  const res = await loginGetBroadcast.handler(
    { lang_name: 'ind', os: 2, android_channel: 1 }, ctx);
  const text = JSON.stringify(res);
  assert.ok(!text.includes('SMOKEY'), 'no stock SMOKEY line');
  const marquees = res.scroll_res.scrollMarquees;
  assert.ok(marquees.length >= 9, `marquee rows ${marquees.length}`);
  const langs = new Set(marquees.map((m) => m.language));
  assert.ok(langs.has('ind') && langs.has('id') && langs.has('en'),
    `marquee languages ${[...langs]}`);
  assert.ok(marquees.every((m) => m.region === 'ID'
    && m.country_code === 'ID'), 'marquee region ID, never ME');
  assert.ok(marquees.some((m) => m.content.includes('hozinking')
    || /\[FF[0-9A-F]{4}\]/.test(m.content)),
  'colourful blinking name line present');
  assert.ok(res.broadcast_res.broadcast_messages.length >= 3,
    'broadcast messages mirror marquee lines');
  assert.ok(res.broadcast_res.broadcast_messages
    .every((m) => !m.source.includes('SMOKEY')), 'broadcast no SMOKEY');
  roundTrip('LoginBroadcastRes', res);
  console.log(`broadcast ok rows=${marquees.length} `
    + `msgs=${res.broadcast_res.broadcast_messages.length}`);

  // Pre-auth (no account) still replaces the stock line.
  const anon = await loginGetBroadcast.handler({ lang_name: 'ind' }, {});
  assert.ok(!JSON.stringify(anon).includes('SMOKEY'), 'anon no SMOKEY');
  assert.ok(anon.scroll_res.scrollMarquees
    .every((m) => m.region === 'ID'), 'anon region ID');
  roundTrip('LoginBroadcastRes', anon);

  // --- Clan misc is valid JSON, region ID ---
  for (const info of dummy.dummyClanInfos(account)) {
    const parsed = JSON.parse(info.misc); // throws on '' like LitJson
    assert.strictEqual(typeof parsed, 'object', 'misc JSON object');
    assert.strictEqual(info.region, 'ID', 'clan region ID');
  }
  console.log('clan misc valid JSON ok');

  // --- Pet defaults: skin/skill non-zero on every path ---
  normalizePetState(account);
  const pet = selectedPetInfo(account);
  assert.strictEqual(pet.id, 1300000119);
  assert.strictEqual(pet.skin_id, 1310000121, 'default pet skin');
  assert.strictEqual(defaultPetSkinId(1300000119), 1310000121);
  assert.ok(pet.selected_skill_id !== 0, 'default pet skill non-zero');
  assert.ok(pet.skills.some((s) => s.skill_id === pet.selected_skill_id),
    'selected skill listed in pet skills');
  assert.strictEqual(petLogFields(account),
    `pet_id=1300000119 pet_skin_id=1310000121 `
    + `pet_skill_id=${pet.selected_skill_id}`);

  const list = getPetList.buildPetList(account);
  const selectedRow = list.pets.find((p) => p.id === 1300000119);
  assert.strictEqual(selectedRow.is_selected, true);
  assert.strictEqual(selectedRow.skin_id_proto, 1310000121);
  assert.ok(selectedRow.selected_skill_id !== 0);
  const skinRow = list.skins.find((s) => s.skin_id === 1310000121);
  assert.ok(skinRow, 'skin row present');
  assert.strictEqual(skinRow.pet_id, 1300000119, 'skin ownership pet_id');
  assert.strictEqual(skinRow.is_selected, true, 'skin is_selected');
  assert.ok(list.skins.some((s) => s.pet_id !== 0),
    'skins not all pet_id=0');
  assert.ok(list.skills.some((s) => s.pet_id === 1300000119
    && s.skill_id === pet.selected_skill_id), 'top-level skills populated');
  roundTrip('CSGetPetListRes', list);
  console.log(`pet ok skin=${pet.skin_id} skill=${pet.selected_skill_id} `
    + `skins=${list.skins.length} skills=${list.skills.length}`);

  // Explicit skin deselect survives the default.
  const deselected = {
    uid: 1, region: 'ID', selected_pet_id: 1300000119,
    pet_state: {
      selected_pet_id: 1300000119,
      pets: {
        1300000119: {
          id: 1300000119, skin_id: 0, skin_deselected: true,
          skills: [], selected_skill_id: 0
        }
      }
    }
  };
  normalizePetState(deselected);
  assert.strictEqual(selectedPetInfo(deselected).skin_id, 0,
    'explicit skin deselect respected');

  // --- 10 empty stubs: explicit shaped handlers, decodable reqType ---
  assert.strictEqual(lobbyStubs.endpoints.length, 10);
  for (const entry of lobbyStubs.endpoints) {
    assert.strictEqual(entry.reqType, 'Empty', `${entry.endpoint} reqType`);
    assert.ok(lookup(entry.reqType), 'Empty proto exists');
    const out = await entry.handler({}, ctx);
    const type = lookup(entry.resType);
    assert.ok(type, `${entry.endpoint} resType ${entry.resType}`);
    assert.strictEqual(type.verify(out), null,
      `${entry.endpoint} res verify`);
  }
  console.log('lobby stubs ok 10 endpoints');

  console.log('v220-regressions.test.js: ALL PASS');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

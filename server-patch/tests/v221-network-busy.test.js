'use strict';

/** v2.21 network-busy regressions from Kas device log 20:17 WIB.
 * Run on assembled original server + overlay:
 *   FF22_DUMMY=1 node tests/v221-network-busy.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
process.env.DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-v221-')), 'lan.db');

const { lookup } = require('../src/protocol/protos');
const loginGetBroadcast = require('../src/handlers/LoginGetBroadcast');
const getScrollMarquee = require('../src/handlers/GetScrollMarquee');
const getBackpack = require('../src/handlers/GetBackpack');
const unlockProfile = require('../src/handlers/UnlockProfile');
const getPetList = require('../src/handlers/GetPetList');
const { normalizePetState, selectedPetInfo } = require('../src/handlers/_skillLoadout');
const player = require('../src/db/player');

function roundTrip(typeName, obj) {
  const type = lookup(typeName);
  assert.ok(type, typeName);
  assert.strictEqual(type.verify(obj), null, `${typeName} verify`);
  const bytes = type.encode(type.fromObject(obj)).finish();
  assert.ok(bytes.length > 0, `${typeName} non-empty`);
  return bytes;
}

(async () => {
  const account = player.createFromLogin({
    open_id: 'lan:v221-network-busy', nickname: 'hozinking'
  });
  account.region = 'ID';
  account.all_items_unlocked = true;
  account.selected_pet_id = 1300000119;
  account.pet_state = {
    selected_pet_id: 1300000119,
    pets: {
      1300000119: {
        id: 1300000119,
        skin_id: 1310000121,
        skills: [{ skill_id: 1300000119, skill_level: 1 }],
        selected_skill_id: 1300000119
      }
    }
  };
  account.backpack = { items: [{ id: 102000008, cnt: 1 }] };
  player.save(account);
  const ctx = {
    account,
    logger: { info() {}, warn() {}, error() {} },
    savePlayer() { player.save(account); }
  };

  // Broadcast: requested language only, stock one-message broadcast_res,
  // random/blink marquee retained, no SMOKEY.
  const broadcast = await loginGetBroadcast.handler(
    { lang_name: 'ind', os: 2, android_channel: 1 }, ctx);
  const marquees = broadcast.scroll_res.scrollMarquees;
  assert.ok(marquees.length >= 3 && marquees.length <= 8,
    `marquee rows ${marquees.length}`);
  assert.ok(marquees.every((m) => m.language === 'ind'),
    'only requested ind language');
  assert.deepStrictEqual(
    marquees.map((m) => m.order_in_this_language),
    marquees.map((_, i) => i + 1), 'unique sequential order');
  assert.strictEqual(broadcast.broadcast_res.broadcast_messages.length, 1,
    'stock one broadcast message');
  assert.ok(!JSON.stringify(broadcast).includes('SMOKEY'));
  roundTrip('LoginBroadcastRes', broadcast);

  const scroll = await getScrollMarquee.handler({ lang_name: 'id' }, ctx);
  assert.ok(scroll.scrollMarquees.every((m) => m.language === 'id'),
    'scroll requested id only');
  roundTrip('CSScrollMarqueeRes', scroll);
  console.log(`broadcast ok rows=${marquees.length} lang=ind messages=1`);

  // Persisted v2.20 pet placeholder is stripped; skin stays, real
  // catalogue skill remains absent until client SelectPetSkill.
  normalizePetState(account);
  const pet = selectedPetInfo(account);
  assert.strictEqual(pet.id, 1300000119);
  assert.strictEqual(pet.skin_id, 1310000121, 'pet skin retained');
  assert.strictEqual(pet.selected_skill_id, 0, 'placeholder skill stripped');
  assert.deepStrictEqual(pet.skills, [], 'placeholder skills list stripped');
  const petList = getPetList.buildPetList(account);
  const selectedRow = petList.pets.find((p) => p.id === 1300000119);
  assert.strictEqual(selectedRow.selected_skill_id, 0);
  assert.ok(!petList.skills.some((s) => s.skill_id === 1300000119),
    'top-level placeholder skill stripped');
  roundTrip('CSGetPetListRes', petList);
  console.log('pet placeholder stripped, skin retained');

  // Blocked avatar item never reaches backpack, even persisted/unlock-all.
  const backpack = getBackpack.handler({}, ctx);
  assert.ok(!backpack.items.some((it) => Number(it.id) === 102000008),
    'blocked avatar absent from backpack');
  roundTrip('CSGetBackpackRes', backpack);
  console.log(`backpack ok items=${backpack.items.length} blocked absent`);

  // Stale client UnlockProfile for blocked avatar gets current selected
  // profile, never empty affected_profiles/resBytes=0.
  const unlock = await unlockProfile.handler(
    { avatar_id: 102000008, unlock_level: 1, use_general_debris: false }, ctx);
  assert.strictEqual(unlock.affected_profiles.length, 1,
    'blocked unlock affected profile non-empty');
  assert.notStrictEqual(unlock.affected_profiles[0].avatar_id, 102000008);
  roundTrip('CSUnlockProfileRes', unlock);
  console.log(`unlock blocked ok affected=${unlock.affected_profiles[0].avatar_id}`);

  console.log('v221-network-busy.test.js: ALL PASS');
})().catch((e) => { console.error(e); process.exit(1); });

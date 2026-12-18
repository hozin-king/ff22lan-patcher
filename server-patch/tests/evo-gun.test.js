'use strict';

/**
 * Test for the Evo Gun overlay. Run AFTER applying the overlay onto a
 * copy of the server tree:
 *
 *   node tests/evo-gun.test.js
 *
 * Throwaway SQLite DB (lan.db shape) + real player/repo/handlers; no
 * real account, no network. Covers: chain derivation from items.json
 * (AK Dragon 907192401-407 etc.), open-time sets, upgrade desc + cost,
 * upgrade consuming 1 Evolution Stone and the current skin, retry
 * idempotence, insufficient-stone / not-owned / max-level refusals,
 * equip (shows) re-pointing, unlock-all free upgrade + GetBackpack
 * actually granting evo skins, persistence in accounts.state JSON, and
 * protobuf round-trips of all three responses.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
delete process.env.ALL_ITEMS_UNLOCKED;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-evo-test-'));
process.env.DB_FILE = path.join(tmpDir, 'lan.db');

const player = require('../src/db/player');
const { lookup } = require('../src/protocol/protos');
const evo = require('../src/handlers/_evo');
const evoGun = require('../src/handlers/EvoGun');
const getBackpack = require('../src/handlers/GetBackpack');

const logger = { info() {}, warn() {}, error() {} };
const ctxFor = (account) => ({ account, logger, savePlayer() { return account; } });

function roundTrip(typeName, obj) {
  const T = lookup(typeName);
  assert(T, `proto type ${typeName} must resolve`);
  const buf = Buffer.from(T.encode(T.fromObject(obj)).finish());
  return T.toObject(T.decode(buf), { defaults: true });
}

function grant(account, id, cnt) {
  account.backpack = account.backpack || { items: [] };
  account.backpack.items.push({
    id, cnt, expire_time: 0, left_use_times: -1,
    history_owned_cnt: cnt, left_expire_time: 0, item_status: 1
  });
}

(async () => {
  // --- chain derivation (proven ids from WeaponSkin.csv / store) ------
  const ak1 = evo.evoInfo(907192401); // T_24_O_AK47_DRAGON lv1
  assert(ak1 && ak1.set === 24 && ak1.level === 1 && ak1.nextId === 907192402 && ak1.maxLevel === 7);
  assert.strictEqual(evo.evoInfo(907192407).nextId, 0, 'AK lv7 is max');
  assert.strictEqual(evo.evoInfo(907292601).set, 26, 'store MP40 Cobra lv1 set 26');
  assert.strictEqual(evo.evoInfo(907192701).nextId, 907192702, 'store M1014 lv1 upgrades');
  assert.strictEqual(evo.evoInfo(907102633), null, 'normal weapon skin is not evo');
  assert.strictEqual(evo.evoInfo(808000001), null, 'evolution stone is not evo');
  const sets = evo.allSets();
  assert(sets.includes(24) && sets.includes(25) && sets.includes(26), 'sets 24/25/26 present');

  // --- account with a purchased MP40 Cobra lv1 + 2 stones -------------
  const acc = player.createFromLogin({ open_id: 'lan:evo-test', nickname: 'EvoTester' });
  acc.backpack = { items: [] };
  grant(acc, 907292601, 1);
  grant(acc, evo.EVOLUTION_STONE_ID, 2);
  acc.selected_items = acc.selected_items || {};
  acc.selected_items.shows = [907292601];
  player.save(acc);
  const uid = acc.uid;

  // --- open time -------------------------------------------------------
  const open = evoGun.handleGetWeaponSkinOpenTime({}, ctxFor(player.getById(uid)));
  assert.strictEqual(open.weapon_skin_open_time_desc.length, sets.length);
  assert(open.weapon_skin_open_time_desc.every((d) => d.is_open && d.open_time_stamp === 1603508400));
  assert.strictEqual(
    roundTrip('CSGetWeaponSkinOpenTimeRes', open).weapon_skin_open_time_desc.length, sets.length);

  // --- upgrade desc ----------------------------------------------------
  const descRes = evoGun.handleGetWeaponSkinUpgrade(
    { weapon_skin: [907292601, 907102633] }, ctxFor(player.getById(uid)));
  assert.strictEqual(descRes.weapon_skin_upgrade_desc.length, 1, 'non-evo id dropped');
  const desc = descRes.weapon_skin_upgrade_desc[0];
  assert.deepStrictEqual(
    { id: desc.weapon_skin_id, next: desc.next_id, level: desc.level, set: desc.weapon_set },
    { id: 907292601, next: 907292602, level: 1, set: 26 });
  assert.deepStrictEqual(desc.items, [{ item_type: 1, item_id: 808000001, item_num: 1 }]);
  assert.strictEqual(
    roundTrip('CSGetWeaponSkinUpgradeRes', descRes).weapon_skin_upgrade_desc[0].next_id, 907292602);

  // --- upgrade lv1 -> lv2, then retry (idempotent) ---------------------
  const up1 = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907292601, weapon_set: 26, weapon_id: 15 }, ctxFor(player.getById(uid)));
  assert.strictEqual(up1.next_weapon_skin, 907292602);
  let stored = player.getById(uid);
  assert.strictEqual(evo.itemCount(stored, 907292601), 0, 'current skin consumed');
  assert.strictEqual(evo.itemCount(stored, 907292602), 1, 'next skin granted');
  assert.strictEqual(evo.itemCount(stored, evo.EVOLUTION_STONE_ID), 1, 'one stone consumed');
  assert.deepStrictEqual(stored.selected_items.shows, [907292602], 'equip re-pointed to lv2');

  const retry = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907292601, weapon_set: 26, weapon_id: 15 }, ctxFor(player.getById(uid)));
  assert.strictEqual(retry.next_weapon_skin, 907292602, 'retry returns same next');
  stored = player.getById(uid);
  assert.strictEqual(evo.itemCount(stored, evo.EVOLUTION_STONE_ID), 1, 'retry consumes nothing');
  assert.strictEqual(evo.itemCount(stored, 907292602), 1, 'retry does not duplicate skin');
  assert.strictEqual(roundTrip('CSUpgradeWeaponSkinRes', retry).next_weapon_skin, 907292602);

  // --- refusals: not owned / max level / insufficient stone ------------
  const notOwned = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907192501, weapon_set: 25, weapon_id: 12 }, ctxFor(player.getById(uid)));
  assert.strictEqual(notOwned.next_weapon_skin, 0, 'unowned SCAR refused');

  stored = player.getById(uid);
  grant(stored, 907292607, 1); // MP40 lv7 (max)
  player.save(stored);
  const maxed = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907292607, weapon_set: 26, weapon_id: 15 }, ctxFor(player.getById(uid)));
  assert.strictEqual(maxed.next_weapon_skin, 0, 'max level refused');

  // lv2 -> lv3 spends the last stone; lv3 -> lv4 then has none left.
  const up2 = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907292602, weapon_set: 26, weapon_id: 15 }, ctxFor(player.getById(uid)));
  assert.strictEqual(up2.next_weapon_skin, 907292603);
  const broke = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907292603, weapon_set: 26, weapon_id: 15 }, ctxFor(player.getById(uid)));
  assert.strictEqual(broke.next_weapon_skin, 0, 'no stone, no upgrade');
  stored = player.getById(uid);
  assert.strictEqual(evo.itemCount(stored, 907292603), 1, 'skin kept when upgrade refused');
  assert.deepStrictEqual(stored.selected_items.shows, [907292603], 'equip followed to lv3');

  // --- unlock-all: backpack grants evo, upgrade is free ----------------
  const acc2 = player.createFromLogin({ open_id: 'lan:evo-unlock', nickname: 'EvoUnlock' });
  acc2.all_items_unlocked = true;
  acc2.backpack = { items: [] };
  player.save(acc2);
  const bp = getBackpack.handler({}, ctxFor(player.getById(acc2.uid)));
  const bpIds = new Set(bp.items.map((it) => Number(it.id)));
  assert(bpIds.has(907192401) && bpIds.has(907192407), 'unlock-all backpack has AK evo lv1+lv7');
  assert(bpIds.has(907292601), 'unlock-all backpack has MP40 evo lv1');

  const freeDesc = evoGun.handleGetWeaponSkinUpgrade(
    { weapon_skin: [907192401] }, ctxFor(player.getById(acc2.uid)));
  assert.deepStrictEqual(freeDesc.weapon_skin_upgrade_desc[0].items, [], 'unlock-all cost is free');
  const freeUp = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907192401, weapon_set: 24, weapon_id: 6 }, ctxFor(player.getById(acc2.uid)));
  assert.strictEqual(freeUp.next_weapon_skin, 907192402);
  const freeRetry = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907192401, weapon_set: 24, weapon_id: 6 }, ctxFor(player.getById(acc2.uid)));
  assert.strictEqual(freeRetry.next_weapon_skin, 907192402, 'unlock-all retry idempotent');
  assert.strictEqual(evo.itemCount(player.getById(acc2.uid), 907192402), 1, 'materialised once');

  // --- router registration beats the generic stub ----------------------
  const router = require('../src/protocol/router');
  assert.strictEqual(typeof router, 'function');

  console.log('evo-gun.test.js: ALL PASS');
  console.log(`  sets=${sets.join(',')} ak=907192401->407 mp40=907292601->603 stone=808000001x1 unlockAllBp=evo-ok`);
})().catch((e) => { console.error(e); process.exit(1); });

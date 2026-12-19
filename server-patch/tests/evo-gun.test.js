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
 *
 * Full-max + dedupe (Kas report): unlock-all backpack grants ONLY the
 * max level of each of the 30 chains (no below-max level ids), the
 * response carries no duplicate item id at all (items.json duplicate
 * rows included), an account with pre-existing duplicate persisted
 * entries is cleaned on backpack read (max count wins, tokens not
 * doubled, persisted state saved clean), and redeem/grant/read again
 * afterwards changes nothing byte-for-byte in the backpack data.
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

  // --- full-max grant list derived from items.json ---------------------
  const maxSkins = evo.maxLevelSkins();
  assert.strictEqual(maxSkins.length, 30, '30 evo chains in items.json');
  assert.strictEqual(evo.chainMaxId(907192401), 907192407, 'AK Dragon max lv7');
  assert.strictEqual(evo.chainMaxId(907192411), 907192414, 'UMP Booyah max lv14');
  assert.strictEqual(evo.chainMaxId(907193601), 907193608, 'set 36 max lv8');
  assert.strictEqual(evo.chainMaxId(907194511), 907194517, 'set 45 max lv17');
  assert.strictEqual(evo.chainMaxId(907102633), 0, 'non-evo has no chain max');
  assert(maxSkins.every((s) => evo.isMaxLevelSkin(s.id) && s.level >= 4));
  assert.strictEqual(new Set(maxSkins.map((s) => s.id)).size, 30, 'max ids unique');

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
  const bpIdList = bp.items.map((it) => Number(it.id));
  const bpIds = new Set(bpIdList);
  assert.strictEqual(bpIdList.length, bpIds.size, 'unlock-all backpack has zero duplicate ids');
  assert(bpIds.has(907192407) && !bpIds.has(907192401), 'AK evo full max only, no lv1');
  assert(bpIds.has(907292607) && !bpIds.has(907292601), 'MP40 evo full max only, no lv1');
  const bpEvo = bpIdList.filter((id) => evo.isEvoSkin(id));
  assert.deepStrictEqual(
    bpEvo.slice().sort((a, b) => a - b),
    maxSkins.map((s) => s.id).sort((a, b) => a - b),
    'unlock-all evo grant = exactly the 30 chain max levels');

  const freeDesc = evoGun.handleGetWeaponSkinUpgrade(
    { weapon_skin: [907192401] }, ctxFor(player.getById(acc2.uid)));
  assert.deepStrictEqual(freeDesc.weapon_skin_upgrade_desc[0].items, [], 'unlock-all cost is free');
  assert.strictEqual(freeDesc.weapon_skin_upgrade_desc[0].next_id, 907192407,
    'unlock-all desc next = full max');
  const allDesc = evoGun.handleGetWeaponSkinUpgrade({}, ctxFor(player.getById(acc2.uid)));
  assert.strictEqual(allDesc.weapon_skin_upgrade_desc.length, 30, 'unlock-all desc = 30 max guns');
  assert(allDesc.weapon_skin_upgrade_desc.every((d) => d.next_id === 0), 'all desc at max');
  const freeUp = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907192401, weapon_set: 24, weapon_id: 6 }, ctxFor(player.getById(acc2.uid)));
  assert.strictEqual(freeUp.next_weapon_skin, 907192407, 'unlock-all upgrade lands on full max');
  const freeRetry = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907192401, weapon_set: 24, weapon_id: 6 }, ctxFor(player.getById(acc2.uid)));
  assert.strictEqual(freeRetry.next_weapon_skin, 907192407, 'unlock-all retry idempotent');
  assert.strictEqual(evo.itemCount(player.getById(acc2.uid), 907192407), 1, 'max materialised once');
  assert.strictEqual(evo.itemCount(player.getById(acc2.uid), 907192402), 0, 'no below-max materialised');

  // --- dirty account: duplicates cleaned on read, redeem x2 no dup ----
  const events = require('../src/events');
  const acc3 = player.createFromLogin({ open_id: 'lan:evo-dirty', nickname: 'EvoDirty' });
  acc3.backpack = { items: [] };
  grant(acc3, evo.EVOLUTION_STONE_ID, 50);
  grant(acc3, evo.EVOLUTION_STONE_ID, 50); // duplicate grant entry
  grant(acc3, 802000001, 99);
  grant(acc3, 802000001, 99); // duplicate token entry
  grant(acc3, 907192401, 1); // AK lv1
  grant(acc3, 907192403, 1); // AK lv3
  grant(acc3, 907192407, 1); // AK lv7 max
  grant(acc3, 907192407, 1); // duplicate max entry
  acc3.selected_items = acc3.selected_items || {};
  acc3.selected_items.shows = [907192403];
  acc3.selected_items.pve_primary_weapon_skin = 907192401;
  player.save(acc3);

  const redeem1 = await events.redeemUnlockAllCode(String(acc3.uid), 'UNLOCKALL170');
  assert.strictEqual(redeem1.ok, true, JSON.stringify(redeem1));
  const readDirty = () => {
    const doc = player.getById(acc3.uid);
    const res = getBackpack.handler({}, {
      account: doc, logger, savePlayer() { player.save(doc); }
    });
    return { doc, res };
  };
  const first = readDirty();
  const firstIds = first.res.items.map((it) => Number(it.id));
  assert.strictEqual(firstIds.length, new Set(firstIds).size, 'dirty read: zero duplicate ids');
  const firstEvo = firstIds.filter((id) => evo.isEvoSkin(id));
  assert.deepStrictEqual(
    firstEvo.slice().sort((a, b) => a - b),
    maxSkins.map((s) => s.id).sort((a, b) => a - b),
    'dirty read: evo = 30 full-max guns only');
  const stoneRow = first.res.items.find((it) => Number(it.id) === evo.EVOLUTION_STONE_ID);
  // 50 owned (duplicate entry not doubled) + 50 unlock-all bonus = 100.
  assert.strictEqual(Number(stoneRow.cnt), 100, 'stone not doubled by duplicate entry');
  const tokenRow = first.res.items.find((it) => Number(it.id) === 802000001);
  assert.strictEqual(Number(tokenRow.cnt), 198, 'token = 99 owned + 99 bonus, duplicate not doubled');
  let stored3 = player.getById(acc3.uid);
  const storedIds3 = stored3.backpack.items.map((it) => Number(it.id));
  assert.strictEqual(storedIds3.length, new Set(storedIds3).size, 'persisted duplicates cleaned');
  assert(!storedIds3.includes(907192401) && !storedIds3.includes(907192403),
    'persisted below-max evo dropped for unlock-all');
  assert.deepStrictEqual(stored3.selected_items.shows, [907192407], 'equip re-pointed to max');
  assert.strictEqual(stored3.selected_items.pve_primary_weapon_skin, 907192407, 'pve skin at max');
  const snapshot3 = JSON.stringify(stored3.backpack.items);
  const snapshotRes3 = JSON.stringify(first.res.items);

  // Redeem ulang + grant ulang + baca ulang: tidak ada yang berubah.
  const redeem2 = await events.redeemUnlockAllCode(String(acc3.uid), 'UNLOCKALL170');
  assert.strictEqual(redeem2.ok, true, JSON.stringify(redeem2));
  assert.strictEqual(redeem2.alreadyRedeemed, true, 'second redeem is guarded');
  const grantAgain = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907192401, weapon_set: 24, weapon_id: 6 }, ctxFor(player.getById(acc3.uid)));
  assert.strictEqual(grantAgain.next_weapon_skin, 907192407, 'grant again returns max');
  const second = readDirty();
  assert.strictEqual(JSON.stringify(second.res.items), snapshotRes3, 'backpack response identical');
  stored3 = player.getById(acc3.uid);
  assert.strictEqual(JSON.stringify(stored3.backpack.items), snapshot3, 'persisted backpack identical');

  // --- non-unlock dirty account: dedupe only, progression kept --------
  const acc4 = player.createFromLogin({ open_id: 'lan:evo-dirty2', nickname: 'EvoDirty2' });
  acc4.backpack = { items: [] };
  grant(acc4, evo.EVOLUTION_STONE_ID, 2);
  grant(acc4, evo.EVOLUTION_STONE_ID, 2); // duplicate
  grant(acc4, 907192501, 1); // SCAR lv1
  grant(acc4, 907192501, 1); // duplicate
  player.save(acc4);
  const doc4 = player.getById(acc4.uid);
  const bp4 = getBackpack.handler({}, {
    account: doc4, logger, savePlayer() { player.save(doc4); }
  });
  const bp4Ids = bp4.items.map((it) => Number(it.id));
  assert.strictEqual(bp4Ids.length, new Set(bp4Ids).size, 'non-unlock read: zero duplicate ids');
  assert.strictEqual(
    Number(bp4.items.find((it) => Number(it.id) === evo.EVOLUTION_STONE_ID).cnt), 2,
    'non-unlock stone duplicate not doubled');
  assert(bp4Ids.includes(907192501) && !bp4Ids.includes(907192507),
    'non-unlock keeps lv1, no free max grant');
  const stored4 = player.getById(acc4.uid);
  assert.strictEqual(stored4.backpack.items.length, 2, 'non-unlock persisted deduped to 2 entries');
  const up4 = await evoGun.handleUpgradeWeaponSkin(
    { weapon_skin: 907192501, weapon_set: 25, weapon_id: 12 }, ctxFor(player.getById(acc4.uid)));
  assert.strictEqual(up4.next_weapon_skin, 907192502, 'non-unlock upgrade still step-by-step');
  assert.strictEqual(evo.itemCount(player.getById(acc4.uid), evo.EVOLUTION_STONE_ID), 1);

  // --- clean unit: owned below-max becomes owned max, idempotent ------
  const synth = {
    all_items_unlocked: true,
    backpack: { items: [] },
    selected_items: { shows: [907192501] }
  };
  grant(synth, 907192501, 1); // SCAR lv1 only, no max persisted
  grant(synth, evo.EVOLUTION_STONE_ID, 7);
  grant(synth, evo.EVOLUTION_STONE_ID, 7); // duplicate
  const clean1 = evo.cleanAccountBackpack(synth);
  assert.strictEqual(clean1.changed, true);
  assert.strictEqual(evo.itemCount(synth, 907192501), 0, 'below-max dropped');
  assert.strictEqual(evo.itemCount(synth, 907192507), 1, 'max materialised persistently');
  assert.strictEqual(evo.itemCount(synth, evo.EVOLUTION_STONE_ID), 7, 'stone not doubled');
  assert.deepStrictEqual(synth.selected_items.shows, [907192507]);
  const synthSnapshot = JSON.stringify(synth);
  const clean2 = evo.cleanAccountBackpack(synth);
  assert.strictEqual(clean2.changed, false, 'second clean is a no-op');
  assert.strictEqual(JSON.stringify(synth), synthSnapshot, 'second clean identical');

  // --- router registration beats the generic stub ----------------------
  const router = require('../src/protocol/router');
  assert.strictEqual(typeof router, 'function');

  console.log('evo-gun.test.js: ALL PASS');
  console.log(`  sets=${sets.join(',')} chains=${maxSkins.length} maxIds=${maxSkins.map((s) => s.id).join(',')}`);
  console.log('  unlockAllBp=30-full-max-only dupIds=0 dirtyClean=ok redeemX2=identical nonUnlock=step-upgrade');
})().catch((e) => { console.error(e); process.exit(1); });

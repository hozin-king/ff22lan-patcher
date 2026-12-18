'use strict';

/**
 * Test for the ItemEquip overlay. Run AFTER applying the overlay onto a
 * copy of the server tree:
 *
 *   node tests/item-equip.test.js
 *
 * Covers endpoints that previously fell through to the generic stub
 * ({}): ChoosePin / ChooseGameBagShow / ChoosePVEPrimaryWeapon /
 * ChooseRankingCards equip + echo (including GetBackpack echoing
 * SelectedItems fields 10-13), fitting-slot unlock/save/list,
 * OpenOptionalBundle consuming one bundle and granting only the
 * chosen option, and GetTreasureBox listing the real crate catalogue
 * from config/crate_rewards.json. Throwaway SQLite DB + real
 * player/repo/handlers; no network.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
delete process.env.ALL_ITEMS_UNLOCKED;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-item-equip-'));
process.env.DB_FILE = path.join(tmpDir, 'lan.db');

const player = require('../src/db/player');
const { lookup } = require('../src/protocol/protos');
const itemEquip = require('../src/handlers/ItemEquip');
const getBackpack = require('../src/handlers/GetBackpack');

const logger = { info() {}, warn() {}, error() {} };
const ctxFor = (account) => ({
  account,
  logger,
  savePlayer() { player.save(account); return account; }
});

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
const countOf = (account, id) => {
  const it = (account.backpack.items || []).find((x) => Number(x.id) === id);
  return it ? Number(it.cnt) : 0;
};

(async () => {
  const acc = player.createFromLogin({ open_id: 'lan:item-test', nickname: 'ItemTester' });
  acc.backpack = { items: [] };
  player.save(acc);
  const uid = acc.uid;
  const fresh = () => player.getById(uid);

  // --- equip pin / game bag / PVE weapon: persist + echo --------------
  let res = itemEquip.handleChoosePin({ pin_id: 909000001 }, ctxFor(fresh()));
  assert.strictEqual(res.items.pin_id, 909000001, 'pin echoed');
  res = itemEquip.handleChooseGameBagShow({ game_bag_id: 904000018 }, ctxFor(fresh()));
  assert.strictEqual(res.items.game_bag_show, 904000018, 'game bag echoed');
  assert.strictEqual(res.items.pin_id, 909000001, 'pin survives later equip');
  res = itemEquip.handleChoosePVEPrimaryWeapon({ primary_weapon_id: 907102001 }, ctxFor(fresh()));
  assert.strictEqual(res.items.pve_primary_weapon_skin, 907102001, 'pve weapon echoed');

  // ranking cards toggle in/out
  res = itemEquip.handleChooseRankingCards({ card_id: 111 }, ctxFor(fresh()));
  assert.deepStrictEqual(res.items.ranking_cards, [111]);
  res = itemEquip.handleChooseRankingCards({ card_id: 222 }, ctxFor(fresh()));
  assert.deepStrictEqual(res.items.ranking_cards, [111, 222]);
  res = itemEquip.handleChooseRankingCards({ card_id: 111 }, ctxFor(fresh()));
  assert.deepStrictEqual(res.items.ranking_cards, [222], 're-choose removes card');

  // unequip pin with 0
  res = itemEquip.handleChoosePin({ pin_id: 0 }, ctxFor(fresh()));
  assert.strictEqual(res.items.pin_id, 0);
  itemEquip.handleChoosePin({ pin_id: 909000001 }, ctxFor(fresh()));

  // GetBackpack must echo fields 10-13 too (stock builder dropped them)
  const bp = getBackpack.handler({}, ctxFor(fresh()));
  assert.strictEqual(bp.selected_items.pin_id, 909000001, 'backpack echoes pin');
  assert.strictEqual(bp.selected_items.game_bag_show, 904000018, 'backpack echoes game bag');
  assert.strictEqual(bp.selected_items.pve_primary_weapon_skin, 907102001, 'backpack echoes pve');
  assert.deepStrictEqual(bp.selected_items.ranking_cards, [222], 'backpack echoes cards');
  const wire = roundTrip('CSGetSelectedItemsRes', { items: bp.selected_items });
  assert.strictEqual(wire.items.pin_id, 909000001, 'proto round-trip pin');

  // --- fitting slots ----------------------------------------------------
  assert.deepStrictEqual(
    itemEquip.handleGetUnlockedFittingSlots({}, ctxFor(fresh())).fitting_slot, []);
  itemEquip.handleUnlockFittingSlot({ slot_id: 2 }, ctxFor(fresh()));
  res = itemEquip.handleSaveFittingSlot(
    { slot_id: 2, item_ids: [203000060, 204000068] }, ctxFor(fresh()));
  assert.deepStrictEqual(res, { slot_id: 2, item_ids: [203000060, 204000068] });
  // saving an un-unlocked slot unlocks it instead of dropping the save
  itemEquip.handleSaveFittingSlot({ slot_id: 1, item_ids: [205000035] }, ctxFor(fresh()));
  const slots = itemEquip.handleGetUnlockedFittingSlots({}, ctxFor(fresh())).fitting_slot;
  assert.deepStrictEqual(slots.map((s) => s.slot_id), [1, 2], 'slots sorted, persisted');
  assert.deepStrictEqual(slots[1].item_ids, [203000060, 204000068]);
  roundTrip('CSGetUnlockedFittingSlotsRes', { fitting_slot: slots });
  roundTrip('CSSaveFittingSlotRes', res);

  // --- open optional bundle: consume 1, grant only chosen option -------
  // config/bundle_rewards.json: 700000001 -> [{500000001 x15},
  // {203000060 x1}, {205000035 x1}, {209000012 x1}, {400000002 x3}]
  const acc2 = fresh();
  grant(acc2, 700000001, 2);
  player.save(acc2);
  res = await itemEquip.handleOpenOptionalBundle(
    { item_id: 700000001, option_order: 1 }, ctxFor(fresh()));
  assert.strictEqual(res.data.add_item_list.length, 1, 'only chosen option granted');
  assert.strictEqual(res.data.add_item_list[0].id, 203000060);
  assert.strictEqual(countOf(fresh(), 700000001), 1, 'one bundle consumed');
  assert.strictEqual(countOf(fresh(), 203000060), 1, 'chosen item in backpack');
  assert.strictEqual(countOf(fresh(), 500000001), 0, 'unchosen option not granted');
  roundTrip('CSOpenBundleRes', res);

  // out-of-range option clamps instead of eating the bundle for nothing
  res = await itemEquip.handleOpenOptionalBundle(
    { item_id: 700000001, option_order: 99 }, ctxFor(fresh()));
  assert.strictEqual(res.data.add_item_list[0].id, 400000002, 'clamped to last option');
  assert.strictEqual(countOf(fresh(), 700000001), 0);

  // not owned -> empty res, nothing granted
  res = await itemEquip.handleOpenOptionalBundle(
    { item_id: 700000001, option_order: 0 }, ctxFor(fresh()));
  assert.deepStrictEqual(res, {}, 'unowned bundle refused');

  // --- treasure box catalogue -------------------------------------------
  const tb = itemEquip.handleGetTreasureBox({}, ctxFor(fresh()));
  const crateMap = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'config', 'crate_rewards.json'), 'utf8'));
  assert.strictEqual(tb.crates.length, Object.keys(crateMap).length, 'all crates listed');
  assert.strictEqual(tb.boxes.length, tb.crates.length);
  const first = tb.boxes.find((b) => b.id === 400000025);
  assert(first && first.treasure_boxes.length === crateMap['400000025'].length,
    'crate preview matches reward pool');
  assert(first.treasure_boxes.every((x) => x.award_id && x.award_num >= 1));
  roundTrip('CSGetTreasureBoxRes', tb);

  console.log('item-equip.test.js: OK');
})().catch((err) => { console.error(err); process.exit(1); });

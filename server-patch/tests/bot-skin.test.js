'use strict';

/**
 * Bot skin test: 20 dummy lobby players carry proven cosmetics.
 * Run AFTER applying the overlay onto a copy of the server tree:
 *   FF22_DUMMY=1 node tests/bot-skin.test.js
 * Item existence is checked against config/items.json of the server tree
 * when present; bundle clothes against config/bundle_rewards.json.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

process.env.FF22_DUMMY = '1';
const dummy = require('../src/handlers/_dummy');

const accounts = dummy.dummyAccounts('ID');
assert.strictEqual(accounts.length, 20, 'exactly 20 dummies');

const configDir = path.join(__dirname, '..', 'config');
let itemIds = null;
let bundleRewards = null;
if (fs.existsSync(path.join(configDir, 'items.json'))) {
  itemIds = new Set(JSON.parse(
    fs.readFileSync(path.join(configDir, 'items.json'), 'utf8')
  ).items.map((i) => i.id));
}
if (fs.existsSync(path.join(configDir, 'bundle_rewards.json'))) {
  bundleRewards = JSON.parse(
    fs.readFileSync(path.join(configDir, 'bundle_rewards.json'), 'utf8'));
}

const avatars = new Set();
const bundles = new Set();
for (const acc of accounts) {
  const sel = acc.selected_items;
  assert.ok(sel.avatar_id !== 101000001, acc.nickname + ' non-default avatar');
  avatars.add(sel.avatar_id);
  assert.ok(sel.clothes.length >= 4, acc.nickname + ' full outfit');
  for (const prefix of [203, 204, 205]) {
    assert.ok(sel.clothes.some((c) => Math.floor(c / 1000000) === prefix),
      acc.nickname + ' clothes prefix ' + prefix);
  }
  assert.strictEqual(Math.floor(sel.head_pic / 1000000), 902, 'headpic cat');
  assert.strictEqual(Math.floor(sel.banner_id / 1000000), 901, 'banner cat');
  assert.strictEqual(sel.emotes.emotes.length, 4, '4 emotes');
  for (const e of sel.emotes.emotes) {
    assert.strictEqual(Math.floor(e.emote_id / 1000000), 909, 'emote cat');
  }
  const showPrefixes = new Set(sel.shows.map((s) => Math.floor(s / 1000000)));
  for (const prefix of [903, 904, 905, 906, 907, 908, 910, 911, 912, 913]) {
    assert.ok(showPrefixes.has(prefix),
      acc.nickname + ' shows category ' + prefix);
  }
  assert.strictEqual(sel.pve_primary_weapon_skin, sel.shows[0]);
  // Skills: slot 0 innate, slots 1..3 passive, all nonzero and distinct.
  const slots = sel.slots.slice(0, 4);
  assert.ok(slots.every((s) => s > 0), acc.nickname + ' skill slots filled');
  assert.strictEqual(new Set(slots).size, 4, 'distinct skills');
  const profile = acc.profile.profiles.find((p) => p.is_selected);
  assert.strictEqual(profile.avatar_id, sel.avatar_id);
  assert.deepStrictEqual(profile.clothes, sel.clothes);
  assert.deepStrictEqual(
    profile.equiped_skills.map((e) => e.skill_id), slots);
  // Pet + skin, profile completeness.
  assert.ok(String(acc.pet_state.selected_pet_id).startsWith('130'));
  const pet = acc.pet_state.pets[String(acc.pet_state.selected_pet_id)];
  assert.ok(String(pet.skin_id).startsWith('131'), 'pet skin');
  assert.ok(acc.level >= 40 && acc.exp > 0, 'level/exp');
  assert.ok(acc.rank >= 9 && acc.cs_rank === acc.rank, 'rank/cs rank');
  assert.ok(acc.liked > 0 && acc.season_stats.kills > 0, 'like/stats');
  assert.ok(acc.clan && acc.clan.id >= 880000001, 'guild');
  // Backpack owns everything worn/shown (ownership consistency).
  const owned = new Set(acc.backpack.items.map((i) => i.id));
  for (const id of [sel.avatar_id, sel.banner_id, sel.head_pic,
    ...sel.clothes, ...sel.shows,
    ...sel.emotes.emotes.map((e) => e.emote_id),
    acc.pet_state.selected_pet_id, pet.skin_id]) {
    assert.ok(owned.has(id), acc.nickname + ' owns ' + id);
  }
  const bundleId = acc.backpack.items.map((i) => i.id)
    .find((id) => Math.floor(id / 1000000) === 710);
  assert.ok(bundleId, acc.nickname + ' owns a bundle');
  bundles.add(bundleId);
  if (itemIds) {
    for (const id of owned) {
      assert.ok(itemIds.has(id), acc.nickname + ' id in items.json: ' + id);
    }
  }
  if (bundleRewards) {
    const rewardClothes = (bundleRewards[String(bundleId)] || [])
      .map((r) => r.id)
      .filter((id) => [203, 204, 205, 209, 211, 214]
        .includes(Math.floor(id / 1000000)));
    assert.deepStrictEqual([...sel.clothes].sort((a, b) => a - b),
      [...rewardClothes].sort((a, b) => a - b),
      acc.nickname + ' clothes == bundle_rewards of ' + bundleId);
  }
}
assert.strictEqual(avatars.size, 20, '20 distinct avatars');
assert.strictEqual(bundles.size, 20, '20 distinct bundles');

// Deterministic + fresh objects (no shared mutation).
const again = dummy.dummyAccounts('ID');
assert.deepStrictEqual(
  again.map((a) => a.selected_items),
  accounts.map((a) => a.selected_items));
again[0].selected_items.clothes.push(1);
assert.ok(!dummy.dummyAccounts('ID')[0].selected_items.clothes.includes(1));

// normalizeAccountLoadout must keep passive skills (ownership proven).
try {
  const { normalizeAccountLoadout } = require('../src/handlers/_skillLoadout');
  for (const acc of dummy.dummyAccounts('ID')) {
    const before = acc.selected_items.slots.slice(0, 4);
    normalizeAccountLoadout(acc);
    assert.deepStrictEqual(acc.selected_items.slots.slice(0, 4), before,
      acc.nickname + ' skills survive normalize');
    assert.ok(acc.selected_items.clothes.length >= 4);
  }
  console.log('normalizeAccountLoadout keeps dummy skills/clothes');
} catch (err) {
  if (err.code !== 'MODULE_NOT_FOUND') throw err;
  console.log('skillLoadout not in tree; normalize check skipped');
}

console.log('BOT-SKIN DUMMY TEST PASS (20 dummies, items checked: '
  + !!itemIds + ', bundles checked: ' + !!bundleRewards + ')');

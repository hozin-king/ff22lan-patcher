'use strict';

/**
 * Kesetaraan katalog item kompak (_items.js) dengan config/items.json asli:
 * baseIds (urutan data, tanpa duplikat — items.json punya baris id
 * duplikat byte-identik yang dulu ikut ke respons backpack), itemFor
 * per id unik, dan baseItemAt per indeks harus persis sama dengan
 * indeks lama GetBackpack (BASE_ITEMS/RAW_ITEM_BY_ID) sesudah dedupe
 * kemunculan pertama. Jalankan di pohon server rakitan:
 *   node tests/items-catalog.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const raw = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'config', 'items.json'), 'utf8')
).items;

// Indeks lama persis seperti GetBackpack sebelum optimasi.
const SKIP_PREFIXES = new Set(['400', '700', '710', '720', '801', '802', '808']);
const BASE_ITEMS = [];
const BASE_SEEN = new Set();
const RAW_ITEM_BY_ID = new Map();
for (const item of raw) {
  const id = Number(item && item.id);
  if (!Number.isFinite(id) || id <= 0) continue;
  RAW_ITEM_BY_ID.set(id, item);
  const pfx = String(id).slice(0, 3);
  const isEvoSkin = /^907\d9\d{2}[01][1-8]$/.test(String(id));
  if (SKIP_PREFIXES.has(pfx) || ((id % 100000) > 32000 && !isEvoSkin)) continue;
  if (BASE_SEEN.has(id)) continue; // duplikat items.json: sekali saja
  BASE_SEEN.add(id);
  BASE_ITEMS.push(item);
}

const catalog = require('../src/handlers/_items');

assert.deepStrictEqual(catalog.baseIds(), BASE_ITEMS.map((i) => Number(i.id)), 'baseIds persis');
assert.strictEqual(new Set(catalog.baseIds()).size, catalog.baseIds().length, 'baseIds tanpa duplikat');
assert.strictEqual(catalog.allIds().size, RAW_ITEM_BY_ID.size, 'jumlah id unik persis');
for (const [id, item] of RAW_ITEM_BY_ID) {
  assert.deepStrictEqual(catalog.itemFor(id), item, `itemFor(${id}) persis`);
}
BASE_ITEMS.forEach((item, i) => {
  assert.deepStrictEqual(catalog.baseItemAt(i), item, `baseItemAt(${i}) persis`);
});
assert.strictEqual(catalog.itemFor(424242424), null);
assert.strictEqual(catalog.has(424242424), false);

// Ekspor kompatibilitas GetBackpack tetap berbentuk lama.
const backpack = require('../src/handlers/GetBackpack');
assert.deepStrictEqual(backpack.BASE_ITEMS, BASE_ITEMS, 'BASE_ITEMS ekspor persis');
assert.strictEqual(backpack.RAW_ITEM_BY_ID.size, RAW_ITEM_BY_ID.size, 'RAW_ITEM_BY_ID ekspor persis');

process.stdout.write('items-catalog.test.js: ALL PASS\n');

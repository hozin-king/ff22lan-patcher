'use strict';

/**
 * Katalog item kompak (overlay optimasi).
 *
 * config/items.json = 6,6 MB / 29.302 baris, tetapi hampir semua baris
 * identik kecuali id: {cnt:1, expire_time:0, history_owned_cnt:1,
 * item_status:1, left_expire_time:0, left_use_times:-1} (hanya 8 baris
 * cnt-nya beda). Dulu GetBackpack me-require berkas itu saat bootstrap
 * (±62 ms parse di VM, objek hasil parse tertahan selamanya di require
 * cache + BASE_ITEMS/RAW_ITEM_BY_ID, belasan MB heap).
 *
 * Modul ini mem-parse berkas SEKALI secara lazy pada pemakaian pertama
 * (bukan saat bootstrap, dan lewat fs — bukan require — supaya teks JSON
 * mentah bisa di-GC), lalu hanya menyimpan bentuk kompak:
 *   - allIds: Set semua id unik
 *   - baseIds: id baris "base" unlock-all, urutan data, TANPA duplikat
 *     (items.json punya 1.309 baris duplikat id, 132 di antaranya lolos
 *     filter base; semua baris duplikat byte-identik, jadi kemunculan
 *     pertama menang dan respons backpack tidak lagi membawa entri
 *     ganda — laporan Kas "data duplikat")
 *   - cntById: hanya id dengan cnt/history_owned_cnt != 1
 *   - rowById: hanya baris yang menyimpang dari templat di atas (utuh)
 * itemFor(id) merekonstruksi objek baris persis seperti data aslinya.
 */

const fs = require('fs');
const path = require('path');

const ITEMS_PATH = path.join(__dirname, '..', '..', 'config', 'items.json');

// Exclude post-OB30 items (>32000 sub-ID) and non-wearable
// crate/bundle/voucher/blueprint series when ALL_ITEMS_UNLOCKED=1.
const SKIP_PREFIXES = new Set(['400', '700', '710', '720', '801', '802', '808']);
const EVO_SKIN_RE = /^907\d9\d{2}[01][1-8]$/;

let catalog = null;

function isTemplateRow(item) {
  return item.expire_time === 0
    && item.item_status === 1
    && item.left_expire_time === 0
    && item.left_use_times === -1
    && Object.keys(item).length === 7;
}

function load() {
  if (catalog) return catalog;
  const raw = JSON.parse(fs.readFileSync(ITEMS_PATH, 'utf8')).items;
  const allIds = new Set();
  const baseRows = [];
  const baseSeen = new Set();
  const cntById = new Map();
  const rowById = new Map();
  for (const item of raw) {
    const id = Number(item && item.id);
    if (!Number.isFinite(id) || id <= 0) continue;
    allIds.add(id);
    // Baris terakhir per id yang menang (persis RAW_ITEM_BY_ID Map lama).
    if (!isTemplateRow(item)) {
      rowById.set(id, item); // baris menyimpang: simpan utuh
      cntById.delete(id);
    } else if (item.cnt !== 1 || item.history_owned_cnt !== 1) {
      cntById.set(id, [item.cnt, item.history_owned_cnt]);
      rowById.delete(id);
    } else {
      cntById.delete(id);
      rowById.delete(id);
    }
    const pfx = String(id).slice(0, 3);
    const isEvoSkin = EVO_SKIN_RE.test(String(id));
    if (SKIP_PREFIXES.has(pfx) || ((id % 100000) > 32000 && !isEvoSkin)) continue;
    if (baseSeen.has(id)) continue; // baris duplikat items.json: sekali saja
    baseSeen.add(id);
    baseRows.push(item);
  }
  catalog = { allIds, baseIds: [], baseRowOverrides: new Map(), cntById, rowById };
  // baseIds mempertahankan urutan data tanpa duplikat; baris base yang tidak sama
  // dengan rekonstruksi itemFor(id) disimpan utuh per indeks.
  baseRows.forEach((item, i) => {
    const id = Number(item.id);
    catalog.baseIds.push(id);
    const rebuilt = itemFor(id);
    if (JSON.stringify(rebuilt) !== JSON.stringify(item)) {
      catalog.baseRowOverrides.set(i, item);
    }
  });
  return catalog;
}

/** Objek baris items.json untuk id ini, atau null bila tidak ada. */
function itemFor(id) {
  const c = load();
  const numId = Number(id);
  if (!c.allIds.has(numId)) return null;
  const row = c.rowById.get(numId);
  if (row) return row;
  const cnt = c.cntById.get(numId);
  return {
    cnt: cnt ? cnt[0] : 1,
    expire_time: 0,
    history_owned_cnt: cnt ? cnt[1] : 1,
    id: numId,
    item_status: 1,
    left_expire_time: 0,
    left_use_times: -1
  };
}

/** Objek baris base ke-i (urutan data, tanpa duplikat). */
function baseItemAt(i) {
  const c = load();
  return c.baseRowOverrides.get(i) || itemFor(c.baseIds[i]);
}

module.exports = {
  load,
  itemFor,
  baseItemAt,
  allIds: () => load().allIds,
  baseIds: () => load().baseIds,
  has: (id) => load().allIds.has(Number(id))
};

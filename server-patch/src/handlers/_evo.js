'use strict';

/**
 * _evo.js — Evo Gun (upgradable weapon skin) core logic.
 *
 * Evidence base (server tree, client 1.70 data):
 *  - protocol/WeaponSkin.csv names the evo chains explicitly, e.g.
 *    907192401-907192407 T_24_O_AK47_DRAGON (weapon 6), 907192501-507
 *    T_25_O_SCAR_SHARK, 907192601-607 T_26_O_MP40_COBRA, 907192701-707
 *    M1014, 907192801-807 XM8, 907192901-907 FAMAS lv1..lv7 (named per
 *    level), 907193001-007 UMP, 907193101-107 M4A1. So an evo skin id is
 *    907<variant>9<set:2 digits><level:01..08 | 11..17> and upgrading is
 *    id -> id+1 within the same chain. config/items.json carries every
 *    such id (sets 24-42 and 45, variants 0/1/2); chains are DERIVED from
 *    items.json here, never hard-coded, so a future data refresh extends
 *    them automatically. Ids that do not form a chain starting at level
 *    x1 in items.json are not treated as evo skins.
 *  - config/store_catalog.json sells evo level-1 skins (907292401 AK,
 *    907292501 SCAR, 907292601 MP40, 907192701 M1014 @1299 gems), and
 *    Purchase persists them into backpack.items — ownership is real.
 *  - There is NO evo token / upgrade-cost table anywhere in the server
 *    (no WeaponSkinUpgrade config; the per-gun tokens of the live game
 *    are absent from items.json naming). The one proven upgrade material
 *    in this server is the Evolution Stone 808000001 (_economy
 *    EVOLUTION_STONE_ID; starter grant, unlock-all bonus x50, Lucky
 *    Wheel / events). Upgrade therefore costs 1 Evolution Stone, and is
 *    free for all_items_unlocked accounts (their skins are virtual
 *    unlock-all grants, and the stone stock is a finite bonus).
 *  - weapon_skin_system_time 1603508400 (_loginDescData) is reused as the
 *    open time of every set.
 *
 * Root causes this fixes (with EvoGun.js + GetBackpack overlay):
 *  1. GetWeaponSkinOpenTime (317) / GetWeaponSkinUpgrade (318) /
 *     UpgradeWeaponSkin (319) had no handler at all — the generic stub
 *     returned {} (no open sets, no upgrade desc, next_weapon_skin=0),
 *     so the upgrader UI could never open or upgrade.
 *  2. GetBackpack's unlock-all BASE_ITEMS filter drops every item with
 *     (id % 100000) > 32000, which excludes ALL evo skins (sub-id
 *     92401..94517): unlock-all never granted them.
 *  3. Full-max + duplicate data (Kas report): once (2) was fixed the
 *     unlock-all backpack carried EVERY level of every chain (202 evo
 *     ids = 30 chains, 172 of them below max), so each Evo Gun showed
 *     up many times and not as one full-max gun; on top of that
 *     items.json itself contains 1,309 duplicate rows (132 of them in
 *     the unlock-all base list, all byte-identical), which _items.js
 *     faithfully preserved into the backpack response, and persisted
 *     backpacks could accumulate duplicate entries for the same id
 *     (grant paths merge into the first entry only, so pre-existing
 *     duplicates were never cleaned). Fix: unlock-all grants only the
 *     max level of each chain, _items dedupes the base list, and
 *     cleanAccountBackpack() below merges persisted duplicates (max
 *     count wins, never summed, so tokens are not doubled) and drops
 *     persisted below-max evo skins for unlock-all accounts, re-pointing
 *     equip slots at the max level. Idempotent: a second clean/grant/
 *     redeem changes nothing.
 */

const itemsCatalog = require('./_items');

const EVOLUTION_STONE_ID = 808000001;
const UPGRADE_STONE_COST = 1;
const OPEN_TIME_STAMP = 1603508400; // weapon_skin_system_time, _loginDescData
const OPEN_TIME = '2020-10-24 03:00:00'; // same instant, UTC, store format

// 907 <variant digit> 9 <set 2 digits> <level 2 digits: 01-08 or 11-18>
const EVO_ID_RE = /^907(\d)9(\d{2})([01])([1-8])$/;

let cachedChains = null;

function loadItemIds() {
  // Katalog kompak bersama (lazy, tanpa require cache items.json).
  return itemsCatalog.allIds();
}

/**
 * Build chain info from items.json: Map skinId -> { id, variant, set,
 * level, chainKey, nextId (0 at max), maxLevel }.
 * A chain is the run of consecutive ids sharing the first 7 digits and
 * the level tens digit, starting at level x1; orphan pattern ids whose
 * chain has no x1 base in items.json are dropped.
 */
function chains() {
  if (cachedChains) return cachedChains;
  const ids = loadItemIds();
  const byId = new Map();
  const sets = new Set();
  for (const id of ids) {
    const m = EVO_ID_RE.exec(String(id));
    if (!m) continue;
    const variant = Number(m[1]);
    const set = Number(m[2]);
    const tens = Number(m[3]);
    const level = Number(m[4]);
    const baseId = id - (level - 1); // level x1 of this chain
    if (!ids.has(baseId)) continue; // orphan: not a proven chain
    byId.set(id, {
      id,
      variant,
      set,
      level,
      chainKey: `${variant}9${m[2]}${tens}`,
      nextId: ids.has(id + 1) && EVO_ID_RE.test(String(id + 1)) &&
        String(id + 1).slice(0, 8) === String(id).slice(0, 8) ? id + 1 : 0,
      maxLevel: level
    });
    sets.add(set);
  }
  for (const info of byId.values()) {
    let cur = info;
    while (cur.nextId && byId.has(cur.nextId)) cur = byId.get(cur.nextId);
    info.maxLevel = cur.level;
  }
  cachedChains = { byId, sets: [...sets].sort((a, b) => a - b) };
  return cachedChains;
}

function evoInfo(skinId) {
  return chains().byId.get(Number(skinId)) || null;
}

function isEvoSkin(skinId) {
  return !!evoInfo(skinId);
}

/** Max-level skin id of the chain this skin belongs to, or 0 if not evo. */
function chainMaxId(skinId) {
  let info = evoInfo(skinId);
  if (!info) return 0;
  while (info.nextId && chains().byId.has(info.nextId)) info = chains().byId.get(info.nextId);
  return info.id;
}

function isMaxLevelSkin(skinId) {
  const info = evoInfo(skinId);
  return !!info && !info.nextId;
}

/**
 * One entry per evo chain at its max level:
 * [{ id, variant, set, level }] sorted by set, variant, level.
 * This is the full-max grant list for unlock-all accounts.
 */
function maxLevelSkins() {
  return [...chains().byId.values()]
    .filter((info) => !info.nextId)
    .map((info) => ({
      id: info.id, variant: info.variant, set: info.set, level: info.level
    }))
    .sort((a, b) => a.set - b.set || a.variant - b.variant || a.level - b.level || a.id - b.id);
}

function allSets() {
  return chains().sets.slice();
}

function isUnlockAll(account) {
  return String(process.env.ALL_ITEMS_UNLOCKED || '0') === '1' ||
    !!(account && account.all_items_unlocked);
}

function backpackItems(account) {
  if (!account.backpack || typeof account.backpack !== 'object') account.backpack = { items: [] };
  if (!Array.isArray(account.backpack.items)) account.backpack.items = [];
  return account.backpack.items;
}

function itemCount(account, itemId) {
  // Max across duplicate entries, never the sum: a duplicated grant must
  // not double the visible count before cleanAccountBackpack() merges it.
  let best = 0;
  for (const it of backpackItems(account)) {
    if (Number(it && it.id) !== Number(itemId)) continue;
    best = Math.max(best, Math.trunc(Number(it.cnt || 0)) || 0);
  }
  return Math.max(0, best);
}

function entryCnt(entry) {
  return Math.max(0, Math.trunc(Number(entry && entry.cnt || 0)) || 0);
}

/**
 * Merge duplicate persisted backpack entries (same item id) into one.
 * The surviving count/history is the MAX of the duplicates, never the
 * sum, so cleaning a duplicated grant does not double tokens/items;
 * a permanent copy (expire_time 0) wins over a timed one, otherwise
 * the latest expiry wins. Entries without a usable id are dropped.
 * In-place and idempotent.
 *
 * @returns {{changed:boolean, removed:number, removedIds:number[]}}
 */
function dedupeBackpack(account) {
  const items = backpackItems(account);
  const byId = new Map();
  const out = [];
  const removedIds = [];
  for (const entry of items) {
    const id = Number(entry && entry.id);
    if (!Number.isFinite(id) || id <= 0) {
      removedIds.push(0);
      continue;
    }
    entry.id = id;
    const prev = byId.get(id);
    if (!prev) {
      byId.set(id, entry);
      out.push(entry);
      continue;
    }
    removedIds.push(id);
    prev.cnt = Math.max(entryCnt(prev), entryCnt(entry));
    prev.history_owned_cnt = Math.max(
      prev.cnt,
      Math.trunc(Number(prev.history_owned_cnt || 0)) || 0,
      Math.trunc(Number(entry.history_owned_cnt || 0)) || 0
    );
    const prevExpire = Number(prev.expire_time || 0);
    const entryExpire = Number(entry.expire_time || 0);
    if (entryExpire === 0) {
      prev.expire_time = 0;
      prev.left_expire_time = 0;
    } else if (prevExpire !== 0 && entryExpire > prevExpire) {
      prev.expire_time = entryExpire;
      prev.left_expire_time = Math.max(
        Number(prev.left_expire_time || 0), Number(entry.left_expire_time || 0));
    }
    if (Number(entry.left_use_times) === -1) prev.left_use_times = -1;
    else if (Number(prev.left_use_times) !== -1) {
      prev.left_use_times = Math.max(
        Number(prev.left_use_times || 0), Number(entry.left_use_times || 0));
    }
    if (Number(entry.item_status || 0) > Number(prev.item_status || 0)) {
      prev.item_status = entry.item_status;
    }
  }
  if (!removedIds.length) return { changed: false, removed: 0, removedIds: [] };
  items.length = 0;
  items.push(...out);
  return { changed: true, removed: removedIds.length, removedIds };
}

/**
 * Full backpack cleanup for the read/grant paths: dedupe persisted
 * entries, and for unlock-all accounts also drop persisted below-max
 * evo skins (the max level is granted virtually by GetBackpack, so the
 * gun stays owned at full max) and re-point equip slots that still
 * reference a below-max level at the chain max. Non-unlock-all
 * accounts keep their legitimately owned below-max skins.
 * Idempotent: running it again changes nothing.
 *
 * @returns {{changed:boolean, removedDuplicates:number,
 *            removedEvoNonMax:number, repointed:number,
 *            removedIds:number[]}}
 */
function cleanAccountBackpack(account) {
  const deduped = dedupeBackpack(account);
  let removedEvoNonMax = 0;
  let repointed = 0;
  const removedIds = [...deduped.removedIds];
  if (isUnlockAll(account)) {
    const items = backpackItems(account);
    const materialiseMax = new Set();
    const kept = items.filter((it) => {
      const id = Number(it && it.id);
      if (isEvoSkin(id) && !isMaxLevelSkin(id)) {
        removedEvoNonMax++;
        removedIds.push(id);
        // Gun yang memang dimiliki tetap dimiliki di level maks secara
        // persisten, bukan hanya grant virtual unlock-all.
        materialiseMax.add(chainMaxId(id));
        return false;
      }
      return true;
    });
    if (removedEvoNonMax) {
      items.length = 0;
      items.push(...kept);
    }
    const sel = account.selected_items;
    if (sel && typeof sel === 'object') {
      for (const key of ['shows', 'slots', 'loadouts']) {
        if (!Array.isArray(sel[key])) continue;
        sel[key] = sel[key].map((v) => {
          const maxId = chainMaxId(v);
          if (maxId && maxId !== Number(v)) {
            repointed++;
            materialiseMax.add(maxId);
            return maxId;
          }
          return v;
        });
      }
      const pveMax = chainMaxId(sel.pve_primary_weapon_skin);
      if (pveMax && pveMax !== Number(sel.pve_primary_weapon_skin)) {
        sel.pve_primary_weapon_skin = pveMax;
        repointed++;
        materialiseMax.add(pveMax);
      }
    }
    for (const maxId of materialiseMax) ensureOwned(account, maxId);
  }
  return {
    changed: deduped.changed || removedEvoNonMax > 0 || repointed > 0,
    removedDuplicates: deduped.removed,
    removedEvoNonMax,
    repointed,
    removedIds: [...new Set(removedIds.filter(Boolean))]
  };
}

function ownsSkin(account, skinId) {
  return itemCount(account, skinId) > 0 || isUnlockAll(account);
}

function makeItem(itemId, cnt) {
  return {
    id: Number(itemId),
    cnt,
    expire_time: 0,
    left_use_times: -1,
    history_owned_cnt: cnt,
    left_expire_time: 0,
    item_status: 1
  };
}

function decrementItem(account, itemId, cnt) {
  const items = backpackItems(account);
  const idx = items.findIndex((it) => Number(it && it.id) === Number(itemId));
  if (idx < 0) return false;
  const cur = Math.max(0, Math.trunc(Number(items[idx].cnt || 0)));
  if (cur < cnt) return false;
  if (cur === cnt) items.splice(idx, 1);
  else items[idx].cnt = cur - cnt;
  return true;
}

function ensureOwned(account, itemId) {
  dedupeBackpack(account); // grant path never leaves duplicates behind
  const items = backpackItems(account);
  const entry = items.find((it) => Number(it && it.id) === Number(itemId));
  if (entry) {
    if (Math.trunc(Number(entry.cnt || 0)) < 1) entry.cnt = 1;
    return false; // already persisted
  }
  items.push(makeItem(itemId, 1));
  return true; // newly materialised
}

/** WeaponSkinUpgradeDesc for one skin id, or null when not an evo skin. */
function upgradeDesc(account, skinId) {
  const info = evoInfo(skinId);
  if (!info) return null;
  const unlockAll = isUnlockAll(account);
  const cost = info.nextId && !unlockAll ? UPGRADE_STONE_COST : 0;
  return {
    weapon_skin_id: info.id,
    // Unlock-all full max: upgrade mendarat langsung di level maks.
    next_id: unlockAll && info.nextId ? chainMaxId(info.id) : info.nextId,
    level: info.level,
    items: cost > 0
      ? [{ item_type: 1, item_id: EVOLUTION_STONE_ID, item_num: cost }] // 1 = ITEMS
      : [],
    reward_item: 0, // per-level reward table is not in the server data
    weapon_set: info.set
  };
}

/**
 * Upgrade one evo skin in-place on the account document.
 * Idempotent under retry: a normal upgrade consumes the current skin, so
 * a repeated request finds current gone + next owned and returns the
 * same next id without consuming another stone. Unlock-all accounts are
 * full max: any upgrade request lands on the chain max level
 * (materialised once, below-max copies cleaned, equip re-pointed) and
 * a retry is a no-op.
 *
 * @returns {{ok:boolean, changed:boolean, nextId:number, reason:string,
 *            touchedItemIds:number[]}}
 */
function upgradeSkin(account, skinId) {
  const info = evoInfo(skinId);
  if (!info) return { ok: false, changed: false, nextId: 0, reason: 'not-evo', touchedItemIds: [] };

  const unlockAll = isUnlockAll(account);
  if (unlockAll) {
    // Full max: any upgrade request from an unlock-all account lands
    // directly on the chain max (materialised once), below-max
    // persisted copies are cleaned and equip slots re-pointed.
    // A retry finds the max already owned and changes nothing.
    const maxId = chainMaxId(info.id);
    const cleaned = cleanAccountBackpack(account);
    const touched = [...cleaned.removedIds];
    let changed = cleaned.changed;
    if (ensureOwned(account, maxId)) {
      touched.push(maxId);
      changed = true;
    }
    const sel = account.selected_items;
    if (sel && typeof sel === 'object') {
      for (const key of ['shows', 'slots', 'loadouts']) {
        if (!Array.isArray(sel[key])) continue;
        const next = sel[key].map((v) => (Number(v) === info.id ? maxId : v));
        if (next.some((v, i) => v !== sel[key][i])) {
          sel[key] = next;
          changed = true;
        }
      }
    }
    return {
      ok: true,
      changed,
      nextId: maxId,
      reason: changed ? 'full-max' : 'already-max',
      touchedItemIds: [...new Set(touched)]
    };
  }

  if (!info.nextId) return { ok: false, changed: false, nextId: 0, reason: 'max-level', touchedItemIds: [] };
  dedupeBackpack(account);
  const ownedCur = itemCount(account, info.id) > 0;
  const ownedNext = itemCount(account, info.nextId) > 0;

  if (!ownedCur) {
    if (ownedNext) {
      // Retry of an already-applied upgrade.
      return { ok: true, changed: false, nextId: info.nextId, reason: 'already-upgraded', touchedItemIds: [] };
    }
    return { ok: false, changed: false, nextId: 0, reason: 'not-owned', touchedItemIds: [] };
  }

  const cost = UPGRADE_STONE_COST;
  if (cost > 0 && itemCount(account, EVOLUTION_STONE_ID) < cost) {
    return { ok: false, changed: false, nextId: 0, reason: 'insufficient-stone', touchedItemIds: [] };
  }

  const touched = [];
  let changed = false;
  if (cost > 0) {
    decrementItem(account, EVOLUTION_STONE_ID, cost);
    touched.push(EVOLUTION_STONE_ID);
    changed = true;
  }
  if (ownedCur) {
    decrementItem(account, info.id, 1);
    touched.push(info.id);
    changed = true;
  }
  if (ensureOwned(account, info.nextId)) {
    touched.push(info.nextId);
    changed = true;
  }
  // Keep the equipped skin pointing at the upgraded level.
  const sel = account.selected_items;
  if (sel && typeof sel === 'object') {
    for (const key of ['shows', 'slots', 'loadouts']) {
      if (!Array.isArray(sel[key])) continue;
      const next = sel[key].map((v) => (Number(v) === info.id ? info.nextId : v));
      if (next.some((v, i) => v !== sel[key][i])) {
        sel[key] = next;
        changed = true;
      }
    }
  }
  return {
    ok: true,
    changed,
    nextId: info.nextId,
    reason: changed ? 'upgraded' : 'already-upgraded',
    touchedItemIds: [...new Set(touched)]
  };
}

module.exports = {
  EVOLUTION_STONE_ID,
  UPGRADE_STONE_COST,
  OPEN_TIME,
  OPEN_TIME_STAMP,
  EVO_ID_RE,
  chains,
  evoInfo,
  isEvoSkin,
  chainMaxId,
  isMaxLevelSkin,
  maxLevelSkins,
  allSets,
  dedupeBackpack,
  cleanAccountBackpack,
  isUnlockAll,
  itemCount,
  ownsSkin,
  upgradeDesc,
  upgradeSkin
};

/**
 * GetBackpack  (CSGetBackpackReq -> CSGetBackpackRes)
 * reference: get_backpack @ htpp.py:3135 — return the player's wallet,
 * selected_items (synced from the selected profile) and backpack items.
 *
 * Ported from ported_0.js (handleGetBackpack), preserving logic exactly.
 *
 * Overlay change (Evo Gun fix): evo weapon skins (907<variant>9<set><level>,
 * see _evo.js) are exempt from the (id % 100000) > 32000 unlock-all filter —
 * their sub-ids are 92401..94517, so the filter silently excluded every Evo
 * Gun from unlock-all backpacks. Full-max + dedupe (Kas report): unlock-all
 * now grants ONLY the max level of each evo chain (30 guns, not all 202
 * level ids), persisted duplicate entries are merged and persisted
 * below-max evo skins dropped on read (evo.cleanAccountBackpack, saved
 * via the existing savePlayer below), and the response never carries the
 * same item id twice. Skill overlay: selected_items is rebuilt
 * from the selected profile including skill slots 0..3 (see
 * _skillLoadout.js); previously slots stayed zero/stale after login or
 * unlock-all, so character skills could not be used in any mode.
 */

'use strict';

const { requireAccount } = require('./_shared');
const { buildSelectedItemsFull } = require('./_selectedItems');
const { normalizeAccountLoadout } = require('./_skillLoadout');
const {
  ensureWallet,
  ensureBackpack,
  makeInventoryItem
} = require('./_economy');
// Overlay optimasi: katalog item kompak + lazy (lihat _items.js). Dulu
// items.json (6,6 MB) di-require + diindeks saat bootstrap dan seluruh
// objek barisnya tertahan di heap; isi respons tidak berubah.
const itemsCatalog = require('./_items');
const evo = require('./_evo');
const { BLOCKED_AVATARS } = require('../db/avatars');

function handleGetBackpack(reqObj, ctx) {
    const account = requireAccount(ctx);
    if (!account) return {};

    // Skill repair: the stock overlay copied avatar/skin/clothes but not
    // equiped_skills, leaving selected_items.slots at zero or belonging to
    // the previous character.  Normalise the whole loadout atomically.
    normalizeAccountLoadout(account);
    // Bersihkan data duplikat yang sudah terlanjur tersimpan (entri id
    // sama digabung max-menang; akun unlock-all: evo di bawah level
    // maks dibuang + equip diarahkan ke level maks). Idempoten dan
    // ikut tersimpan oleh savePlayer di bawah.
    evo.cleanAccountBackpack(account);
    // Lagu post-OB30 (913 sub-id >32000) tidak dikenal klien 1.70 dan
    // dibuang diam-diam di koleksi MUSIC; bersihkan dari backpack
    // tersimpan (grant BACKSOUNDALL lama) supaya koleksi bersih.
    if (account.backpack && Array.isArray(account.backpack.items)) {
        account.backpack.items = account.backpack.items.filter((it) => {
            const id = Number(it && it.id);
            return !(id >= 913000000 && id <= 913999999 && (id % 100000) > 32000);
        });
    }
    const wallet = ensureWallet(account);
    if (typeof ctx.savePlayer === 'function') ctx.savePlayer();

    const epBadgeId = Number(account.ep_badge_id || 1001000021);
    const epBadgeCount = Math.max(0, Number(account.ep_badge_count || 0));

    const allUnlocked = String(process.env.ALL_ITEMS_UNLOCKED || '0') === '1' || !!account.all_items_unlocked;
    const persistedItems = ensureBackpack(account);
    const persistedById = new Map();
    for (const pit of persistedItems) {
        const pid = Number(pit && pit.id);
        if (!pid) continue;
        persistedById.set(pid, pit);
    }

    const items = [];
    const pushedIds = new Set();
    if (allUnlocked) {
        const baseIds = itemsCatalog.baseIds();
        for (let i = 0; i < baseIds.length; i++) {
            const id = baseIds[i];
            // Blocked avatar items have no client profile (102000008 is
            // hidden by the reference server). Shipping the item makes
            // the client request UnlockProfile, receive no profile, and
            // surface the generic network-busy popup.
            if (BLOCKED_AVATARS.has(id)) continue;
            if (id === epBadgeId) continue;
            if (persistedById.has(id)) continue;
            if (pushedIds.has(id)) continue;
            // Evo Gun full max: hanya level maks tiap rantai yang
            // diberikan; level di bawahnya adalah data duplikat gun
            // yang sama.
            if (evo.isEvoSkin(id) && !evo.isMaxLevelSkin(id)) continue;
            pushedIds.add(id);
            items.push(itemsCatalog.baseItemAt(i));
        }
    }

    // Merge persistent account backpack items (purchased store items, redeem items, tokens, vouchers, bundles, crates).
    for (const [pid, pit] of persistedById.entries()) {
        if (BLOCKED_AVATARS.has(pid)) continue;
        if (pid === epBadgeId) continue;
        if (pushedIds.has(pid)) continue;
        const cnt = Math.max(0, Math.trunc(Number(pit.cnt || 0)));
        if (cnt <= 0) continue;
        const merged = makeInventoryItem(pid, cnt, pit.history_owned_cnt || cnt);
        merged.expire_time = Number(pit.expire_time || 0);
        merged.left_expire_time = Number(pit.left_expire_time || 0);
        pushedIds.add(pid);
        items.push(merged);
    }

    // Ensure currently equipped/selected starter & owned profile items are present in the backpack.
    const sel = account.selected_items || {};
    const profileClothes = Array.isArray(account.profile && account.profile.profiles)
        ? account.profile.profiles.flatMap((p) => [p && p.avatar_id, ...(Array.isArray(p && p.clothes) ? p.clothes : [])])
        : [];
    const extraIds = [
        sel.avatar_id,
        sel.banner_id,
        sel.head_pic,
        ...(Array.isArray(sel.clothes) ? sel.clothes : []),
        ...(Array.isArray(sel.loadouts) ? sel.loadouts : []),
        ...(Array.isArray(sel.slots) ? sel.slots : []),
        ...(Array.isArray(sel.shows) ? sel.shows : []),
        ...(Array.isArray(sel.emotes) ? sel.emotes.map((e) => (e && typeof e === 'object' ? e.emote_id : e)) : []),
        ...profileClothes
    ];
    const presentIds = new Set(items.map((it) => Number(it.id)));
    for (const rawId of extraIds) {
        let eid = Number(rawId);
        // Equip/profil lama yang masih menunjuk evo di bawah maks pada
        // akun unlock-all diarahkan ke level maks rantainya.
        if (allUnlocked && evo.isEvoSkin(eid) && !evo.isMaxLevelSkin(eid)) {
            eid = evo.chainMaxId(eid);
        }
        if (!eid || BLOCKED_AVATARS.has(eid)
            || eid === epBadgeId || presentIds.has(eid)) continue;
        // Skip small skill IDs (e.g. 106, 3606) that aren't inventory items
        if (eid < 1000000) continue;
        presentIds.add(eid);
        const found = itemsCatalog.itemFor(eid);
        items.push(found || makeInventoryItem(eid, 1, 1));
    }

    if (epBadgeCount > 0 && !presentIds.has(epBadgeId)) {
        items.push(makeInventoryItem(epBadgeId, epBadgeCount, epBadgeCount));
    }

    // Backsound dimiliki+terpilih tersinkron cloud (dedupe tanda;
    // hanya akun auth gateway, fire-and-forget/antre offline).
    try { require('../utils/socialCloud').syncBacksoundSoon(account); } catch (_) {}
    // Tanpa log per poll: http.finish sudah mencatat uid + respons penuh.
    return {
        wallet: {
            coins: wallet.coins || 0,
            gems: wallet.gems || 0
        },
        selected_items: buildSelectedItemsFull(account),
        items
    };
}

module.exports = {
  endpoint: 'GetBackpack',
  reqType: 'CSGetBackpackReq',
  resType: 'CSGetBackpackRes',
  handler: handleGetBackpack,
  // Kompatibilitas ekspor lama, dimaterialisasi hanya bila diakses.
  get BASE_ITEMS() {
    return itemsCatalog.baseIds().map((_, i) => itemsCatalog.baseItemAt(i));
  },
  get RAW_ITEM_BY_ID() {
    const map = new Map();
    for (const id of itemsCatalog.allIds()) map.set(id, itemsCatalog.itemFor(id));
    return map;
  }
};

/**
 * GetBackpack  (CSGetBackpackReq -> CSGetBackpackRes)
 * reference: get_backpack @ htpp.py:3135 — return the player's wallet,
 * selected_items (synced from the selected profile) and backpack items.
 *
 * Ported from ported_0.js (handleGetBackpack).
 *
 * Overlay Minimal+Mabar (laporan Kas 19 Des 2026, koleksi MUSIC hanya
 * sedikit + duplikat sesudah BACKSOUNDALL): dari 114 ID lagu 913 di
 * items.json, 108 adalah item post-OB30 (913033001..913047011,
 * sub-id >32000) yang tidak dikenal klien 1.70 dan dibuang diam-diam
 * saat koleksi dirender; yang benar-benar ada di klien hanya
 * 913000001..913000006. Handler ini membersihkan backpack akun dari
 * lagu post-OB30 + entri duplikat (digabung max-menang, disimpan),
 * tidak mengirim baris duplikat items.json dua kali, dan grant
 * BACKSOUNDALL kini hanya memberi lagu yang dikenal klien.
 */

'use strict';

const path = require('path');
const { requireAccount, selectedProfile, buildSelectedItems } = require('./_shared');
const {
  ensureWallet,
  ensureBackpack,
  makeInventoryItem
} = require('./_economy');
const { getShopExclusiveIds } = require('./_store_catalog');
const { getRoyaleExclusiveIds } = require('../luck_royale');
const { ensureProfileContainers } = require('../db/avatars');
const RAW_ITEMS = require(path.join(__dirname, '..', '..', 'config', 'items.json')).items;

// Exclude post-OB30 items (>32000 sub-ID) and non-wearable crate/bundle/voucher/blueprint series
// when ALL_ITEMS_UNLOCKED=1 sandbox mode is enabled.
const SKIP_PREFIXES = new Set(['400', '700', '710', '720', '801', '802', '808']);
const BASE_ITEMS = [];
const RAW_ITEM_BY_ID = new Map();
const baseSeen = new Set();
for (const item of RAW_ITEMS) {
    const id = Number(item && item.id);
    if (!Number.isFinite(id) || id <= 0) continue;
    RAW_ITEM_BY_ID.set(id, item);
    const pfx = String(id).slice(0, 3);
    if (SKIP_PREFIXES.has(pfx) || (id % 100000) > 32000) continue;
    if (baseSeen.has(id)) continue; // baris duplikat items.json: sekali saja
    baseSeen.add(id);
    BASE_ITEMS.push(item);
}

let cachedExclusivePair = null;
let cachedFilteredBase = null;
function getFilteredBaseItems(shopExclusive, royaleExclusive) {
    if (
        cachedFilteredBase &&
        cachedExclusivePair &&
        cachedExclusivePair[0] === shopExclusive &&
        cachedExclusivePair[1] === royaleExclusive
    ) {
        return cachedFilteredBase;
    }
    const next = [];
    for (const item of BASE_ITEMS) {
        const id = Number(item.id);
        if (shopExclusive.has(id) || royaleExclusive.has(id)) continue;
        next.push(item);
    }
    cachedExclusivePair = [shopExclusive, royaleExclusive];
    cachedFilteredBase = next;
    return next;
}

function handleGetBackpack(reqObj, ctx) {
    const account = requireAccount(ctx);
    if (!account) return {};

    let dirty = false;
    ensureProfileContainers(account);
    const prof = selectedProfile(account);
    if (prof) {
        account.selected_items = account.selected_items || {};
        account.selected_items.avatar_id = prof.avatar_id;
        account.selected_items.skin_color = prof.skin_color;
        account.selected_items.clothes = Array.isArray(prof.clothes) ? prof.clothes : [];
        dirty = true;
    }

    const wallet = ensureWallet(account);
    if (dirty && typeof ctx.savePlayer === 'function') ctx.savePlayer();

    const epBadgeId = Number(account.ep_badge_id || 1001000021);
    const epBadgeCount = Math.max(0, Number(account.ep_badge_count || 0));

    const allUnlocked = String(process.env.ALL_ITEMS_UNLOCKED || '0') === '1' || !!account.all_items_unlocked;
    const persistedItems = ensureBackpack(account);
    const persistedById = new Map();
    for (const pit of persistedItems) {
        const pid = Number(pit && pit.id);
        if (!pid) continue;
        const prev = persistedById.get(pid);
        if (!prev || Number(pit.cnt || 0) > Number(prev.cnt || 0)) {
            persistedById.set(pid, pit);
        }
    }
    // Bersihkan entri duplikat tersimpan (id sama berkali-kali) supaya
    // koleksi klien tidak menampilkan lagu/item yang sama berulang.
    const cleanedPersisted = [...persistedById.values()].filter((pit) => {
        const pid = Number(pit && pit.id);
        const isUnknownMusic = pid >= 913000000 && pid <= 913999999
            && (pid % 100000) > 32000;
        return !isUnknownMusic;
    });
    if (cleanedPersisted.length !== persistedItems.length) {
        account.backpack.items = cleanedPersisted;
        if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
    }

    const items = [];
    const pushedIds = new Set();
    if (allUnlocked) {
        const filteredBase = getFilteredBaseItems(new Set(), new Set());
        for (const item of filteredBase) {
            const id = Number(item.id);
            if (id === epBadgeId) continue;
            if (persistedById.has(id)) continue;
            if (pushedIds.has(id)) continue;
            pushedIds.add(id);
            items.push(item);
        }
    }

    // Merge persistent account backpack items (purchased store items, redeem items, tokens, vouchers, bundles, crates).
    for (const [pid, pit] of persistedById.entries()) {
        if (pid === epBadgeId) continue;
        if (pid >= 913000000 && pid <= 913999999 && (pid % 100000) > 32000) continue;
        const cnt = Math.max(0, Math.trunc(Number(pit.cnt || 0)));
        if (cnt <= 0) continue;
        if (pushedIds.has(pid)) continue;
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
        const eid = Number(rawId);
        if (!eid || eid === epBadgeId || presentIds.has(eid)) continue;
        // Skip small skill IDs (e.g. 106, 3606) that aren't inventory items
        if (eid < 1000000) continue;
        presentIds.add(eid);
        const found = RAW_ITEM_BY_ID.get(eid);
        items.push(found || makeInventoryItem(eid, 1, 1));
    }

    if (epBadgeCount > 0 && !presentIds.has(epBadgeId)) {
        items.push(makeInventoryItem(epBadgeId, epBadgeCount, epBadgeCount));
    }

    // Backsound dimiliki+terpilih tersinkron cloud (dedupe tanda;
    // hanya akun auth gateway, fire-and-forget/antre offline).
    try { require('../utils/socialCloud').syncBacksoundSoon(account); } catch (_) {}
    ctx.logger.info(`[backpack] GetBackpack uid=${account.uid} allUnlocked=${allUnlocked} persisted=${persistedById.size} final size=${items.length}`);
    return {
        wallet: {
            coins: wallet.coins || 0,
            gems: wallet.gems || 0
        },
        selected_items: buildSelectedItems(account),
        items
    };
}

module.exports = {
  endpoint: 'GetBackpack',
  reqType: 'CSGetBackpackReq',
  resType: 'CSGetBackpackRes',
  handler: handleGetBackpack,
  BASE_ITEMS,
  RAW_ITEM_BY_ID
};

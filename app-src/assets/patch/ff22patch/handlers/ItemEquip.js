'use strict';

/**
 * ItemEquip — item equip / fitting-slot / optional-bundle / crate-show
 * endpoints that previously had NO handler and fell through to the
 * generic stub ({}), so the client action silently did nothing:
 *
 *   ChoosePin               CSChoosePinReq               -> CSGetSelectedItemsRes
 *   ChooseGameBagShow       CSChooseGameBagShowReq       -> CSGetSelectedItemsRes
 *   ChoosePVEPrimaryWeapon  CSChoosePVEPrimaryWeaponReq  -> CSGetSelectedItemsRes
 *   ChooseRankingCards      CSChooseRankingCardsReq      -> CSGetSelectedItemsRes
 *   UnlockFittingSlot       CSUnlockFittingSlotReq       -> Empty
 *   SaveFittingSlot         CSSaveFittingSlotReq         -> CSSaveFittingSlotRes
 *   GetUnlockedFittingSlots (none)                       -> CSGetUnlockedFittingSlotsRes
 *   OpenOptionalBundle      CSOpenOptionalBundleReq      -> CSOpenBundleRes
 *   GetTreasureBox          (none)                       -> CSGetTreasureBoxRes
 *
 * Request/response shapes are taken from protocol/protos/proto.proto
 * and protocol/endpoint_map.json.  Equip handlers follow the stock
 * ChooseBanner/ChooseHeadPic pattern (persist on selected_items,
 * savePlayer, echo SelectedItems) but echo through
 * _selectedItems.buildSelectedItemsFull, because the stock builder
 * drops SelectedItems fields 10-13 (pve_primary_weapon_skin,
 * ranking_cards, pin_id, game_bag_show) — without that, the equip
 * reverted on the next GetBackpack fetch.
 *
 * Fitting slots: no unlock-cost table exists anywhere in the server
 * tree, so unlocking is free (same spirit as unlock-all) and saving
 * to a not-yet-unlocked slot unlocks it — the slot contents are the
 * only state the client can observe.  Stored as
 * account.fitting_slots = [{ slot_id, item_ids }].
 *
 * OpenOptionalBundle mirrors OpenBundle (per-account lock, repo
 * reload, consume 1 bundle, publish backpack/player updates) except
 * the player picks ONE reward: option_order indexes into the
 * bundle's reward list in config/bundle_rewards.json.  Bundles with
 * no exact reward entry fall back to the same curated outfit pack
 * OpenBundle uses, again granting only the chosen entry, plus the
 * same 25 FF Token bonus OpenBundle grants for unmapped bundles.
 * An out-of-range option_order is clamped to the last entry rather
 * than consuming the bundle for nothing.
 *
 * GetTreasureBox describes the crates the server can actually open:
 * every key of config/crate_rewards.json (the same map
 * OpenTreasureBox rolls from), with its reward pool as the preview
 * list.  award_type 1 = item, matching OpenTreasureBox's
 * exchangedAwards origin_award_type.
 */

const fs = require('fs');
const path = require('path');
const { requireAccount, nowSecs } = require('./_shared');
const { buildSelectedItemsFull } = require('./_selectedItems');
const { getRepo } = require('../db/repo');
const {
  FF_TOKEN_ID,
  withAccountLock,
  itemCount,
  addItem,
  removeItem,
  makeInventoryItem,
  publishBackpackItems,
  publishPlayerUpdated
} = require('./_economy');

function selectedOf(account) {
  if (!account.selected_items || typeof account.selected_items !== 'object') {
    account.selected_items = {};
  }
  return account.selected_items;
}

function equipScalar(field, reqField, label) {
  return function handler(reqObj, ctx) {
    const account = requireAccount(ctx);
    if (!account) return {};
    const value = Number((reqObj && reqObj[reqField]) || 0);
    selectedOf(account)[field] = value;
    if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
    ctx.logger.info(`[item] ${label} uid=${account.uid} ${field}=${value}`);
    return { items: buildSelectedItemsFull(account) };
  };
}

const handleChoosePin = equipScalar('pin_id', 'pin_id', 'ChoosePin');
const handleChooseGameBagShow = equipScalar('game_bag_show', 'game_bag_id', 'ChooseGameBagShow');
const handleChoosePVEPrimaryWeapon = equipScalar(
  'pve_primary_weapon_skin', 'primary_weapon_id', 'ChoosePVEPrimaryWeapon'
);

// CSChooseRankingCardsReq carries a single card_id while SelectedItems
// stores a list: choosing a card toggles it in/out of the shown list.
function handleChooseRankingCards(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const cardId = Number((reqObj && reqObj.card_id) || 0);
  const sel = selectedOf(account);
  const cards = Array.isArray(sel.ranking_cards)
    ? sel.ranking_cards.map(Number).filter(Boolean)
    : [];
  if (cardId) {
    const at = cards.indexOf(cardId);
    if (at >= 0) cards.splice(at, 1);
    else cards.push(cardId);
  }
  sel.ranking_cards = cards;
  if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
  ctx.logger.info(`[item] ChooseRankingCards uid=${account.uid} cards=[${cards.join(',')}]`);
  return { items: buildSelectedItemsFull(account) };
}

// --- fitting slots ---------------------------------------------------

function fittingSlotsOf(account) {
  if (!Array.isArray(account.fitting_slots)) account.fitting_slots = [];
  return account.fitting_slots;
}

function ensureFittingSlot(account, slotId) {
  const slots = fittingSlotsOf(account);
  let slot = slots.find((s) => Number(s && s.slot_id) === slotId);
  if (!slot) {
    slot = { slot_id: slotId, item_ids: [] };
    slots.push(slot);
    slots.sort((a, b) => Number(a.slot_id) - Number(b.slot_id));
  }
  if (!Array.isArray(slot.item_ids)) slot.item_ids = [];
  return slot;
}

function handleUnlockFittingSlot(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const slotId = Number((reqObj && reqObj.slot_id) || 0);
  if (slotId) {
    ensureFittingSlot(account, slotId);
    if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
    ctx.logger.info(`[item] UnlockFittingSlot uid=${account.uid} slot=${slotId}`);
  }
  return {};
}

function handleSaveFittingSlot(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const slotId = Number((reqObj && reqObj.slot_id) || 0);
  const itemIds = Array.isArray(reqObj && reqObj.item_ids)
    ? reqObj.item_ids.map(Number).filter(Boolean)
    : [];
  if (slotId) {
    ensureFittingSlot(account, slotId).item_ids = itemIds;
    if (typeof ctx.savePlayer === 'function') ctx.savePlayer();
    ctx.logger.info(
      `[item] SaveFittingSlot uid=${account.uid} slot=${slotId} items=[${itemIds.join(',')}]`
    );
  }
  return { slot_id: slotId, item_ids: itemIds };
}

function handleGetUnlockedFittingSlots(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  return {
    fitting_slot: fittingSlotsOf(account).map((s) => ({
      slot_id: Number(s.slot_id || 0),
      item_ids: Array.isArray(s.item_ids) ? s.item_ids.map(Number).filter(Boolean) : [],
      invalid_item_ids: []
    }))
  };
}

// --- optional bundle ---------------------------------------------------

const BUNDLE_REWARDS_PATH = path.resolve(__dirname, '../../config/bundle_rewards.json');
let bundleRewardsCache = null;
function getBundleRewardsMap() {
  if (bundleRewardsCache) return bundleRewardsCache;
  try {
    bundleRewardsCache = JSON.parse(fs.readFileSync(BUNDLE_REWARDS_PATH, 'utf8'));
  } catch (_) {
    bundleRewardsCache = {};
  }
  return bundleRewardsCache;
}

// Same curated fallback packs as stock OpenBundle.
const FALLBACK_PACKS = [
  [203001300, 204000940, 205000860, 211001310],
  [203001301, 204000941, 205000861, 211001311],
  [203001302, 204000942, 205000862, 211001312],
  [203001315, 204000945, 205000865, 211001316],
  [203001316, 204000946, 205000866, 214000074]
];

async function handleOpenOptionalBundle(reqObj, ctx) {
  const authenticated = requireAccount(ctx);
  if (!authenticated) return {};
  const bundleId = Number((reqObj && reqObj.item_id) || 0);
  const optionOrder = Math.max(0, Math.trunc(Number((reqObj && reqObj.option_order) || 0)));
  if (!bundleId) return {};

  return withAccountLock(authenticated.uid, async () => {
    const repo = getRepo();
    const account = (await repo.getById(authenticated.uid)) || authenticated;
    if (itemCount(account, bundleId) < 1 || !removeItem(account, bundleId, 1)) {
      return {};
    }

    const rewardMap = getBundleRewardsMap();
    const exactPack = Array.isArray(rewardMap[String(bundleId)])
      ? rewardMap[String(bundleId)].filter((rw) => Number(rw && rw.id))
      : null;
    const pack = exactPack && exactPack.length
      ? exactPack
      : FALLBACK_PACKS[bundleId % FALLBACK_PACKS.length].map((id) => ({ id, cnt: 1 }));
    const chosen = pack[Math.min(optionOrder, pack.length - 1)];
    const chosenId = Number(chosen.id);
    const chosenCnt = Math.max(1, Number(chosen.cnt || 1));

    const addList = [];
    const grantedIds = [];
    const entry = addItem(account, chosenId, chosenCnt);
    addList.push(makeInventoryItem(chosenId, chosenCnt, entry ? entry.history_owned_cnt : chosenCnt));
    grantedIds.push(chosenId);
    if (!exactPack || !exactPack.length) {
      const tokenEntry = addItem(account, FF_TOKEN_ID, 25);
      addList.push(makeInventoryItem(FF_TOKEN_ID, 25, tokenEntry ? tokenEntry.history_owned_cnt : 25));
      grantedIds.push(FF_TOKEN_ID);
    }

    await repo.save(account);
    Object.assign(authenticated, account);
    await publishBackpackItems(account, grantedIds, ctx.logger);
    await publishPlayerUpdated(account.uid, ctx.logger);
    ctx.logger.info(
      `[item] OpenOptionalBundle uid=${account.uid} bundle=${bundleId} ` +
      `option=${optionOrder} granted=${chosenId}x${chosenCnt}`
    );

    return {
      data: {
        trans_id: nowSecs(),
        add_item_list: addList,
        del_item_list: [makeInventoryItem(bundleId, 1, 1)],
        coins_delta: 0,
        gems_delta: 0
      },
      transfer_to_items: []
    };
  });
}

// --- treasure box catalogue ---------------------------------------------

const CRATE_REWARDS_PATH = path.resolve(__dirname, '../../config/crate_rewards.json');
let crateRewardsCache = null;
function getCrateRewardsMap() {
  if (crateRewardsCache) return crateRewardsCache;
  try {
    crateRewardsCache = JSON.parse(fs.readFileSync(CRATE_REWARDS_PATH, 'utf8'));
  } catch (_) {
    crateRewardsCache = {};
  }
  return crateRewardsCache;
}

function handleGetTreasureBox(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const crateMap = getCrateRewardsMap();
  const boxes = [];
  const crates = [];
  for (const [crateIdRaw, pool] of Object.entries(crateMap)) {
    const crateId = Number(crateIdRaw);
    if (!crateId || !Array.isArray(pool)) continue;
    boxes.push({
      id: crateId,
      treasure_boxes: pool
        .filter((rw) => Number(rw && rw.id))
        .map((rw) => ({
          award_id: Number(rw.id),
          is_preview: false,
          preview_avatar: 0,
          is_big_reward: false,
          award_num: Math.max(1, Number(rw.cnt || 1)),
          award_type: 1,
          icon: '',
          reward_level: 0
        }))
    });
    crates.push({ crate_id: crateId, treasure_group: [] });
  }
  ctx.logger.info(`[item] GetTreasureBox uid=${account.uid} crates=${crates.length}`);
  return { boxes, crates };
}

module.exports = {
  endpoints: [
    { endpoint: 'ChoosePin', reqType: 'CSChoosePinReq', resType: 'CSGetSelectedItemsRes', handler: handleChoosePin },
    { endpoint: 'ChooseGameBagShow', reqType: 'CSChooseGameBagShowReq', resType: 'CSGetSelectedItemsRes', handler: handleChooseGameBagShow },
    { endpoint: 'ChoosePVEPrimaryWeapon', reqType: 'CSChoosePVEPrimaryWeaponReq', resType: 'CSGetSelectedItemsRes', handler: handleChoosePVEPrimaryWeapon },
    { endpoint: 'ChooseRankingCards', reqType: 'CSChooseRankingCardsReq', resType: 'CSGetSelectedItemsRes', handler: handleChooseRankingCards },
    { endpoint: 'UnlockFittingSlot', reqType: 'CSUnlockFittingSlotReq', resType: 'Empty', handler: handleUnlockFittingSlot },
    { endpoint: 'SaveFittingSlot', reqType: 'CSSaveFittingSlotReq', resType: 'CSSaveFittingSlotRes', handler: handleSaveFittingSlot },
    { endpoint: 'GetUnlockedFittingSlots', reqType: 'Empty', resType: 'CSGetUnlockedFittingSlotsRes', handler: handleGetUnlockedFittingSlots },
    { endpoint: 'OpenOptionalBundle', reqType: 'CSOpenOptionalBundleReq', resType: 'CSOpenBundleRes', handler: handleOpenOptionalBundle },
    { endpoint: 'GetTreasureBox', reqType: null, resType: 'CSGetTreasureBoxRes', handler: handleGetTreasureBox }
  ],
  // exported for tests
  handleChoosePin,
  handleChooseGameBagShow,
  handleChoosePVEPrimaryWeapon,
  handleChooseRankingCards,
  handleUnlockFittingSlot,
  handleSaveFittingSlot,
  handleGetUnlockedFittingSlots,
  handleOpenOptionalBundle,
  handleGetTreasureBox
};

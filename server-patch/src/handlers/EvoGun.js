'use strict';

/**
 * EvoGun — the three Evo Gun (upgradable weapon skin) endpoints, which
 * previously had NO handler and fell through to the generic stub ({}):
 *
 *   GetWeaponSkinOpenTime (317)  CSGetWeaponSkinOpenTimeRes
 *   GetWeaponSkinUpgrade  (318)  CSGetWeaponSkinUpgradeReq/Res
 *   UpgradeWeaponSkin     (319)  CSUpgradeWeaponSkinReq/Res
 *
 * 318 is absent from protocol/endpoint_map.json (only cmd_map.json has
 * it), so explicit reqType/resType below are what let the router decode
 * and encode it. Chain/cost derivation lives in _evo.js (items.json +
 * WeaponSkin.csv pattern; 1 Evolution Stone 808000001, free for
 * unlock-all accounts — no per-gun token table exists in the server).
 *
 * Persistence follows the Purchase pattern: per-account lock, reload
 * from the repo inside the lock (so a retry sees the applied upgrade
 * and stays idempotent), repo.save() into accounts.state JSON in
 * lan.db, mirror onto the authenticated document, then inventory-delta
 * + player.updated pushes so lobby/match cosmetics and the LAN profile
 * snapshot hash move together (a stale phone snapshot then conflicts
 * instead of rolling the upgrade back).
 */

const { requireAccount } = require('./_shared');
const { getRepo } = require('../db/repo');
const {
  withAccountLock,
  publishBackpackItems,
  publishPlayerUpdated
} = require('./_economy');
const evo = require('./_evo');

function handleGetWeaponSkinOpenTime(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  return {
    weapon_skin_open_time_desc: evo.allSets().map((set) => ({
      weapon_set: set,
      open_time: evo.OPEN_TIME,
      open_time_stamp: evo.OPEN_TIME_STAMP,
      is_open: true
    }))
  };
}

function handleGetWeaponSkinUpgrade(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  let requested = Array.isArray(reqObj && reqObj.weapon_skin)
    ? reqObj.weapon_skin.map(Number).filter(Boolean)
    : [];
  if (!requested.length) {
    if (evo.isUnlockAll(account)) {
      // Full max: describe the max level of every chain (the grant
      // GetBackpack gives unlock-all accounts), no below-max levels.
      requested = evo.maxLevelSkins().map((s) => s.id);
    } else {
      // No ids asked: describe every evo skin the account actually owns
      // (persisted), so the upgrader can render without a prior list.
      const items = (account.backpack && Array.isArray(account.backpack.items))
        ? account.backpack.items
        : [];
      requested = items.map((it) => Number(it && it.id)).filter((id) => evo.isEvoSkin(id));
    }
  }
  const descs = [];
  const seen = new Set();
  for (const id of requested) {
    if (seen.has(id)) continue;
    seen.add(id);
    const desc = evo.upgradeDesc(account, id);
    if (desc) descs.push(desc);
  }
  return { weapon_skin_upgrade_desc: descs };
}

async function handleUpgradeWeaponSkin(reqObj, ctx) {
  const authenticated = requireAccount(ctx);
  if (!authenticated) return {};
  const skinId = Number(reqObj && reqObj.weapon_skin);

  return withAccountLock(authenticated.uid, async () => {
    const repo = getRepo();
    const account = (await repo.getById(authenticated.uid)) || authenticated;

    // Bersihkan duplikat tersimpan sekalian pada jalur grant ini;
    // upgradeSkin sendiri juga membersihkan, hasil bersihnya harus
    // ikut tersimpan walau upgrade-nya no-op.
    const cleaned = evo.cleanAccountBackpack(account);
    const outcome = evo.upgradeSkin(account, skinId);
    if (outcome.changed || cleaned.changed) {
      for (const id of cleaned.removedIds) {
        if (!outcome.touchedItemIds.includes(id)) outcome.touchedItemIds.push(id);
      }
      await repo.save(account);
      Object.assign(authenticated, account);
      if (outcome.touchedItemIds.length) {
        await publishBackpackItems(account, outcome.touchedItemIds, ctx.logger);
      }
      await publishPlayerUpdated(account.uid, ctx.logger);
    }
    ctx.logger.info(
      `[evo] UpgradeWeaponSkin uid=${account.uid} skin=${skinId} ` +
      `set=${Number(reqObj && reqObj.weapon_set) || 0} ` +
      `weapon=${Number(reqObj && reqObj.weapon_id) || 0} ` +
      `-> next=${outcome.nextId} (${outcome.reason})`
    );
    return { next_weapon_skin: outcome.nextId, reward_item: 0 };
  });
}

module.exports = {
  endpoints: [
    {
      endpoint: 'GetWeaponSkinOpenTime',
      reqType: 'Empty',
      resType: 'CSGetWeaponSkinOpenTimeRes',
      handler: handleGetWeaponSkinOpenTime
    },
    {
      endpoint: 'GetWeaponSkinUpgrade',
      reqType: 'CSGetWeaponSkinUpgradeReq',
      resType: 'CSGetWeaponSkinUpgradeRes',
      handler: handleGetWeaponSkinUpgrade
    },
    {
      endpoint: 'UpgradeWeaponSkin',
      reqType: 'CSUpgradeWeaponSkinReq',
      resType: 'CSUpgradeWeaponSkinRes',
      handler: handleUpgradeWeaponSkin
    }
  ],
  // exported for tests
  handleGetWeaponSkinOpenTime,
  handleGetWeaponSkinUpgrade,
  handleUpgradeWeaponSkin
};

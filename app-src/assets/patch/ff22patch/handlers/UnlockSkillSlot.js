'use strict';

/** UnlockSkillSlot overlay: owned catalogue profiles are materialised,
 * unlock-all accounts open passive slots for free, and the selected
 * character's slots are rebuilt after every unlock. */

const { requireAccount, nowSecs, buildAvatarProfile } = require('./_shared');
const { getRepo } = require('../db/repo');
const { getSkillSlotUnlockCost } = require('../db/avatars');
const { syncLinkedAvatarSkillSlots } = require('./_avatarSkills');
const {
  withAccountLock,
  ensureWallet,
  publishWalletUpdate,
  publishPlayerUpdated
} = require('./_economy');
const {
  ensureOwnedAvatarProfile,
  isUnlockAll,
  normalizeAccountLoadout,
  profilesOf
} = require('./_skillLoadout');

function changeData(coinsDelta = 0, gemsDelta = 0) {
  return {
    trans_id: nowSecs(),
    add_item_list: [],
    del_item_list: [],
    coins_delta: coinsDelta,
    gems_delta: gemsDelta
  };
}

async function handler(reqObj, ctx) {
  const authenticated = requireAccount(ctx);
  if (!authenticated) return {};
  const avatarId = Number((reqObj && reqObj.avatar_id) || 0);
  const slotId = Math.trunc(Number((reqObj && reqObj.slot_id) || 0));
  const currencyType = Number((reqObj && reqObj.currency_type) || 1);

  return withAccountLock(authenticated.uid, async () => {
    const repo = getRepo();
    const account = (await repo.getById(authenticated.uid)) || authenticated;
    ensureWallet(account);
    normalizeAccountLoadout(account);
    const mapProfiles = () => profilesOf(account).map(buildAvatarProfile);
    const profile = ensureOwnedAvatarProfile(account, avatarId);

    if (!profile || slotId < 1 || slotId > 3) {
      ctx.logger.warn(
        `[avatar] UnlockSkillSlot invalid uid=${account.uid} avatar=${avatarId} slot=${slotId}`
      );
      await repo.save(account);
      Object.assign(authenticated, account);
      return { change_data: changeData(), profiles: mapProfiles() };
    }

    if (isUnlockAll(account)) {
      normalizeAccountLoadout(account, { openPassiveSlots: true });
      await repo.save(account);
      Object.assign(authenticated, account);
      publishPlayerUpdated(account.uid, ctx.logger).catch(() => {});
      return { change_data: changeData(), profiles: mapProfiles() };
    }

    if (profile.equiped_skills.some((s) => Number(s.slot_id) === slotId)) {
      syncLinkedAvatarSkillSlots(profilesOf(account), avatarId);
      normalizeAccountLoadout(account);
      await repo.save(account);
      Object.assign(authenticated, account);
      return { change_data: changeData(), profiles: mapProfiles() };
    }

    let spendCoins = 0;
    let spendGems = 0;
    for (let s = 1; s <= slotId; s += 1) {
      if (profile.equiped_skills.some((e) => Number(e.slot_id) === s)) continue;
      const cost = getSkillSlotUnlockCost(avatarId, s);
      if (!cost) continue;
      if (currencyType === 2) spendGems += Number(cost.gems || 0);
      else spendCoins += Number(cost.coins || 0);
    }
    if (account.coins < spendCoins || account.gems < spendGems) {
      ctx.logger.warn(
        `[avatar] UnlockSkillSlot insufficient funds uid=${account.uid} `
        + `avatar=${avatarId} slot=${slotId} need=${spendCoins}C/${spendGems}G `
        + `have=${account.coins}C/${account.gems}G`
      );
      await repo.save(account);
      Object.assign(authenticated, account);
      return { change_data: changeData(), profiles: mapProfiles() };
    }

    account.coins -= spendCoins;
    account.gems -= spendGems;
    ensureWallet(account);
    for (let s = 1; s <= slotId; s += 1) {
      if (!profile.equiped_skills.some((e) => Number(e.slot_id) === s)) {
        profile.equiped_skills.push({ slot_id: s, skill_id: 0 });
      }
    }
    syncLinkedAvatarSkillSlots(profilesOf(account), avatarId);
    normalizeAccountLoadout(account);
    await repo.save(account);
    Object.assign(authenticated, account);
    Promise.all([
      publishWalletUpdate(account, ctx.logger),
      publishPlayerUpdated(account.uid, ctx.logger)
    ]).catch(() => {});
    ctx.logger.info(
      `[avatar] UnlockSkillSlot uid=${account.uid} avatar=${avatarId} `
      + `slot=${slotId} spent=${spendCoins}C/${spendGems}G`
    );
    return {
      change_data: changeData(-spendCoins, -spendGems),
      profiles: mapProfiles()
    };
  });
}

module.exports = {
  endpoint: 'UnlockSkillSlot',
  reqType: 'CSUnlockSkillSlotReq',
  resType: 'CSUnlockSkillSlotRes',
  handler
};

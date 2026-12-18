'use strict';

/** UnlockProfile overlay: preserve stock ownership/cost behaviour, then
 * normalise the character skill loadout and selected slots. */

const { requireAccount, nowSecs, buildAvatarProfile } = require('./_shared');
const { getRepo } = require('../db/repo');
const {
  STARTER_AVATARS,
  isAvatarId,
  ensureAvatarProfile,
  getProfileLevelCost
} = require('../db/avatars');
const {
  withAccountLock,
  ensureWallet,
  findBackpackItem,
  publishWalletUpdate,
  publishPlayerUpdated
} = require('./_economy');
const {
  isUnlockAll,
  normalizeAccountLoadout,
  profilesOf
} = require('./_skillLoadout');

async function handler(reqObj, ctx) {
  const authenticated = requireAccount(ctx);
  if (!authenticated) return {};
  const avatarId = Number((reqObj && reqObj.avatar_id) || 0);
  const requestedLevel = Number((reqObj && reqObj.unlock_level) || 1);
  const targetLevel = Math.max(1, Math.min(8, Math.trunc(requestedLevel || 1)));

  return withAccountLock(authenticated.uid, async () => {
    const repo = getRepo();
    const account = (await repo.getById(authenticated.uid)) || authenticated;
    ensureWallet(account);
    normalizeAccountLoadout(account);
    if (!isAvatarId(avatarId)) {
      return { affected_profiles: [], award_items: [] };
    }

    const profiles = profilesOf(account);
    const existing = profiles.find((p) => Number(p.avatar_id) === avatarId);
    const ownsItem = Boolean(findBackpackItem(account, avatarId))
      || STARTER_AVATARS.has(avatarId)
      || isUnlockAll(account);
    if (!existing && !ownsItem) {
      ctx.logger.warn(`[avatar] UnlockProfile denied uid=${account.uid} unowned avatar=${avatarId}`);
      await repo.save(account);
      Object.assign(authenticated, account);
      return { affected_profiles: [], award_items: [] };
    }

    let profile = existing;
    let walletChanged = false;
    let dirty = false;
    if (!profile) {
      profile = ensureAvatarProfile(account, avatarId, { unlockLevel: 1 }).profile;
      dirty = Boolean(profile);
    }
    if (profile && isUnlockAll(account)) {
      profile.unlocked_level = Math.max(Number(profile.unlocked_level || 1), 6);
      dirty = true;
    } else if (profile && targetLevel > Number(profile.unlocked_level || 1)) {
      let totalCoins = 0;
      for (let lv = Number(profile.unlocked_level || 1) + 1; lv <= targetLevel; lv += 1) {
        totalCoins += Number((getProfileLevelCost(lv) || {}).coins || 0);
      }
      if (account.coins < totalCoins) {
        ctx.logger.warn(
          `[avatar] UnlockProfile insufficient coins uid=${account.uid} `
          + `avatar=${avatarId} lv=${targetLevel} need=${totalCoins} have=${account.coins}`
        );
        normalizeAccountLoadout(account);
        await repo.save(account);
        Object.assign(authenticated, account);
        return { affected_profiles: [buildAvatarProfile(profile)], award_items: [] };
      }
      if (totalCoins > 0) {
        account.coins -= totalCoins;
        ensureWallet(account);
        walletChanged = true;
      }
      profile.unlocked_level = targetLevel;
      dirty = true;
    }

    normalizeAccountLoadout(account, { openPassiveSlots: isUnlockAll(account) });
    if (dirty || profile) {
      await repo.save(account);
      Object.assign(authenticated, account);
      const pushes = [publishPlayerUpdated(account.uid, ctx.logger)];
      if (walletChanged) pushes.push(publishWalletUpdate(account, ctx.logger));
      Promise.all(pushes).catch(() => {});
    }
    ctx.logger.info(
      `[avatar] UnlockProfile uid=${account.uid} avatar=${avatarId} `
      + `lv=${profile ? profile.unlocked_level : 0} ts=${nowSecs()}`
    );
    return {
      affected_profiles: profile ? [buildAvatarProfile(profile)] : [],
      award_items: []
    };
  });
}

module.exports = {
  endpoint: 'UnlockProfile',
  reqType: 'CSUnlockProfileReq',
  resType: 'CSUnlockProfileRes',
  handler
};

'use strict';

/**
 * EquipSkill overlay.
 *
 * The stock handler accepted any skill ID in any slot, including zero or a
 * passive skill in slot 0.  That produced a token whose skill list was
 * non-empty but omitted the character's active skill, so the match server
 * silently rejected cmd 244 in every mode.  Slot 0 is therefore repaired to
 * the character's catalogue skill; passive slots only accept owned,
 * non-duplicate catalogue skills (0 unequips).
 */

const { requireAccount, buildAvatarProfile } = require('./_shared');
const { getRepo } = require('../db/repo');
const { getAvatarSpec } = require('../db/avatars');
const { syncLinkedAvatarSkillSlots } = require('./_avatarSkills');
const { withAccountLock, publishPlayerUpdated } = require('./_economy');
const {
  canonicalSkillId,
  ensureOwnedAvatarProfile,
  isUnlockAll,
  normalizeAccountLoadout,
  ownsSkill,
  profilesOf
} = require('./_skillLoadout');

async function handleEquipSkill(reqObj, ctx) {
  const authenticated = requireAccount(ctx);
  if (!authenticated) return {};
  const avatarId = Number((reqObj && reqObj.avatar_id) || 0);
  const requestedSkillId = Number((reqObj && reqObj.skill_id) || 0);
  const slotId = Math.trunc(Number((reqObj && reqObj.slot_id) || 0));

  return withAccountLock(authenticated.uid, async () => {
    const repo = getRepo();
    const account = (await repo.getById(authenticated.uid)) || authenticated;
    normalizeAccountLoadout(account);
    const mapProfiles = () => profilesOf(account).map(buildAvatarProfile);

    const profile = ensureOwnedAvatarProfile(account, avatarId, {
      openPassiveSlots: isUnlockAll(account)
    });
    if (!profile || slotId < 0 || slotId > 3) {
      ctx.logger.warn(
        `[avatar] EquipSkill invalid uid=${account.uid} avatar=${avatarId} `
        + `skill=${requestedSkillId} slot=${slotId}`
      );
      await repo.save(account);
      Object.assign(authenticated, account);
      return { profiles: mapProfiles() };
    }

    if (slotId === 0) {
      const innate = Number(getAvatarSpec(avatarId).skillId);
      if (requestedSkillId && canonicalSkillId(requestedSkillId) !== canonicalSkillId(innate)
          && requestedSkillId !== innate) {
        ctx.logger.warn(
          `[avatar] EquipSkill refused slot0 overwrite uid=${account.uid} `
          + `avatar=${avatarId} requested=${requestedSkillId} innate=${innate}`
        );
      }
      normalizeAccountLoadout(account);
    } else {
      let slot = profile.equiped_skills.find((s) => Number(s.slot_id) === slotId);
      if (!slot && isUnlockAll(account)) {
        normalizeAccountLoadout(account, { openPassiveSlots: true });
        slot = profile.equiped_skills.find((s) => Number(s.slot_id) === slotId);
      }
      if (!slot) {
        ctx.logger.warn(
          `[avatar] EquipSkill slot locked uid=${account.uid} avatar=${avatarId} slot=${slotId}`
        );
        await repo.save(account);
        Object.assign(authenticated, account);
        return { profiles: mapProfiles() };
      }

      const innate = canonicalSkillId(getAvatarSpec(avatarId).skillId);
      let skillId = requestedSkillId ? canonicalSkillId(requestedSkillId) : 0;
      if (requestedSkillId && (!skillId || skillId === innate
          || !ownsSkill(account, skillId))) {
        ctx.logger.warn(
          `[avatar] EquipSkill refused passive uid=${account.uid} avatar=${avatarId} `
          + `skill=${requestedSkillId} slot=${slotId}`
        );
        skillId = Number(slot.skill_id || 0);
      }
      if (skillId) {
        for (const entry of profile.equiped_skills) {
          if (Number(entry.slot_id) >= 1 && Number(entry.slot_id) !== slotId
              && canonicalSkillId(entry.skill_id) === skillId) {
            entry.skill_id = 0;
          }
        }
      }
      slot.skill_id = skillId;
      syncLinkedAvatarSkillSlots(profilesOf(account), avatarId, {
        authoritativeSlot: slotId
      });
      normalizeAccountLoadout(account);
    }

    await repo.save(account);
    Object.assign(authenticated, account);
    publishPlayerUpdated(account.uid, ctx.logger).catch(() => {});
    ctx.logger.info(
      `[avatar] EquipSkill uid=${account.uid} avatar=${avatarId} `
      + `skill=${requestedSkillId} slot=${slotId}`
    );
    return { profiles: mapProfiles() };
  });
}

module.exports = {
  endpoint: 'EquipSkill',
  reqType: 'CSEquipSkillReq',
  resType: 'CSEquipSkillRes',
  handler: handleEquipSkill
};

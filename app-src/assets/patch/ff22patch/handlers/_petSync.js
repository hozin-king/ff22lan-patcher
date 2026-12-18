'use strict';

/**
 * _petSync.js — push a pet equip change into the lobby group.
 *
 * SelectPet/SelectPetSkin/SelectPetSkill/RenamePet persist over HTTP, but
 * the lobby renders the pet from GroupMemberInfo.pet_info, a snapshot
 * taken when the group was created/joined.  Without this sync the newly
 * equipped pet never appeared beside the character in the lobby (and
 * teammates kept seeing the old/no pet) until a rejoin.  The requests
 * even carry group_id for exactly this update; it was ignored.
 *
 * Best-effort: a group-sync failure must never fail the equip itself.
 * Logs are redacted to ids only (no pet name, no token).
 */

const { petLogFields } = require('./_skillLoadout');

async function syncPetToGroup(account, logger, reason) {
  const log = logger || console;
  try {
    // Lazy: tcp/groups pulls the dummy roster; HTTP handlers should not
    // pay that at module load, and this avoids any require cycle.
    const groups = require('../tcp/groups');
    const { EProtocol, EGroup } = require('../tcp/protocol');
    const group = await groups.refreshMemberPet(account);
    if (!group) {
      log.info(
        `[pet] group_sync uid=${account && account.uid} reason=${reason} `
        + `${petLogFields(account)} group=none broadcast=0`
      );
      return null;
    }
    groups.broadcast(
      group, null, EGroup.CHANGE_NTF, 'tcp.GroupInfo',
      groups.toGroupInfo(group), EProtocol.GROUP
    );
    log.info(
      `[pet] group_sync uid=${account && account.uid} reason=${reason} `
      + `${petLogFields(account)} group=${group.id} broadcast=1`
    );
    return group;
  } catch (e) {
    log.warn(
      `[pet] group_sync failed uid=${account && account.uid} `
      + `reason=${reason}: ${e && e.message}`
    );
    return null;
  }
}

module.exports = { syncPetToGroup };

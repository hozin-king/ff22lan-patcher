'use strict';

/** BatchGetSelectedProfiles overlay.  This endpoint had no handler and
 * fell through to the generic Empty stub, so batch profile lookups (lobby
 * cards for other players) always came back empty.  Return each known
 * account's normalised selected profile; unknown ids are skipped, never
 * fabricated. */

const { requireAccount, buildAvatarProfile } = require('./_shared');
const { getRepo } = require('../db/repo');
const { normalizeAccountLoadout } = require('./_skillLoadout');
const dummy = require('./_dummy');

async function handler(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return { profiles: [] };
  const ids = Array.isArray(reqObj && reqObj.account_ids)
    ? reqObj.account_ids.map(Number).filter(Boolean) : [];
  const profiles = [];
  for (const id of ids) {
    let acc = id === Number(account.uid)
      ? account
      : await getRepo().getById(id).catch(() => null);
    if (!acc && dummy.enabled() && dummy.isDummyPlayerId(id)) {
      acc = dummy.dummyAccountById(id, account.region);
    }
    if (!acc) continue;
    const selected = normalizeAccountLoadout(acc);
    if (!selected) continue;
    profiles.push({
      account_id: id,
      avatar_profile: buildAvatarProfile(selected)
    });
  }
  ctx.logger.info(
    `[avatar] BatchGetSelectedProfiles uid=${account.uid} `
    + `asked=${ids.length} found=${profiles.length}`
  );
  return { profiles };
}

module.exports = {
  endpoint: 'BatchGetSelectedProfiles',
  reqType: 'CSBatchGetProfileReq',
  resType: 'CSBatchGetProfileRes',
  handler
};

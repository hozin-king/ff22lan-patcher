'use strict';

/**
 * BatchGetSelectedProfiles nyata (v2.40 Minimal+GM).
 *
 * Stock tidak punya handler ini: jatuh ke stub Empty generik, jadi
 * kartu lobby/profil player lain selalu kosong. Kembalikan profil
 * terpilih akun asli di server host; id tak dikenal dilewati, tidak
 * dikarang, tanpa dummy/virtual. Snapshot hanya avatar terpilih —
 * friends/requests/virtual tidak ikut.
 */

const { requireAccount, buildAvatarProfile, selectedProfile } = require('./_shared');
const { getRepo } = require('../db/repo');

async function handler(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return { profiles: [] };
  const ids = Array.isArray(reqObj && reqObj.account_ids)
    ? [...new Set(reqObj.account_ids.map(Number).filter(Boolean))].slice(0, 50)
    : [];
  const profiles = [];
  for (const id of ids) {
    const acc = id === Number(account.uid)
      ? account
      : await getRepo().getById(id).catch(() => null);
    if (!acc) continue;
    const selected = selectedProfile(acc);
    if (!selected) continue;
    profiles.push({
      account_id: id,
      avatar_profile: buildAvatarProfile(selected)
    });
  }
  ctx.logger.info(
    `[social] batch-profil uid=${account.uid} diminta=${ids.length} ketemu=${profiles.length}`
  );
  return { profiles };
}

module.exports = {
  endpoint: 'BatchGetSelectedProfiles',
  reqType: 'CSBatchGetProfileReq',
  resType: 'CSBatchGetProfileRes',
  handler
};

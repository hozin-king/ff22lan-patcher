/**
 * GetAccountInfoByAccountID  (AccountIDReq -> AccountInfoBasic)
 *
 * Ported from ported_0.js (handleGetAccountInfoByAccountID). reference:
 * get_account_info_by_account_id @ htpp.py:3706 — look up an account by its uid
 * and return its AccountInfoBasic.
 */

'use strict';

const { getRepo } = require('../db/repo');
const { requireAccount, buildAccountInfoBasic, DEFAULT_REGION } = require('./_shared');
const dummy = require('./_dummy');

async function handleGetAccountInfoByAccountID(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const targetId = reqObj.account_id || 0;
  const target = targetId ? await getRepo().getById(targetId) : null;
  if (!target && dummy.enabled()) {
    const dummyAcc = dummy.dummyAccountById(targetId, account.region || DEFAULT_REGION);
    if (dummyAcc) {
      const info = buildAccountInfoBasic(dummyAcc);
      info.region = account.region || DEFAULT_REGION;
      return info;
    }
  }
  if (!target) {
    const virtualFriends = getRepo().getVirtualFriends ? await getRepo().getVirtualFriends(account.uid) : [];
    const vf = (virtualFriends || []).find((f) => Number(f.account_id) === Number(targetId));
    if (vf) {
      return {
        account_id: Number(vf.account_id),
        account_type: 65,
        nickname: String(vf.nickname || 'Fake Friend'),
        external_id: '',
        region: account.region || DEFAULT_REGION,
        level: Number(vf.level) || 67,
        exp: 0,
        external_type: 0,
        external_name: '',
        external_icon: '',
        banner_id: 901000036,
        head_pic: Number(vf.portrait) || 902000011,
        clan_name: '',
        rank: 1,
        ranking_points: 1000,
        role: 64,
        has_elite_pass: false,
        badge_cnt: 0,
        badge_id: 0,
        season_id: 1,
        liked: 68,
        is_deleted: false,
        show_rank: true,
        last_login_at: vf.online === false ? 0 : Math.floor(Date.now() / 1000),
        external_uid: 0,
        return_at: 0
      };
    }
    ctx.logger.warn(`[ported_0] GetAccountInfoByAccountID: uid=${targetId} not found`);
    return {};
  }
  const info = buildAccountInfoBasic(target);
  // Present the searched player in the REQUESTER's region so the client's add-friend
  // "same region" gate passes. This is a single-server deployment (one shared world),
  // but region is per-account (ChooseRegion / IP), so a cross-region search would
  // otherwise be blocked from friending. `account.region || DEFAULT_REGION` mirrors
  // exactly what GetLoginData handed the client as its own local region.
  info.region = account.region || DEFAULT_REGION;
  return info;
}

module.exports = {
  endpoint: 'GetAccountInfoByAccountID',
  reqType: 'AccountIDReq',
  resType: 'AccountInfoBasic',
  handler: handleGetAccountInfoByAccountID
};

/**
 * GetClanMembers  (-> ClanMemberListWithAccountInfo)
 *
 * Ported from ported_8.js (handleGetClanMembers).
 * reference: empty stub @ py 6029. Build the member list from the caller's clan
 * doc if present, otherwise return an empty list.
 */

'use strict';

const { getRepo } = require('../db/repo');
const { requireAccount, accountToBasic } = require('./_shared');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');

async function handleGetClanMembers(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const clan = account.clan || {};
  const clanId = reqObj.clan_id || clan.id || 0;

  // FF22_DUMMY: dummy guild members (plus the caller when they joined it).
  if (dummy.enabled() && dummy.isDummyClanId(clanId)) {
    const rows = dummy.dummyClanMemberRows(clanId, account.region) || [];
    const member_list = rows.map((r) => ({
      basic_info: accountToBasic(r.account),
      clan_id: Number(clanId),
      member_type: r.member_type,
      region: account.region || r.account.region || '',
      honor_point: r.honor_point,
      race_point: r.race_point
    }));
    // Applicants this caller approved / dummies they invited into the
    // guild appear as extra members in the caller's view.
    const seated = new Set(member_list.map((m) => Number(m.basic_info.account_id)));
    for (const extraId of activity.clanExtraMemberIds(account, clanId)) {
      if (seated.has(extraId)) continue;
      const extra = dummy.dummyAccountById(extraId, account.region);
      if (!extra) continue;
      member_list.push({
        basic_info: accountToBasic(extra),
        clan_id: Number(clanId),
        member_type: dummy.MEMBER_TYPE.NORMAL,
        region: account.region || extra.region || '',
        honor_point: 0,
        race_point: 0
      });
    }
    if (dummy.callerJoinedClan(account, clanId)) {
      member_list.push({
        basic_info: accountToBasic(account),
        clan_id: Number(clanId),
        member_type: dummy.MEMBER_TYPE.NORMAL,
        region: account.region || '',
        honor_point: 0,
        race_point: 0
      });
    }
    return { member_list };
  }
  const members = Array.isArray(clan.members) ? clan.members : [];

  const memberIds = members
    .map((m) => (typeof m === 'object' ? m.account_id || m.uid : m))
    .filter(Boolean);
  const accById = new Map((await getRepo().getByIds(memberIds)).map((a) => [Number(a.uid), a]));

  const member_list = [];
  for (const m of members) {
    const memberId = typeof m === 'object' ? m.account_id || m.uid : m;
    const acc = memberId ? accById.get(Number(memberId)) : null;
    member_list.push({
      basic_info: acc ? accountToBasic(acc) : { account_id: memberId || 0 },
      clan_id: clanId,
      member_type: (typeof m === 'object' && m.member_type) || 0,
      region: acc ? acc.region || '' : ''
    });
  }
  return { member_list };
}

module.exports = {
  endpoint: 'GetClanMembers',
  reqType: null,
  resType: null,
  handler: handleGetClanMembers
};

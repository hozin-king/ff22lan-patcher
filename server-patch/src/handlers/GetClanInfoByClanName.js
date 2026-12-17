/**
 * GetClanInfoByClanName  (CSClanNameReq -> ClanInfo)  [resolved]
 *
 * Ported verbatim from ported_7.js (emptyStub('GetClanInfoByClanName')).
 * reference: handle_GetClanInfoByClanName @ htpp.py:6019 — empty stub. Faithful
 * port = default-constructed resType.
 */

'use strict';

const { requireAccount } = require('./_shared');
const dummy = require('./_dummy');

function handler(reqObj, ctx) {
  // FF22_DUMMY: exact (then fuzzy) dummy guild match by name.
  const account = requireAccount(ctx);
  if (account && dummy.enabled()) {
    const name = String((reqObj && reqObj.clan_name) || '').trim();
    const hits = dummy.searchDummyClans(name, account);
    const exact = hits.find((c) => c.clan_name.toLowerCase() === name.toLowerCase());
    if (exact || hits.length) return exact || hits[0];
  }
  ctx.logger.info('[ported_7] GetClanInfoByClanName -> default res');
  return {};
}

module.exports = {
  endpoint: 'GetClanInfoByClanName',
  reqType: 'CSClanNameReq',
  resType: 'ClanInfo',
  handler
};

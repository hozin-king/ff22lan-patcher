/**
 * RequestAddingFriend  (CSFriendReq -> Empty)
 *
 * Ported verbatim from ported_2.js (handleRequestAddingFriend).
 * reference: @6593 — add the adder to the addee's `requests` list (dedup),
 * persisting on the target account. No real-time REQUEST_NTF push
 * (dimatikan v2.23.0, lihat di bawah); klien membaca daftar via HTTP.
 */

'use strict';

const { getRepo } = require('../db/repo');
const { requireAccount } = require('./_shared');
const dummy = require('./_dummy');

async function handleRequestAddingFriend(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const adder = reqObj.adder || account.uid;
  const addee = reqObj.addee;
  if (!adder || !addee) return {};

  if (dummy.enabled() && dummy.isDummyPlayerId(addee)) {
    // Dummy players auto-accept: they simply (re)appear in the friend list.
    if (dummy.unhideDummyFriend(account, addee)) ctx.savePlayer();
    ctx.logger.info(`[dummy] RequestAddingFriend ${adder} -> dummy ${addee} (auto-accept)`);
    return {};
  }

  await getRepo().addRequest(addee, adder);
  ctx.logger.info(`[ported_2] RequestAddingFriend ${adder} -> ${addee}`);

  // Push REQUEST_NTF (protocol=6 cmd=1) SENGAJA tidak dikirim sejak
  // v2.23.0: push AccountInfoBasic ini yang mendahului ProtoException
  // deserialisasi TCP di log perangkat 18 dan 19 Des. Penerima tetap
  // membaca request lewat HTTP GetFriendRequestList.
  return {};
}

module.exports = {
  endpoint: 'RequestAddingFriend',
  reqType: 'CSFriendReq',
  resType: 'Empty',
  handler: handleRequestAddingFriend
};

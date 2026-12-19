/**
 * RequestAddingFriend  (CSFriendReq -> Empty)
 *
 * Ported verbatim from ported_2.js (handleRequestAddingFriend).
 * reference: @6593 — add the adder to the addee's `requests` list (dedup),
 * persisting on the target account. Then, if the addee is online, push a
 * real-time friend-request notification to their gateway (cross-layer).
 */

'use strict';

const { getRepo } = require('../db/repo');
const { requireAccount } = require('./_shared');
const { logEvent } = require('../utils/eventLog');

async function handleRequestAddingFriend(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const adder = Number(reqObj.adder || account.uid);
  const addee = Number(reqObj.addee || 0);
  if (!adder || !addee || adder === addee) return {};
  // Hanya akun asli di server host yang bisa dimintai teman.
  const target = await getRepo().getById(addee).catch(() => null);
  if (!target) {
    ctx.logger.warn(`[social] tambah-teman uid=${adder} -> ${addee} ditolak: akun tidak ada di host`);
    return {};
  }
  await getRepo().addRequest(addee, adder);
  ctx.logger.info(`[social] tambah-teman uid=${adder} -> ${addee} (menunggu konfirmasi, dibaca via GetFriendRequestList)`);
  try { logEvent('social', 'friend-request', { uid: adder, peer: addee }); } catch (_) {}
  // REQUEST_NTF (protocol=6 cmd=1) SENGAJA tidak dikirim: push
  // AccountInfoBasic itu mendahului ProtoException deserialisasi TCP
  // di log perangkat 18-19 Des (overlay penuh v2.23 mematikannya).
  // Penerima membaca permintaan lewat HTTP saat membuka daftar teman.
  return {};
}

module.exports = {
  endpoint: 'RequestAddingFriend',
  reqType: 'CSFriendReq',
  resType: 'Empty',
  handler: handleRequestAddingFriend
};

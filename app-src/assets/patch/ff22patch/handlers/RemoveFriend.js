/**
 * RemoveFriend  (CSRemoveFriendReq -> CSRemoveFriendRes)
 *
 * Ported from ported_0.js (handleRemoveFriend).
 * reference: handle_RemoveFriend @ htpp.py:5810 — empty stub. We drop the friendship
 * on BOTH sides (relational removeFriendship; the old blob version was one-sided and
 * could desync) and echo the ids back.
 */

'use strict';

const { requireAccount, DEFAULT_REGION } = require('./_shared');
const { getRepo } = require('../db/repo');
const { getBus } = require('../bus/instance');
const { lookup } = require('../protocol/protos');
const { EProtocol, EFriend } = require('../tcp/protocol');
const dummy = require('./_dummy');

async function handleRemoveFriend(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};

  const remover = reqObj.remover || account.uid;
  const removee = reqObj.removee || 0;
  const region = account.region || DEFAULT_REGION;
  const res = { remover, removee, lock_region: region, noti_region: region };

  if (removee && dummy.enabled() && dummy.isDummyPlayerId(removee)) {
    // Dummy friend: hide it for this account only (idempotent, reversible
    // via RequestAddingFriend). No DB row exists for the dummy itself.
    if (dummy.hideDummyFriend(account, removee)) ctx.savePlayer();
    return res;
  }

  if (removee) {
    const virtual = getRepo().getVirtualFriends ? await getRepo().getVirtualFriends(account.uid) : [];
    const isVirtual = (virtual || []).some((f) => Number(f.account_id) === Number(removee));
    if (isVirtual && getRepo().removeVirtualFriend) {
      await getRepo().removeVirtualFriend(account.uid, Number(removee));
    } else {
      await getRepo().removeFriendship(account.uid, Number(removee));
      // Best-effort live sync: notify the removed online player so their UI drops us immediately.
      try {
        const bus = getBus();
        if (bus && Number(removee) !== Number(account.uid) && (await bus.getNode(Number(removee)))) {
          const T = lookup('CSRemoveFriendRes');
          if (T) {
            const content = Buffer.from(T.encode(T.fromObject(res)).finish());
            await bus.publishPS('gw.push', 'GatewayPush', {
              target_account_id: Number(removee),
              protocol: EProtocol.FRIEND,
              cmd: EFriend.REMOVE_NTF,
              content
            });
            ctx.logger.info(`[ported_0] pushed REMOVE_NTF -> uid=${removee} (remover=${remover})`);
          }
        }
      } catch (err) {
        ctx.logger.warn(`[ported_0] remove-friend push failed: ${err.message}`);
      }
    }
  }
  return res;
}

module.exports = {
  endpoint: 'RemoveFriend',
  reqType: 'CSRemoveFriendReq',
  resType: 'CSRemoveFriendRes',
  handler: handleRemoveFriend
};

/**
 * GetFriend  (-> AccountFriendRes)
 *
 * Ported from ported_8.js (handleGetFriend). reference: get_friend @
 * htpp.py:7073 — load the caller's friend id list, fetch each friend's account,
 * map to AccountInfoWithPresence (accountToPresence, now in _shared).
 *
 * (registered with no explicit types in the source, so reqType/resType are null
 * and resolved from endpoint_map.json by the router.)
 */

'use strict';

const { requireAccount, accountToPresence } = require('./_shared');
const { getRepo } = require('../db/repo');
const { getBus } = require('../bus/instance');
const { logEvent } = require('../utils/eventLog');

async function handler(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const now = Math.floor(Date.now() / 1000);

  const ids = await getRepo().getFriendIds(account.uid);
  // virtual_friends TIDAK ditampilkan: roster palsu stock bocor ke
  // daftar teman nyata host/guest. Hanya akun asli server host.
  const virtualIds = new Set(
    (Array.isArray(account.virtual_friends) ? account.virtual_friends : [])
      .map((f) => Number(f && f.account_id)).filter(Boolean));
  const realIds = ids.filter((id) => !virtualIds.has(Number(id)));
  const accts = await getRepo().getByIds(realIds);

  // Cross-layer presence: the TCP gateway (a DIFFERENT process) writes presence:<uid>
  // while a client's notification channel is connected, so here we can tell which
  // friends are actually online. Best-effort — a bus/Redis hiccup falls back to
  // "offline" and never breaks the friend list.
  let onlineSet = new Set();
  try {
    const bus = getBus();
    if (bus && ids.length) {
      // Offline/bus macet: presence kosong cepat (300 ms), daftar
      // teman dari DB lokal tetap tampil, lobby tidak terblokir.
      const nodes = await Promise.race([
        bus.getNodes(ids),
        new Promise((resolve) => setTimeout(() => resolve({}), 300))
      ]);
      onlineSet = new Set(Object.keys(nodes || {}).map(Number));
    }
  } catch (err) {
    ctx.logger.warn(`[ported] GetFriend presence lookup failed: ${err.message}`);
  }

  const friends = accts.map((acc) => {
    const p = accountToPresence(acc, now);
    // update_time is the "last active" presence signal: keep `now` for online
    // friends; for offline ones use their real last-login so the client shows them
    // offline / "last seen" instead of perpetually active.
    if (!onlineSet.has(acc.uid)) p.update_time = p.last_login_at || 0;
    return p;
  });

  ctx.logger.info(`[social] daftar-teman uid=${account.uid} -> ${friends.length} teman (${onlineSet.size} online)`);
  try { logEvent('social', 'friend-list', { uid: account.uid, friends: friends.length, online: onlineSet.size }); } catch (_) {}
  // Tab bintang = teman yang sedang online nyata (presence gateway).
  const star_friends = friends
    .filter((f) => onlineSet.has(Number(f.account_id)))
    .slice(0, 8)
    .map((f) => Number(f.account_id));
  const friends_alias_info = Object.entries(account.ff22_friend_alias || {})
    .filter(([, alias]) => typeof alias === 'string' && alias)
    .map(([id, alias]) => ({ account_id: Number(id), alias }));
  return { friends, star_friends, friends_alias_info };
}

module.exports = {
  endpoint: 'GetFriend',
  reqType: null,
  resType: null,
  handler
};

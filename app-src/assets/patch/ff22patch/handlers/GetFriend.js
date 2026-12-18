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
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');

async function handler(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  // FF22_DUMMY: materialise periodic activity (likes / friend request /
  // invite) on this poll.
  if (dummy.enabled()) await activity.touch(ctx);
  const now = Math.floor(Date.now() / 1000);

  const ids = await getRepo().getFriendIds(account.uid);
  const virtualFriends = getRepo().getVirtualFriends ? await getRepo().getVirtualFriends(account.uid) : [];
  const virtualIds = new Set((virtualFriends || []).map((f) => Number(f.account_id)));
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
      onlineSet = new Set(Object.keys(await bus.getNodes(ids)).map(Number));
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

  // Virtual friends are local server-side roster entries. They do not require a
  // real account/session, but are encoded exactly like normal friend rows so the
  // client can render them and show them online when requested.
  for (const f of (virtualFriends || [])) {
    friends.push({
      account_id: Number(f.account_id),
      account_type: 65,
      nickname: String(f.nickname || 'Fake Friend'),
      external_id: '',
      external_name: '',
      external_type: 0,
      region: String(f.region || account.region || ''),
      portrait: String(f.portrait || '902000011'),
      level: Number(f.level) || 67,
      exp: 0,
      update_time: f.online === false ? 0 : now,
      rank: 1,
      ranking_points: 1000,
      banner_id: 901000036,
      head_pic: Number(f.portrait) || 902000011,
      clan_name: '',
      has_elite_pass: false,
      badge_cnt: 0,
      badge_id: 0,
      is_deleted: false,
      show_rank: true,
      last_login_at: f.online === false ? 0 : now,
      external_uid: 0
    });
  }
  // FF22_DUMMY: dummy players as friends (minus ones this account removed).
  // Deduped against real + virtual friends so ids never appear twice.
  let dummyCount = 0;
  if (dummy.enabled()) {
    // The dummy with a pending friend request is not a friend yet.
    const pendingId = activity.pendingFriendRequestId(account);
    const seen = new Set(friends.map((f) => Number(f.account_id)));
    for (const acc of dummy.visibleDummyAccounts(account)) {
      if (Number(acc.uid) === pendingId) continue;
      if (seen.has(Number(acc.uid))) continue;
      const p = accountToPresence(acc, now);
      if (!acc.ff22_dummy_online) p.update_time = p.last_login_at || 0;
      friends.push(p);
      seen.add(Number(acc.uid));
      dummyCount += 1;
    }
  }
  ctx.logger.info(`[ported] GetFriend uid=${account.uid} -> ${friends.length} friends (${onlineSet.size} online, ${virtualFriends.length} virtual, ${dummyCount} dummy)`);
  // Star (favourite) tab + aliases: star = friends online right now (real
  // presence or dummy-online), so the star tab is alive instead of empty;
  // aliases are the caller's own SetFriendAlias entries.
  const star_friends = friends
    .filter((f) => Number(f.update_time) >= now - 60)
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

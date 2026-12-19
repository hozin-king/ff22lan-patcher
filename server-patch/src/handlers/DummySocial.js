'use strict';

/**
 * DummySocial — endpoints that were generic stubs (src/handlers/_stubs.js)
 * and now serve the FF22_DUMMY guilds/players:
 *
 *   FuzzySearchClanByName  CSClanNameReq -> CSClanInfoBundleRes
 *   GetRandomClanList      (none)        -> CSClanInfoBundleRes
 *   GetClanInfoByClanID    CSClanInfoReq -> ClanInfo
 *   GetClanApplicantListByClanID CSClanIDReq -> AccountInfoBasicBundleRes
 *   RequestJoinClan        CSJoinClanReq -> Empty
 *   GetRecommendedFriend   Empty         -> CSGetRecommendedFriendRes
 *   GetClanNews            CSGetClanNewsReq -> CSClanNewsRes
 *   InviteToClan           CSInviteToClanReq -> Empty (dummy invitee accepts)
 *   ApproveJoinClanInvitation CSProcessInviteToClanReq -> CSProcessInviteToClanRes
 *   FriendInvite           CSFriendInviteReq -> Empty (dummy inviter ack)
 *   SendMatchLikeInfo      CSSendMatchLikeInfoReq -> same (like, deduped)
 *
 * Simulated activity (likes / friend requests / invites / applicants / news)
 * lives in _dummy_activity.js; see its header for cadence + safety rules.
 *
 * With FF22_DUMMY off every handler returns {} exactly like the generic
 * stub it replaces, so registering this module is behaviour-neutral.
 *
 * RequestJoinClan safety: joining a dummy guild only writes the caller's
 * own clan field, and only when the caller is not already in a REAL guild
 * (a real membership is never overwritten). Re-joining the same dummy guild
 * is a no-op (idempotent). QuitClan (existing handler) leaves again.
 */

const { requireAccount, accountToPresence, buildAccountInfoBasic, DEFAULT_REGION } = require('./_shared');
const { getRepo } = require('../db/repo');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');
const { logEvent } = require('../utils/eventLog');

function handleFuzzySearchClanByName(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const infos = dummy.searchDummyClans(reqObj && reqObj.clan_name, account);
  ctx.logger.info(`[dummy] FuzzySearchClanByName "${(reqObj && reqObj.clan_name) || ''}" -> ${infos.length} guilds`);
  return { infos };
}

function handleGetRandomClanList(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  // Deterministic "random" list: all dummy guilds, best honor first.
  const infos = dummy.dummyClanInfos(account)
    .sort((a, b) => b.honor_point - a.honor_point);
  ctx.logger.info(`[dummy] GetRandomClanList -> ${infos.length} guilds`);
  return { infos };
}

function handleGetClanInfoByClanID(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const info = dummy.dummyClanInfoById(reqObj && reqObj.clan_id, account);
  if (info) return info;
  // The caller's own real guild: answer from their stored clan doc so the
  // clan page also works for a guild the caller created with CreateClan.
  const clan = account.clan || {};
  if (clan.id && Number(clan.id) === Number(reqObj && reqObj.clan_id)) {
    return {
      clan_id: Number(clan.id),
      clan_name: clan.name || '',
      captain_id: Number(clan.captain_id || account.uid),
      clan_level: Number(clan.level) || 1,
      capacity: Number(clan.capacity) || 50,
      member_num: Array.isArray(clan.members) ? clan.members.length : 1,
      entry_level: 1,
      entry_type: 2,
      announcement: clan.announcement || '',
      slogan: clan.slogan || '',
      region: account.region || '',
      honor_point: Number(clan.points || clan.honor_point || 0)
    };
  }
  return {};
}

function handleGetClanApplicantListByClanID(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  // Rotating dummy applicants (from other dummy guilds), minus ones this
  // caller already approved/declined. See _dummy_activity.clanApplicants.
  const infos = activity.clanApplicants(account, reqObj && reqObj.clan_id).map((acc) => {
    const info = buildAccountInfoBasic(acc);
    info.region = account.region || DEFAULT_REGION;
    return info;
  });
  ctx.logger.info(`[dummy] GetClanApplicantListByClanID clan=${reqObj && reqObj.clan_id} -> ${infos.length} applicants`);
  return { infos };
}

function handleGetClanNews(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const clanId = Number((reqObj && reqObj.clan_id) || (account.clan && account.clan.id) || 0);
  const news = activity.clanNews(account, clanId);
  ctx.logger.info(`[dummy] GetClanNews clan=${clanId} -> ${news.length} items`);
  return { news };
}

// Join a dummy guild (shared by RequestJoinClan + ApproveJoinClanInvitation).
// Returns true when the caller is in the guild afterwards.
function joinDummyClan(account, clanId, ctx) {
  const info = dummy.dummyClanInfoById(clanId, account);
  if (!info) return false;
  const current = account.clan || {};
  if (Number(current.id) === clanId) return true; // already in: idempotent
  if (current.id && !dummy.isDummyClanId(current.id)) {
    ctx.logger.warn(`[dummy] join clan uid=${account.uid} refused: already in real clan ${current.id}`);
    return false;
  }
  const rows = dummy.dummyClanMemberRows(clanId, account.region) || [];
  account.clan = {
    id: clanId,
    name: info.clan_name,
    role: 'member',
    rank: 0,
    points: info.honor_point,
    members: [...rows.map((r) => r.account.uid), account.uid],
    level: info.clan_level,
    capacity: info.capacity,
    captain_id: info.captain_id,
    honor_point: info.honor_point,
    ff22_dummy: true
  };
  ctx.savePlayer();
  ctx.logger.info(`[dummy] uid=${account.uid} joined dummy clan ${clanId} "${info.clan_name}"`);
  return true;
}

function handleInviteToClan(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const inviteeId = Number(reqObj && reqObj.invitee_id);
  // Only dummy invitees are simulated (they accept). A real invitee keeps
  // the original stub behaviour: there is no real clan-invite store.
  if (!dummy.isDummyPlayerId(inviteeId)) return {};
  const clanId = Number(account.clan && account.clan.id);
  if (!dummy.isDummyClanId(clanId)) {
    ctx.logger.info(`[dummy] InviteToClan uid=${account.uid} -> dummy ${inviteeId} ignored: caller not in a dummy guild`);
    return {};
  }
  if (activity.decideApplicant(account, clanId, inviteeId, true)) ctx.savePlayer();
  ctx.logger.info(`[dummy] InviteToClan uid=${account.uid} -> dummy ${inviteeId} accepted into clan ${clanId}`);
  return {};
}

function handleApproveJoinClanInvitation(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const clanId = Number(reqObj && reqObj.clan_id);
  const inviterId = Number(reqObj && reqObj.inviter_id);
  if (!dummy.isDummyClanId(clanId)) return {}; // real guild: original stub
  if (inviterId && !dummy.isDummyPlayerId(inviterId)) return {};
  joinDummyClan(account, clanId, ctx);
  // CSProcessInviteToClanRes only carries a clan channel secret; we do not
  // fabricate one (chat channels here need no secret). Empty = default res.
  return {};
}

function handleFriendInvite(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  const inviterId = Number(reqObj && reqObj.inviter_id);
  if (dummy.isDummyPlayerId(inviterId)) {
    ctx.logger.info(`[dummy] FriendInvite from dummy ${inviterId} -> uid=${account.uid} (ack)`);
  }
  return {};
}

/**
 * SendMatchLikeInfo: the caller likes match teammates. Dummy receivers are
 * recorded on the caller (their displayed liked count is deterministic);
 * real receivers get +1 liked on their own document. Deduped per
 * (match, receiver) on the caller so re-sends cannot farm likes.
 */
async function handleSendMatchLikeInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const receivers = (Array.isArray(reqObj && reqObj.like_receiver_list)
    ? reqObj.like_receiver_list : []).slice(0, 10);
  // v2.37: like pemain asli selalu dicatat (spectate/hasil match),
  // tidak lagi digerbang dummy. Penerima dummy hanya saat dummy aktif.
  const matchKey = Number(reqObj && reqObj.match_id) || `bucket${activity.bucket()}`;
  let changed = false;
  let granted = 0;
  for (const r of receivers) {
    const receiverId = Number(r && r.account_id);
    if (!receiverId || receiverId === Number(account.uid)) continue;
    if (dummy.isDummyPlayerId(receiverId) && !dummy.enabled()) continue;
    if (!activity.recordSentLike(account, `${matchKey}:${receiverId}`)) continue;
    changed = true;
    granted += 1;
    logEvent('battle', 'like', {
      from: Number(account.uid), to: receiverId, match_id: matchKey,
      via: 'SendMatchLikeInfo'
    });
    if (!dummy.isDummyPlayerId(receiverId)) {
      try {
        const target = await getRepo().getById(receiverId);
        if (target) {
          target.liked = Math.max(0, Number(target.liked || 0)) + 1;
          await getRepo().save(target);
        }
      } catch (e) {
        ctx.logger.warn(`[dummy] SendMatchLikeInfo save receiver ${receiverId} failed: ${e.message}`);
      }
    }
  }
  if (changed) ctx.savePlayer();
  ctx.logger.info(`[dummy] SendMatchLikeInfo uid=${account.uid} match=${matchKey} receivers=${receivers.length} granted=${granted}`);
  return {
    match_id: Number(reqObj && reqObj.match_id) || 0,
    game_mode: Number(reqObj && reqObj.game_mode) || 0,
    match_mode: Number(reqObj && reqObj.match_mode) || 0,
    like_receiver_list: receivers.map((r) => ({
      account_id: Number(r && r.account_id) || 0,
      region: (r && r.region) || account.region || ''
    }))
  };
}

function handleRequestJoinClan(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  joinDummyClan(account, Number(reqObj && reqObj.clan_id), ctx);
  return {};
}

async function handleGetRecommendedFriend(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account || !dummy.enabled()) return {};
  await activity.touch(ctx);
  const pendingId = activity.pendingFriendRequestId(account);
  const now = Math.floor(Date.now() / 1000);
  const rand_friend_list = dummy.visibleDummyAccounts(account)
    .filter((acc) => Number(acc.uid) !== pendingId)
    .map((acc) => {
    const p = accountToPresence(acc, now);
    if (!acc.ff22_dummy_online) p.update_time = p.last_login_at || 0;
    return p;
  });
  return { rand_friend_list, common_friend_list: [] };
}

module.exports = {
  endpoints: [
    { endpoint: 'FuzzySearchClanByName', reqType: 'CSClanNameReq', resType: 'CSClanInfoBundleRes', handler: handleFuzzySearchClanByName },
    { endpoint: 'GetRandomClanList', reqType: 'Empty', resType: 'CSClanInfoBundleRes', handler: handleGetRandomClanList },
    { endpoint: 'GetClanInfoByClanID', reqType: 'CSClanInfoReq', resType: 'ClanInfo', handler: handleGetClanInfoByClanID },
    { endpoint: 'GetClanApplicantListByClanID', reqType: 'CSClanIDReq', resType: 'AccountInfoBasicBundleRes', handler: handleGetClanApplicantListByClanID },
    { endpoint: 'RequestJoinClan', reqType: 'CSJoinClanReq', resType: 'Empty', handler: handleRequestJoinClan },
    { endpoint: 'GetRecommendedFriend', reqType: 'Empty', resType: 'CSGetRecommendedFriendRes', handler: handleGetRecommendedFriend },
    { endpoint: 'GetClanNews', reqType: 'CSGetClanNewsReq', resType: 'CSClanNewsRes', handler: handleGetClanNews },
    { endpoint: 'InviteToClan', reqType: 'CSInviteToClanReq', resType: 'Empty', handler: handleInviteToClan },
    { endpoint: 'ApproveJoinClanInvitation', reqType: 'CSProcessInviteToClanReq', resType: 'CSProcessInviteToClanRes', handler: handleApproveJoinClanInvitation },
    { endpoint: 'FriendInvite', reqType: 'CSFriendInviteReq', resType: 'Empty', handler: handleFriendInvite },
    { endpoint: 'SendMatchLikeInfo', reqType: 'CSSendMatchLikeInfoReq', resType: 'CSSendMatchLikeInfoReq', handler: handleSendMatchLikeInfo }
  ]
};

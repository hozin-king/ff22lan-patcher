'use strict';

/**
 * Test for the FF22_DUMMY social simulation (_dummy_activity + handlers).
 * Run AFTER applying the overlay onto a copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/dummy-social.test.js
 *
 * Throwaway SQLite + embedded bus + mock ctx/gateway; no real account, no
 * network. Covers: periodic likes (idempotent per bucket), rotating friend
 * requests (accept/decline/expire), group/room invites, guild news +
 * applicants, dummy mail/marquee, HTTP+TCP room list, dummy room join,
 * group invite/accept/join with dummies, chat + like-msg pushes, and
 * flag-off behaviour. Exits non-zero on the first failed assertion.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
process.env.FF22_DUMMY_CHAT_DELAY_MS = '0';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-dummy-social-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const dummy = require('../src/handlers/_dummy');
const { getBus } = require('../src/bus/instance');
const { EProtocol } = require('../src/tcp/protocol');
const activity = require('../src/handlers/_dummy_activity');
const { lookup } = require('../src/protocol/protos');

const logger = { info() {}, warn() {}, error() {} };
function makeAccount(overrides = {}) {
  return Object.assign({
    uid: 10000001, account_id: 10000001, nickname: 'KasReal', region: 'ID',
    level: 30, exp: 0, liked: 10, ranking_points: 1500, max_ranking_points: 1500,
    selected_items: { avatar_id: 101000001, banner_id: 901000036, head_pic: 902000011, clothes: [], slots: [], shows: [] },
    profile: { profiles: [{ avatar_id: 101000001, is_selected: true, clothes: [], equiped_skills: [] }] },
    clan: { id: 0, name: null, role: 'none', rank: 0, points: 0, members: [] },
    friends: [], virtual_friends: [], requests: [], mails: []
  }, overrides);
}
function makeCtx(account, extra = {}) {
  const ctx = {
    account, logger, saves: 0, ret: 0,
    savePlayer() { ctx.saves += 1; return account; },
    ...extra
  };
  return ctx;
}
function roundTrip(typeName, obj) {
  const T = lookup(typeName);
  assert.ok(T, `proto type ${typeName} must resolve`);
  const bytes = T.encode(T.fromObject(obj)).finish();
  assert.ok(bytes.length > 0, `${typeName} must encode non-empty`);
  return T.toObject(T.decode(bytes), { longs: Number, enums: Number, defaults: true });
}
const PERIOD = activity.periodMs();
const T0 = Math.floor(Date.now() / PERIOD) * PERIOD + 1000; // inside a bucket

(async () => {
  // --- periodic likes: granted once per bucket, never back-filled ----------
  const acc = makeAccount();
  const ev1 = activity.ensureSocial(acc, T0);
  assert.ok(ev1.likesGranted >= 1 && ev1.likesGranted <= 3, '1-3 likes per bucket');
  assert.strictEqual(acc.liked, 10 + ev1.likesGranted);
  assert.ok(ev1.likeFrom.every((id) => dummy.isDummyPlayerId(id)));
  const ev2 = activity.ensureSocial(acc, T0 + 60000);
  assert.strictEqual(ev2.likesGranted, 0, 'same bucket: no double grant');
  assert.strictEqual(acc.liked, 10 + ev1.likesGranted);
  const ev3 = activity.ensureSocial(acc, T0 + PERIOD * 10); // 10 buckets later
  assert.ok(ev3.likesGranted >= 1 && ev3.likesGranted <= 3, 'missed buckets are not back-filled');

  // --- rotating friend request: pending, accept, decline, expire -----------
  const acc2 = makeAccount({ uid: 10000002, account_id: 10000002 });
  const req1 = activity.ensureSocial(acc2, T0);
  assert.ok(req1.friendRequest && dummy.isDummyPlayerId(req1.friendRequest.dummy_id));
  assert.strictEqual(activity.pendingFriendRequestId(acc2), req1.friendRequest.dummy_id);
  // Still pending (same dummy) later in the TTL.
  const reqSame = activity.ensureSocial(acc2, T0 + PERIOD * 2);
  assert.strictEqual(reqSame.friendRequest.dummy_id, req1.friendRequest.dummy_id);
  // Accept: pending clears, dummy is a visible friend, next comes next bucket.
  assert.strictEqual(activity.resolveFriendRequest(acc2, req1.friendRequest.dummy_id, true, T0 + PERIOD * 2), true);
  assert.strictEqual(activity.pendingFriendRequestId(acc2), 0);
  assert.ok(dummy.visibleDummyAccounts(acc2).some((a) => a.uid === req1.friendRequest.dummy_id));
  const reqNext = activity.ensureSocial(acc2, T0 + PERIOD * 3);
  assert.ok(reqNext.friendRequest, 'next requester arrives');
  assert.notStrictEqual(reqNext.friendRequest.dummy_id, req1.friendRequest.dummy_id, 'requester rotates');
  // Decline: dummy hidden from friends.
  const declinedId = reqNext.friendRequest.dummy_id;
  activity.resolveFriendRequest(acc2, declinedId, false, T0 + PERIOD * 3);
  assert.ok(!dummy.visibleDummyAccounts(acc2).some((a) => a.uid === declinedId));
  // Expire: unanswered request rotates away after the TTL.
  const acc3 = makeAccount({ uid: 10000003, account_id: 10000003 });
  const exp1 = activity.ensureSocial(acc3, T0).friendRequest.dummy_id;
  const exp2 = activity.ensureSocial(acc3, T0 + PERIOD * 4).friendRequest;
  assert.ok(exp2 && exp2.dummy_id !== exp1, 'expired request rotates to another dummy');

  // --- invite alternates group/room -----------------------------------------
  const invA = activity.ensureSocial(makeAccount(), T0).invite;
  const invB = activity.ensureSocial(makeAccount(), T0 + PERIOD * 2).invite;
  assert.ok(invA && invB && invA.kind !== invB.kind, 'invite alternates group/room');
  assert.ok(dummy.isDummyPlayerId(invA.dummy_id));
  const roomInvite = [invA, invB].find((i) => i.kind === 'room');
  assert.ok(activity.isDummyRoomId(roomInvite.room_id));

  // --- HTTP handlers ----------------------------------------------------------
  const account = makeAccount();
  const ctx = makeCtx(account);
  const social = require('../src/handlers/DummySocial');
  const byEndpoint = Object.fromEntries(social.endpoints.map((e) => [e.endpoint, e.handler]));

  // v2.23.0: daftar HTTP GetFriendRequestList dummy dipertahankan,
  // tetapi touch() tidak lagi menerbitkan push TCP REQUEST_NTF
  // (protocol=6 cmd=1) yang mendahului ProtoException di perangkat.
  const bus = getBus();
  const pushes223 = [];
  const origPublish223 = bus.publishPS.bind(bus);
  bus.publishPS = async (type, payloadType, obj) => {
    if (type === 'gw.push') pushes223.push(obj);
    return origPublish223(type, payloadType, obj);
  };
  let friendsBefore; let reqList;
  try {
    friendsBefore = await require('../src/handlers/GetFriend').handler({}, ctx);
    reqList = await require('../src/handlers/GetFriendRequestList').handler({}, ctx);
  } finally {
    bus.publishPS = origPublish223;
  }
  assert.strictEqual(
    pushes223.filter((p) => p.protocol === EProtocol.FRIEND).length, 0,
    'touch() tidak menerbitkan push protocol=6');
  const pendingId = activity.pendingFriendRequestId(account);
  assert.ok(dummy.isDummyPlayerId(pendingId), 'pending dummy exists via GetFriend poll');
  assert.strictEqual(reqList.infos.length, 1, 'daftar HTTP dummy dipertahankan');
  assert.strictEqual(Number(reqList.infos[0].account_id), pendingId);
  roundTrip('AccountInfoBasicBundleRes', reqList);
  assert.ok(!friendsBefore.friends.some((f) => f.account_id === pendingId), 'pending requester not a friend yet');
  assert.ok(account.liked > 10, 'periodic likes landed via poll');
  const confirmed = await require('../src/handlers/ConfirmFriendRequest').handler({ adder: pendingId }, ctx);
  assert.strictEqual(confirmed.account_id, pendingId);
  roundTrip('AccountInfoWithPresence', confirmed);
  const reqListAfter = await require('../src/handlers/GetFriendRequestList').handler({}, ctx);
  assert.strictEqual(reqListAfter.infos.length, 0, 'request resolved');
  const friendsAfter = await require('../src/handlers/GetFriend').handler({}, ctx);
  assert.strictEqual(friendsAfter.friends.length, 20, 'all 20 dummies friends after accept');
  // Decline path (fresh account): requester disappears from friends.
  const accD = makeAccount({ uid: 10000004, account_id: 10000004 });
  const ctxD = makeCtx(accD);
  await require('../src/handlers/GetFriend').handler({}, ctxD);
  const pendingD = activity.pendingFriendRequestId(accD);
  assert.ok(dummy.isDummyPlayerId(pendingD), 'pending dummy for decline path');
  const reqD = await require('../src/handlers/GetFriendRequestList').handler({}, ctxD);
  assert.strictEqual(reqD.infos.length, 1, 'daftar HTTP dummy ada juga di jalur decline');
  await require('../src/handlers/DeclineFriendRequest').handler({ adder: pendingD }, ctxD);
  const friendsD = await require('../src/handlers/GetFriend').handler({}, ctxD);
  assert.ok(!friendsD.friends.some((f) => f.account_id === pendingD));

  // SendMatchLikeInfo: deduped per match+receiver, echo response.
  const likeReq = {
    match_id: 424242, game_mode: 1, match_mode: 1,
    like_receiver_list: [{ account_id: pendingId, region: 'ID' }]
  };
  const likeRes = await byEndpoint.SendMatchLikeInfo(likeReq, ctx);
  assert.strictEqual(likeRes.like_receiver_list[0].account_id, pendingId);
  roundTrip('CSSendMatchLikeInfoReq', likeRes);
  const sentAfterFirst = account.ff22_dummy_social.sent_likes.length;
  await byEndpoint.SendMatchLikeInfo(likeReq, ctx);
  assert.strictEqual(account.ff22_dummy_social.sent_likes.length, sentAfterFirst, 're-send deduped');

  // Guild: join, news, applicants, approve -> member, invite dummy -> member.
  const clanId = dummy.dummyClanInfos(account)[0].clan_id;
  byEndpoint.RequestJoinClan({ clan_id: clanId }, ctx);
  const news = byEndpoint.GetClanNews({ clan_id: clanId }, ctx);
  assert.ok(news.news.length >= 3);
  assert.ok(news.news.every((n) => dummy.isDummyPlayerId(n.content.account_id)));
  roundTrip('CSClanNewsRes', news);
  const applicants = byEndpoint.GetClanApplicantListByClanID({ clan_id: clanId }, ctx);
  assert.ok(applicants.infos.length >= 2, 'rotating applicants present');
  roundTrip('AccountInfoBasicBundleRes', applicants);
  const applicantId = applicants.infos[0].account_id;
  require('../src/handlers/ApproveJoinClanApplication').handler(
    { clan_id: clanId, applicant_id: applicantId }, ctx);
  const members = await require('../src/handlers/GetClanMembers').handler({ clan_id: clanId }, ctx);
  assert.ok(members.member_list.some((m) => m.basic_info.account_id === applicantId),
    'approved applicant seated as member');
  const applicantsAfter = byEndpoint.GetClanApplicantListByClanID({ clan_id: clanId }, ctx);
  assert.ok(!applicantsAfter.infos.some((i) => i.account_id === applicantId), 'approved applicant resolved');
  const invitee = dummy.dummyAccounts('ID').find((a) =>
    !members.member_list.some((m) => m.basic_info.account_id === a.uid));
  byEndpoint.InviteToClan({ invitee_id: invitee.uid }, ctx);
  const members2 = await require('../src/handlers/GetClanMembers').handler({ clan_id: clanId }, ctx);
  assert.ok(members2.member_list.some((m) => m.basic_info.account_id === invitee.uid),
    'invited dummy accepted into guild');

  // ApproveJoinClanInvitation joins a dummy guild (fresh account).
  const accJ = makeAccount({ uid: 10000005, account_id: 10000005 });
  const clan2 = dummy.dummyClanInfos(accJ)[1];
  byEndpoint.ApproveJoinClanInvitation(
    { inviter_id: clan2.captain_id, clan_id: clan2.clan_id }, makeCtx(accJ));
  assert.strictEqual(accJ.clan.id, clan2.clan_id);

  // Mail + marquee.
  const mailRes = await require('../src/handlers/GetMailList').handler({}, ctx);
  const dummyMails = mailRes.mails.filter((m) => activity.isDummyMailId(m.mail_id));
  assert.strictEqual(dummyMails.length, 3);
  roundTrip('CSGetMailListRes', mailRes);
  await require('../src/handlers/ReadMail').handler(
    { mail_ids: [dummyMails[0].mail_id], status: 1 }, ctx);
  const mailRes2 = await require('../src/handlers/GetMailList').handler({}, ctx);
  assert.strictEqual(
    mailRes2.mails.find((m) => m.mail_id === dummyMails[0].mail_id).status, 1, 'dummy mail read persists');
  await require('../src/handlers/ReadMail').handler(
    { mail_ids: [dummyMails[0].mail_id], status: 2 }, ctx);
  const mailRes3 = await require('../src/handlers/GetMailList').handler({}, ctx);
  assert.ok(!mailRes3.mails.some((m) => m.mail_id === dummyMails[0].mail_id), 'dummy mail deleted');
  const marquee = await require('../src/handlers/GetScrollMarquee').handler({}, ctx);
  assert.ok(marquee.scrollMarquees.length >= 3, 'original + dummy marquee lines');
  roundTrip('CSScrollMarqueeRes', marquee);

  // HTTP room list: dummy rooms present, mode filter works.
  const roomList = await require('../src/handlers/GetRoomList').handler({}, ctx);
  assert.ok(roomList.room_list.length >= 8);
  assert.ok(roomList.room_list.every((r) => r.cur_member_num < r.max_member_num), 'a seat is always free');
  const modes = new Set(roomList.room_list.map((r) => r.game_mode));
  for (const m of [1, 15, 23, 24, 43]) assert.ok(modes.has(m), `mode ${m} listed (BR/CS/Training/TDM/LoneWolf)`);
  roundTrip('tcp.RoomListRes', roomList);
  const csOnly = await require('../src/handlers/GetRoomList').handler({ game_modes: [15] }, ctx);
  assert.ok(csOnly.room_list.length >= 1 && csOnly.room_list.every((r) => r.game_mode === 15));

  // --- TCP handlers -------------------------------------------------------------
  const tcpSocial = require('../src/tcp/handlers/ZDummySocialTcp');
  const byRoute = Object.fromEntries(tcpSocial.map((h) => [`${h.protocol}:${h.subcmd}`, h.handler]));
  const pushes = [];
  const gateway = { notify(uid, protocol, cmd, typeName, obj) { pushes.push({ uid, protocol, cmd, typeName, obj }); return true; } };
  const tcpCtx = (acc) => makeCtx(acc, { gateway });

  // LikeMsg: dummy likes back.
  pushes.length = 0;
  await byRoute['30:2'](
    { sender_id: account.uid, like_list: [{ account_id: pendingId, liked: true }] }, tcpCtx(account));
  assert.strictEqual(pushes.length, 1);
  assert.strictEqual(pushes[0].obj.sender_id, pendingId);
  roundTrip('tcp.LikeMsgReq', pushes[0].obj);

  // Group: invite dummy into caller's group (auto-created), idempotent.
  const groups = require('../src/tcp/groups');
  const accG = makeAccount({ uid: 10000006, account_id: 10000006 });
  const inviteDummy = dummy.dummyAccounts('ID')[3];
  await byRoute['5:2']({ invitee_id: inviteDummy.uid }, tcpCtx(accG));
  let group = await groups.getByAccount(accG.uid);
  assert.ok(group && group.members.some((m) => m.account_id === inviteDummy.uid),
    'invited dummy seated in group');
  await byRoute['5:2']({ invitee_id: inviteDummy.uid }, tcpCtx(accG));
  group = await groups.getByAccount(accG.uid);
  assert.strictEqual(group.members.filter((m) => m.account_id === inviteDummy.uid).length, 1,
    're-invite idempotent');
  roundTrip('tcp.GroupInfo', groups.toGroupInfo(group));

  // Group: accept a dummy captain's invite / join a dummy directly.
  const accA = makeAccount({ uid: 10000007, account_id: 10000007 });
  const captain = dummy.dummyAccounts('ID')[0];
  await byRoute['5:4']({ group_id: captain.uid, inviter_account_id: captain.uid }, tcpCtx(accA));
  const dummyGroup = await groups.getByAccount(accA.uid);
  assert.ok(dummyGroup && Number(dummyGroup.id) === captain.uid, 'accepted into dummy group');
  assert.ok(dummyGroup.members.some((m) => m.account_id === captain.uid));
  assert.ok(dummyGroup.members.length >= 3, 'captain + teammate + caller');
  const accB = makeAccount({ uid: 10000008, account_id: 10000008 });
  const captain2 = dummy.dummyAccounts('ID')[10];
  await byRoute['5:33']({ participant_id: captain2.uid }, tcpCtx(accB));
  assert.strictEqual(Number((await groups.getByAccount(accB.uid)).id), captain2.uid);

  // Rooms: TCP list, dummy room info, join (materialise + ownership), rejoin.
  const rooms = require('../src/tcp/rooms');
  const tcpList = await require('../src/tcp/handlers/RoomList').handler({}, tcpCtx(account));
  assert.ok(tcpList.room_list.length >= 8);
  const dummyRoom = tcpList.room_list.find((r) => activity.isDummyRoomId(r.id));
  const info = await require('../src/tcp/handlers/RoomInfo').handler(
    { room_id: dummyRoom.id }, tcpCtx(account));
  assert.strictEqual(info.id, dummyRoom.id);
  const seated = info.groups.flatMap((g) => g.members).filter((m) => m.account_id);
  assert.ok(seated.length >= 2 && seated.every((m) => dummy.isDummyPlayerId(m.account_id)));
  roundTrip('tcp.RoomInfo', info);
  const accR = makeAccount({ uid: 10000009, account_id: 10000009 });
  await require('../src/tcp/handlers/RoomJoin').handler({ room_id: dummyRoom.id }, tcpCtx(accR));
  let room = await rooms.get(dummyRoom.id);
  assert.ok(room.members.some((m) => m.account_id === accR.uid), 'caller seated in dummy room');
  assert.ok(room.members.some((m) => dummy.isDummyPlayerId(m.account_id)), 'dummy members seated');
  assert.strictEqual(room.owner, accR.uid, 'ownership transferred to real joiner (START works)');
  const memberCount = room.members.length;
  await require('../src/tcp/handlers/RoomJoin').handler({ room_id: dummyRoom.id }, tcpCtx(accR));
  room = await rooms.get(dummyRoom.id);
  assert.strictEqual(room.members.length, memberCount, 'rejoin idempotent');
  // Room list now dedupes the materialised room.
  const tcpList2 = await require('../src/tcp/handlers/RoomList').handler({}, tcpCtx(account));
  assert.strictEqual(tcpList2.room_list.filter((r) => r.id === dummyRoom.id).length, 1);
  // Invite another dummy into the room.
  const roomDummy = dummy.dummyAccounts('ID').find((a) =>
    !room.members.some((m) => m.account_id === a.uid));
  await byRoute['14:22']({ invitee_id: roomDummy.uid }, tcpCtx(accR));
  room = await rooms.get(dummyRoom.id);
  assert.ok(room.members.some((m) => m.account_id === roomDummy.uid), 'invited dummy joined room');

  // Router registration: Z-module wins GROUP invite/accept/join; chat routed.
  const tcpRouter = require('../src/tcp/router');
  assert.ok(tcpRouter.routes.has('30:2') && tcpRouter.routes.has('14:22'));
  assert.strictEqual(tcpRouter.routes.get('5:2').fn, byRoute['5:2'], 'dummy group invite wins over GroupOps');

  // --- flag off: back to original behaviour -------------------------------------
  process.env.FF22_DUMMY = '0';
  assert.deepStrictEqual(await require('../src/handlers/GetRoomList').handler({}, ctx), { room_list: [] });
  assert.deepStrictEqual(byEndpoint.GetClanNews({ clan_id: clanId }, ctx), {});
  const offList = await require('../src/tcp/handlers/RoomList').handler({}, tcpCtx(account));
  assert.ok(offList.room_list.filter((r) => activity.isDummyRoomId(r.id)).length <= 1,
    'no template dummy rooms when flag off (the one materialised real room may remain)');
  process.env.FF22_DUMMY = '1';

  console.log('dummy-social.test.js: ALL PASS');
  console.log(`  likes=+${ev1.likesGranted}/bucket friendReq=${pendingId} rooms=${roomList.room_list.length} ` +
    `applicants=${applicants.infos.length} news=${news.news.length} mails=${dummyMails.length}`);
  process.exit(0);
})().catch((err) => {
  console.error('dummy-social.test.js: FAIL');
  console.error(err);
  process.exit(1);
});

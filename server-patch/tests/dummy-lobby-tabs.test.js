'use strict';

/**
 * Test for DummyLobbyTabs (guild/teman/event tab stubs) + lobby fixes:
 * star/alias friend tab, 8 casual + workshop rooms, mail never future,
 * marquee requested-language only, event entrance/banner. Run AFTER applying the overlay:
 *
 *   FF22_DUMMY=1 node tests/dummy-lobby-tabs.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-dummy-tabs-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const dummy = require('../src/handlers/_dummy');
const activity = require('../src/handlers/_dummy_activity');
const { lookup } = require('../src/protocol/protos');

const logger = { info() {}, warn() {}, error() {} };
function makeAccount(overrides = {}) {
  return Object.assign({
    uid: 10000001, account_id: 10000001, nickname: 'KasReal', region: 'ID',
    level: 30, exp: 0, liked: 10, coins: 1000, ranking_points: 1500,
    max_ranking_points: 1500,
    selected_items: { avatar_id: 101000001, banner_id: 901000036, head_pic: 902000011, clothes: [], slots: [], shows: [] },
    profile: { profiles: [{ avatar_id: 101000001, is_selected: true, clothes: [], equiped_skills: [] }] },
    clan: { id: 0, name: null, role: 'none', rank: 0, points: 0, members: [] },
    friends: [], virtual_friends: [], requests: [], mails: []
  }, overrides);
}
function makeCtx(account, extra = {}) {
  const ctx = {
    account, logger, saves: 0, req: { headers: { host: '127.0.0.1:3002' } },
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

(async () => {
  const account = makeAccount();
  const ctx = makeCtx(account);
  const tabs = require('../src/handlers/DummyLobbyTabs');
  const byEndpoint = Object.fromEntries(tabs.endpoints.map((e) => [e.endpoint, e]));
  assert.ok(tabs.endpoints.length >= 30, 'tab endpoints registered');

  // Every endpoint round-trips through its declared resType non-empty
  // (except Empty acks) — a stub {} would fail the content checks below.
  const clanId = dummy.dummyClanInfos(account)[0].clan_id;
  const calls = {
    GetRecommendedPlayersByCondition: [{}, (r) => r.recommend_player_list.length >= 15],
    GetPlatformFriends: [{}, (r) => r.friends.length >= 15 && r.star_friends.length >= 1],
    GetPlatformFriendIDs: [{}, (r) => r.account_ids.length >= 15],
    GetSpecialFriendList: [{ owner_id: account.uid }, (r) => r.intimacy_state.length >= 1],
    GetSpecialFriendsState: [{ is_first_login: true }, (r) => r.intimacy_state.length >= 1],
    GetAccountSpecialFriendApps: [{}, (r) => r.special_friend_request.length >= 1],
    GetRecommendedMentorList: [{}, (r) => r.rand_mentor_list.infos.length >= 5],
    GetRecommendedStudentList: [{}, (r) => r.rand_student_list.infos.length >= 5],
    GetClanWarBasicInfo: [{}, (r) => r.clan_war_info.is_open && r.clan_war_opening_info.length === 3],
    GetClanWarTeamInfo: [{ clan_id: clanId }, (r) => r.members_info.length === 5],
    GetClanWarTeamMemberStatus: [{ clan_id: clanId }, (r) => r.clan_war_member_status.length === 5],
    CheckAccountIsMemberOfClanWarTeam: [{ clan_id: clanId }, (r) => r.is_member_of_clan_war_team === true],
    ApproveJoinClanWarTeamInvitation: [{ clan_id: clanId }, (r) => r.members_info.length === 5],
    GetClanRaceInfo: [{ clan_id: clanId }, (r) => r.is_open && r.race_point > 0 && r.rewards.length === 3],
    GetClanLuckyBagsInfo: [{ clan_id: clanId }, (r) => r.lucky_bags.length === 4],
    ExtendClanScale: [{ clan_id: clanId }, (r) => r.capacity >= 50],
    ExchangeClanBadge: [{ clan_id: clanId, exchange_item_id: 7 }, (r) => r.exchange_badge_id === 7],
    GetGameBonusEventDesc: [{}, (r) => r.game_bonus_events.length === 3],
    GetTopupEventInfo: [{ event_type: 1 }, (r) => r.diamond_spend_event.descs.length === 3],
    GetLimitedEventOpenInfo: [{}, (r) => r.open_infos.length >= 3 && r.entrances.length >= 3 && r.entries[0].cdn_image],
    GetCustomEventOpenInfo: [{}, (r) => r.entrances.length === 1 && r.locs.length === 2],
    GetBigEventTokenTipsDesc: [{ event_id: 101 }, (r) => r.descs.length === 1],
    GetFestivalAttendanceInfo: [{}, (r) => r.attendance.length === 7 && r.is_in_attendance_time],
    FestivalAttendanceSignin: [{}, (r) => !!r.act_text1],
    GetBingoRewardsInfo: [{}, (r) => r.rewards.length === 3]
  };
  for (const [name, [req, check]] of Object.entries(calls)) {
    const entry = byEndpoint[name];
    assert.ok(entry, `${name} registered`);
    const res = await entry.handler(req, ctx);
    assert.ok(check(res), `${name} content`);
    roundTrip(entry.resType, res);
  }

  // Lucky bag draw: coins once per bag per day, deduped.
  const bags = (await byEndpoint.GetClanLuckyBagsInfo.handler({ clan_id: clanId }, ctx)).lucky_bags;
  const coinsBefore = account.coins;
  const draw1 = await byEndpoint.DrawClanLuckyBag.handler({ clan_id: clanId, bag_id: bags[0].bag_id }, ctx);
  assert.strictEqual(draw1.award_data.coins, 100);
  assert.strictEqual(account.coins, coinsBefore + 100);
  const draw2 = await byEndpoint.DrawClanLuckyBag.handler({ clan_id: clanId, bag_id: bags[0].bag_id }, ctx);
  assert.strictEqual(draw2.award_data.coins, 0, 're-draw deduped');
  roundTrip('CSDrawClanLuckyBagRes', draw1);

  // Clan war personal award: once per week.
  const award1 = await byEndpoint.ClaimClanWarPersonalAward.handler({ clan_id: clanId }, ctx);
  const award2 = await byEndpoint.ClaimClanWarPersonalAward.handler({ clan_id: clanId }, ctx);
  assert.strictEqual(award1.award_data.coins, 500);
  assert.strictEqual(award2.award_data.coins, 0, 'weekly claim deduped');

  // Friend alias round-trip + GetFriend star/alias tabs.
  const friendId = dummy.dummyAccounts('ID')[0].uid;
  const aliasRes = await byEndpoint.SetFriendAlias.handler(
    { friend_id: friendId, alias: 'Kapten' }, ctx);
  assert.ok(aliasRes.friends.length >= 15, 'alias res keeps full friend list');
  assert.ok(aliasRes.friends_alias_info.some((a) => a.account_id === friendId && a.alias === 'Kapten'));
  const getFriend = await require('../src/handlers/GetFriend').handler({}, ctx);
  assert.ok(getFriend.star_friends.length >= 1, 'star tab filled with online friends');
  assert.ok(getFriend.friends_alias_info.some((a) => a.alias === 'Kapten'));
  roundTrip('AccountFriendRes', getFriend);
  const unalias = await byEndpoint.RemoveFriendAlias.handler({ friend_id: friendId }, ctx);
  assert.ok(!unalias.friends_alias_info.some((a) => a.account_id === friendId));

  // Decline-all clears the pending dummy request.
  const acc2 = makeAccount({ uid: 10000002, account_id: 10000002 });
  const ctx2 = makeCtx(acc2);
  await require('../src/handlers/GetFriendRequestList').handler({}, ctx2);
  assert.ok(activity.pendingFriendRequestId(acc2), 'pending dummy request exists');
  await byEndpoint.DeclineAllFriendRequests.handler({}, ctx2);
  assert.strictEqual(activity.pendingFriendRequestId(acc2), 0, 'decline-all cleared it');

  // Rooms: 8 casual joinable + every tab non-empty, seat always free.
  const rooms = activity.dummyRooms();
  const byType = {};
  for (const r of rooms) byType[r.room_type] = (byType[r.room_type] || 0) + 1;
  assert.strictEqual(byType[1], 8, '8 casual rooms');
  for (const t of [1, 2, 7, 8, 9]) assert.ok(byType[t] >= 2, `room_type ${t} tab filled`);
  assert.ok(rooms.every((r) => r.cur_member_num < r.max_member_num), 'free seat everywhere');
  for (const tab of [1, 2, 3, 4, 5]) {
    const listed = activity.mergeRoomList([], { room_tab_type: tab });
    assert.ok(listed.length >= 2, `room tab ${tab} listed`);
  }
  // Every dummy room materialises a joinable record with dummy members.
  for (const r of rooms) {
    const rec = activity.dummyRoomRecord(r.id, 'ID');
    assert.ok(rec && rec.members.some((m) => dummy.isDummyPlayerId(m.account_id)),
      `room ${r.id} (${r.name}) has dummy members`);
  }

  // Mail: 3 dummy mails, none from the future.
  const mails = activity.dummyMails(account);
  assert.strictEqual(mails.length, 3);
  assert.ok(mails.every((m) => m.receive_time <= Math.floor(Date.now() / 1000)),
    'no future-dated mail');

  // Marquee v2.21: requested language only, caller region, dummy lines.
  const marquee = await require('../src/handlers/GetScrollMarquee')
    .handler({ lang_name: 'ind' }, ctx);
  assert.ok(marquee.scrollMarquees.every((m) => m.language === 'ind'),
    'marquee requested ind only');
  assert.ok(marquee.scrollMarquees.every((m) => m.region === 'ID' && m.country_code === 'ID'));
  assert.ok(marquee.scrollMarquees.length >= 3, 'liveops + dummy lines');
  roundTrip('CSScrollMarqueeRes', marquee);

  // Event desc: entrance banners + banner images filled.
  const desc = require('../src/events').buildActivityDescResponse('http://127.0.0.1:3002');
  assert.ok(desc.activity_descs.length >= 10, 'activities listed');
  assert.ok(desc.activity_descs.every((a) => a.image_url), 'event banner image set');
  assert.ok(desc.entrance_list.length >= 3, 'lobby entrances filled');
  assert.ok(desc.entrance_list.every((e) => e.cdn_url && e.end_time_stamp > Math.floor(Date.now() / 1000)),
    'entrances live with banner');
  roundTrip('CSGetActivityDescRes', desc);

  // Flag off: dummy-populated tabs back to stub {}, event liveops stays.
  process.env.FF22_DUMMY = '0';
  assert.deepStrictEqual(await byEndpoint.GetPlatformFriends.handler({}, ctx), {});
  assert.deepStrictEqual(await byEndpoint.GetClanWarBasicInfo.handler({}, ctx), {});
  assert.ok((await byEndpoint.GetGameBonusEventDesc.handler({}, ctx)).game_bonus_events.length === 3);
  process.env.FF22_DUMMY = '1';

  console.log('dummy-lobby-tabs.test.js: ALL PASS');
  console.log(`  endpoints=${tabs.endpoints.length} rooms=${rooms.length} casual=${byType[1]} ` +
    `entrances=${desc.entrance_list.length} marquee=${marquee.scrollMarquees.length}`);
  process.exit(0);
})().catch((err) => {
  console.error('dummy-lobby-tabs.test.js: FAIL');
  console.error(err);
  process.exit(1);
});

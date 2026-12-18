'use strict';

/**
 * Smoke/unit test for the FF22_DUMMY overlay. Run AFTER applying the overlay
 * onto a copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/dummy.test.js
 *
 * Uses a throwaway SQLite file and mock ctx objects; no real account, no
 * network. Exits non-zero on the first failed assertion.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Must be set before any handler (and thus config/db) is required.
process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-dummy-test-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const dummy = require('../src/handlers/_dummy');
const { lookup } = require('../src/protocol/protos');

const logger = { info() {}, warn() {}, error() {} };
function makeAccount(overrides = {}) {
  return Object.assign({
    uid: 10000001,
    account_id: 10000001,
    nickname: 'KasReal',
    region: 'ID',
    level: 30,
    exp: 0,
    ranking_points: 1500,
    max_ranking_points: 1500,
    selected_items: { banner_id: 901000036, head_pic: 902000011, clothes: [], slots: [], shows: [] },
    profile: { profiles: [{ avatar_id: 101000001, is_selected: true, clothes: [], equiped_skills: [] }] },
    clan: { id: 0, name: null, role: 'none', rank: 0, points: 0, members: [] },
    friends: [],
    virtual_friends: [],
    requests: []
  }, overrides);
}
function makeCtx(account) {
  const ctx = {
    account,
    logger,
    saves: 0,
    savePlayer() { ctx.saves += 1; return account; },
    res: null
  };
  return ctx;
}
function mockRes() {
  const res = {
    headersSent: false,
    statusCode: 0,
    body: null,
    status(code) { res.statusCode = code; return res; },
    type() { return res; },
    send(buf) { res.body = buf; res.headersSent = true; return res; }
  };
  return res;
}
function roundTrip(typeName, obj) {
  const T = lookup(typeName);
  assert.ok(T, `proto type ${typeName} must resolve`);
  const bytes = T.encode(T.fromObject(obj)).finish();
  assert.ok(bytes.length > 0, `${typeName} must encode to non-empty bytes`);
  return T.toObject(T.decode(bytes), { longs: Number, enums: Number, defaults: true });
}

(async () => {
  // --- roster invariants ---------------------------------------------------
  assert.strictEqual(dummy.enabled(), true);
  const accounts = dummy.dummyAccounts('ID');
  assert.strictEqual(accounts.length, 20, '20 dummy players');
  assert.strictEqual(new Set(accounts.map((a) => a.uid)).size, 20, 'unique dummy ids');
  assert.ok(accounts.every((a) => dummy.isDummyPlayerId(a.uid)));
  assert.strictEqual(dummy.dummyClanInfos(makeAccount()).length, 4, '4 dummy guilds');
  // User-visible names carry no Dummy/Bot/NPC marker and stay unique.
  assert.strictEqual(new Set(accounts.map((a) => a.nickname)).size, 20, 'unique nicknames');
  assert.ok(accounts.every((a) => !/dummy|bot|npc/i.test(a.nickname)), 'natural nicknames');
  assert.ok(dummy.dummyClanInfos(makeAccount()).every((c) => !/dummy|bot|npc/i.test(c.clan_name)), 'natural guild names');
  // Fresh copies: mutating one result must not leak into the next call.
  accounts[0].nickname = 'MUTATED';
  assert.notStrictEqual(dummy.dummyAccounts('ID')[0].nickname, 'MUTATED');

  const account = makeAccount();
  const ctx = makeCtx(account);
  const social = require('../src/handlers/DummySocial');
  const byEndpoint = Object.fromEntries(social.endpoints.map((e) => [e.endpoint, e.handler]));

  // --- guild search / list / info -------------------------------------------
  const clanSearch = byEndpoint.FuzzySearchClanByName({ clan_name: 'a' }, ctx);
  assert.strictEqual(clanSearch.infos.length, 4);
  assert.strictEqual(byEndpoint.FuzzySearchClanByName({ clan_name: 'dummy' }, ctx).infos.length, 0,
    'no guild is named Dummy anymore');
  roundTrip('CSClanInfoBundleRes', clanSearch);
  const randomList = byEndpoint.GetRandomClanList({}, ctx);
  assert.strictEqual(randomList.infos[0].clan_name, 'Garuda Nusantara');
  const firstClanId = clanSearch.infos[0].clan_id;
  const clanInfo = byEndpoint.GetClanInfoByClanID({ clan_id: firstClanId }, ctx);
  assert.strictEqual(clanInfo.captain_id, dummy.dummyAccounts('ID')[0].uid);
  assert.strictEqual(roundTrip('ClanInfo', clanInfo).clan_name, clanInfo.clan_name);
  const byName = require('../src/handlers/GetClanInfoByClanName').handler(
    { clan_name: 'Jambi Elite' }, ctx);
  assert.strictEqual(byName.clan_name, 'Jambi Elite');

  // --- guild members ---------------------------------------------------------
  const members = await require('../src/handlers/GetClanMembers').handler(
    { clan_id: firstClanId }, ctx);
  assert.strictEqual(members.member_list.length, 5);
  assert.strictEqual(members.member_list[0].member_type, dummy.MEMBER_TYPE.CAPTAIN);
  roundTrip('ClanMemberListWithAccountInfo', members);

  // --- join dummy guild: idempotent, caller appears in members --------------
  byEndpoint.RequestJoinClan({ clan_id: firstClanId }, ctx);
  assert.strictEqual(account.clan.id, firstClanId);
  const savesAfterJoin = ctx.saves;
  byEndpoint.RequestJoinClan({ clan_id: firstClanId }, ctx);
  assert.strictEqual(ctx.saves, savesAfterJoin, 're-join must be a no-op');
  const membersAfterJoin = await require('../src/handlers/GetClanMembers').handler(
    { clan_id: firstClanId }, ctx);
  assert.strictEqual(membersAfterJoin.member_list.length, 6);
  assert.ok(membersAfterJoin.member_list.some((m) => m.basic_info.account_id === account.uid));
  assert.strictEqual(
    byEndpoint.GetClanInfoByClanID({ clan_id: firstClanId }, ctx).member_num, 6);

  // Joining must never overwrite a REAL guild membership.
  const realClanAccount = makeAccount({
    clan: { id: 1700000000, name: 'RealGuild', role: 'captain', members: [10000001] }
  });
  byEndpoint.RequestJoinClan({ clan_id: firstClanId }, makeCtx(realClanAccount));
  assert.strictEqual(realClanAccount.clan.name, 'RealGuild');

  // --- friends / ids / recommended -------------------------------------------
  // One dummy always has a pending friend request (see dummy-social.test.js),
  // so 19 of the 20 dummies are friends until that request is resolved.
  const friendRes = await require('../src/handlers/GetFriend').handler({}, ctx);
  assert.strictEqual(friendRes.friends.length, 19);
  roundTrip('AccountFriendRes', friendRes);
  const friendRes2 = await require('../src/handlers/GetFriend').handler({}, ctx);
  assert.deepStrictEqual(
    friendRes.friends.map((f) => f.account_id),
    friendRes2.friends.map((f) => f.account_id),
    'friend list must be idempotent');
  const friendIds = await require('../src/handlers/GetFriendIDs').handler({}, ctx);
  assert.strictEqual(friendIds.account_ids.length, 19);
  const recommended = await byEndpoint.GetRecommendedFriend({}, ctx);
  assert.strictEqual(recommended.rand_friend_list.length, 19);
  roundTrip('CSGetRecommendedFriendRes', recommended);

  // Remove a dummy friend -> hidden; add again -> back. Both idempotent.
  const victim = friendRes.friends[0].account_id;
  const removeFriend = require('../src/handlers/RemoveFriend').handler;
  await removeFriend({ remover: account.uid, removee: victim }, ctx);
  await removeFriend({ remover: account.uid, removee: victim }, ctx);
  let afterRemove = await require('../src/handlers/GetFriend').handler({}, ctx);
  assert.strictEqual(afterRemove.friends.length, 18);
  assert.ok(!afterRemove.friends.some((f) => f.account_id === victim));
  const requestAdd = require('../src/handlers/RequestAddingFriend').handler;
  await requestAdd({ adder: account.uid, addee: victim }, ctx);
  await requestAdd({ adder: account.uid, addee: victim }, ctx);
  afterRemove = await require('../src/handlers/GetFriend').handler({}, ctx);
  assert.strictEqual(afterRemove.friends.length, 19);

  // --- player search / info / profile ----------------------------------------
  const search = await require('../src/handlers/FuzzySearchAccountByName').handler(
    { nickname: 'a' }, ctx);
  assert.strictEqual(search.infos.length, 20);
  assert.ok(search.infos.every((i) => i.region === 'ID'));
  roundTrip('AccountInfoBasicBundleRes', search);

  const dummyId = search.infos[0].account_id;
  const info = await require('../src/handlers/GetAccountInfoByAccountID').handler(
    { account_id: dummyId }, ctx);
  assert.strictEqual(info.account_id, dummyId);
  assert.strictEqual(info.clan_name, 'Garuda Nusantara');
  roundTrip('AccountInfoBasic', info);

  const show = await require('../src/handlers/GetPlayerPersonalShow').handler(
    { account_id: dummyId }, ctx);
  assert.strictEqual(show.basic_info.account_id, dummyId);
  assert.strictEqual(show.clan_basic_info.captain_id, dummyId);
  roundTrip('AccountPersonalShowInfo', show);

  const brief = await require('../src/handlers/ProfileSocial').endpoints
    .find((e) => e.endpoint === 'GetPlayerBriefInfo').handler({ account_id: dummyId }, ctx);
  assert.strictEqual(brief.basic_info.account_id, dummyId);

  // --- leaderboards ------------------------------------------------------------
  const leaderboard = require('../src/handlers/Leaderboard');
  const board = leaderboard.buildLeaderboardResponse(account, { main_type: 1, page_size: 50 });
  assert.strictEqual(board.leaderboard_size, 21, '20 dummy + caller');
  assert.ok(board.items.some((i) => dummy.isDummyPlayerId(i.account_id)));
  assert.strictEqual(board.self.account_id, account.uid);
  roundTrip('AccountLeaderboardRes', board);

  const clanBoard = leaderboard.buildClanLeaderboardResponse(account, { main_type: 1001 });
  assert.strictEqual(clanBoard.leaderboard_size, 4);
  assert.strictEqual(clanBoard.items[0].clan_profile.clan_info.clan_name, 'Garuda Nusantara');
  assert.strictEqual(clanBoard.self.clan_id, firstClanId, 'self = joined dummy guild');
  roundTrip('ClanLeaderboardRes', clanBoard);

  // Clan leaderboard through the handler must emit ClanLeaderboardRes bytes.
  const clanCtx = makeCtx(account);
  clanCtx.res = mockRes();
  const clanHandler = leaderboard.endpoints.find((e) => e.endpoint === 'Leaderboard').handler;
  const clanRet = clanHandler({ main_type: 1002, page_size: 50 }, clanCtx);
  assert.strictEqual(clanRet, undefined);
  assert.strictEqual(clanCtx.res.statusCode, 200);
  const decodedClan = lookup('ClanLeaderboardRes').toObject(
    lookup('ClanLeaderboardRes').decode(clanCtx.res.body), { longs: Number, defaults: true });
  assert.strictEqual(decodedClan.items.length, 4);
  assert.ok(decodedClan.items[0].score > 0);

  const topDaily = require('../src/handlers/GetTopNDailyLeaderboard').handler({}, ctx);
  assert.strictEqual(topDaily.leaderboard_size, 21);
  const dailyById = require('../src/handlers/GetDailyLeaderboardByAccountID').handler(
    { account_id: dummyId }, ctx);
  assert.strictEqual(dailyById.self.account_id, dummyId);

  // --- flag off: everything back to original stub/empty behaviour -------------
  process.env.FF22_DUMMY = '0';
  assert.strictEqual(dummy.enabled(), false);
  assert.deepStrictEqual(byEndpoint.FuzzySearchClanByName({ clan_name: 'dummy' }, ctx), {});
  assert.deepStrictEqual(byEndpoint.GetRandomClanList({}, ctx), {});
  const offFriends = await require('../src/handlers/GetFriend').handler({}, makeCtx(makeAccount()));
  assert.strictEqual(offFriends.friends.length, 0);
  const offBoard = leaderboard.buildLeaderboardResponse(makeAccount(), { main_type: 1 });
  assert.strictEqual(offBoard.leaderboard_size, 1, 'only the caller, no dummy');
  // Daily board is a real board now (not a dummy stub): flag off still
  // serves the caller, just without dummy rows.
  const offDaily = require('../src/handlers/GetTopNDailyLeaderboard').handler({}, ctx);
  assert.ok(offDaily.items.some((i) => i.account_id === account.uid), 'daily flag off: caller present');
  assert.ok(!offDaily.items.some((i) => dummy.isDummyPlayerId(i.account_id)), 'daily flag off: no dummy');
  process.env.FF22_DUMMY = '1';

  console.log('dummy.test.js: ALL PASS');
  console.log(`  players=${accounts.length} guilds=4 friends=${friendRes.friends.length} ` +
    `board=${board.leaderboard_size} clanBoard=${clanBoard.leaderboard_size}`);
  process.exit(0);
})().catch((err) => {
  console.error('dummy.test.js: FAIL');
  console.error(err);
  process.exit(1);
});

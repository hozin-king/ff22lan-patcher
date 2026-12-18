'use strict';

/**
 * Regression test: the real logged-in account must appear on every
 * leaderboard next to the 20 dummy players, at its true position.
 *
 * Root cause covered: a low real account ranks #21 (below all dummies) and
 * used to fall off page one (page_size <= 20); the stale SQLite copy also
 * overrode the fresh post-settlement caller document, CS boards scored BR
 * points, and the caller row carried a different region than the dummies.
 *
 * Run AFTER applying the overlay onto a copy of the server tree:
 *   node tests/leaderboard-real-account.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-lb-test-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const dummy = require('../src/handlers/_dummy');
const leaderboard = require('../src/handlers/Leaderboard');
const accounts = require('../src/db/accounts');
const { lookup } = require('../src/protocol/protos');

const logger = { info() {}, warn() {}, error() {} };
const kas = {
  uid: 10000001,
  account_id: 10000001,
  nickname: 'KasReal',
  region: null, // fresh account: login defaults to ME, dummies follow
  level: 12,
  exp: 0,
  ranking_points: 1150,
  max_ranking_points: 1150,
  cs_ranking_points: 1150,
  season_stats: { games_played: 9, wins: 1, kills: 14 },
  ep_badge_count: 0,
  selected_items: { banner_id: 901000036, head_pic: 902000011 },
  clan: { id: 0, name: null, role: 'none', members: [] }
};
const ctx = { account: kas, logger, savePlayer() { return kas; }, res: null };

function roundTrip(typeName, obj) {
  const T = lookup(typeName);
  assert.ok(T, `proto type ${typeName} must resolve`);
  const bytes = T.encode(T.fromObject(obj)).finish();
  return T.toObject(T.decode(bytes), { longs: Number, enums: Number, defaults: true });
}

function assertBoard(board, label, expectSize) {
  assert.strictEqual(board.leaderboard_size, expectSize, `${label}: size`);
  const ids = board.items.map((i) => i.account_id);
  assert.strictEqual(new Set(ids).size, ids.length, `${label}: no duplicates`);
  assert.strictEqual(ids.filter((id) => id === kas.uid).length, 1,
    `${label}: real account exactly once in items`);
  assert.strictEqual(board.self.account_id, kas.uid, `${label}: self is the real account`);
  const mine = board.items.find((i) => i.account_id === kas.uid);
  assert.strictEqual(mine.pos, board.self.pos, `${label}: item pos == self pos`);
  assert.strictEqual(mine.score, board.self.score, `${label}: item score == self score`);
  for (let i = 1; i < board.items.length; i++) {
    assert.ok(board.items[i].pos > board.items[i - 1].pos, `${label}: pos ascending`);
    assert.ok(board.items[i].score <= board.items[i - 1].score, `${label}: score descending`);
  }
  return mine;
}

// Settled matches for Kas: CS ranked + casual BR + BR ranked today, one
// casual match yesterday (daily must exclude it, casual must include it).
const now = Date.now();
const insertMatch = accounts.db.prepare(
  'INSERT INTO match_results (match_id, account_id, kills, win, rank_points, stats_json, settled_at) ' +
  'VALUES (?, ?, ?, ?, ?, ?, ?)'
);
insertMatch.run('9001', kas.uid, 9, 1, 28, JSON.stringify({ game_mode: 15, match_mode: 6, kills: 9 }), now);
insertMatch.run('9002', kas.uid, 7, 0, -5, JSON.stringify({ game_mode: 15, match_mode: 6, kills: 7 }), now);
insertMatch.run('9003', kas.uid, 6, 1, 0, JSON.stringify({ game_mode: 1, match_mode: 1, kills: 6 }), now);
insertMatch.run('9004', kas.uid, 4, 0, 0, JSON.stringify({ game_mode: 1, match_mode: 1, kills: 4 }), now);
insertMatch.run('9005', kas.uid, 5, 0, 12, JSON.stringify({ game_mode: 1, match_mode: 2, kills: 5 }), now);
insertMatch.run('9006', kas.uid, 99, 1, 50, JSON.stringify({ game_mode: 1, match_mode: 1, kills: 99 }), now - 86400000);

// --- every player board, first page of 20 (and 10): Kas is #21, pinned -----
for (let mainType = 0; mainType <= 14; mainType++) {
  const board = leaderboard.buildLeaderboardResponse(kas, { main_type: mainType, page_index: 0, page_size: 20 });
  const mine = assertBoard(board, `main_type=${mainType} page20`, 21);
  assert.strictEqual(mine.pos, 21, `main_type=${mainType}: honest pos below 20 dummies`);
  assert.strictEqual(board.items.filter((i) => dummy.isDummyPlayerId(i.account_id)).length, 20,
    `main_type=${mainType}: all 20 dummies beside the real account`);
  const small = leaderboard.buildLeaderboardResponse(kas, { main_type: mainType, page_index: 0, page_size: 10 });
  assertBoard(small, `main_type=${mainType} page10`, 21);
  // Full page agrees on position (no promotion by pinning).
  const full = leaderboard.buildLeaderboardResponse(kas, { main_type: mainType, page_index: 0, page_size: 50 });
  assert.strictEqual(full.items.length, 21);
  assert.strictEqual(full.items[20].account_id, kas.uid, `main_type=${mainType}: last on full page`);
}

// --- scores come from the right statistics ---------------------------------
const brScore = leaderboard.buildLeaderboardResponse(kas, { main_type: 1, page_size: 20 });
assert.strictEqual(brScore.self.score, 1150, 'BR ranked score = ranking_points');
assert.strictEqual(brScore.self.account_profile.basic_info.region, 'ME', 'caller region matches dummies');
assert.ok(brScore.items.every((i) => i.account_profile.basic_info.region === 'ME'), 'one board region');
const idBoard = leaderboard.buildLeaderboardResponse(kas, { main_type: 1, page_size: 20, region: 'ID' });
assert.ok(idBoard.items.every((i) => i.account_profile.basic_info.region === 'ID'), 'requested region honoured');

const rankedKills = leaderboard.buildLeaderboardResponse(kas, { main_type: 2, page_size: 20 });
assert.strictEqual(rankedKills.self.score, 14, 'ranked kills = season_stats.kills');
const casualKills = leaderboard.buildLeaderboardResponse(kas, { main_type: 4, page_size: 20 });
assert.strictEqual(casualKills.self.score, 109, 'casual kills = settled casual matches (6+4+99)');
assert.strictEqual(casualKills.self.account_profile.stat.games_played, 3, 'casual games');
const csKills = leaderboard.buildLeaderboardResponse(kas, { main_type: 11, page_size: 20 });
assert.strictEqual(csKills.self.score, 16, 'CS kills = settled CS matches (9+7), not BR points');
assert.strictEqual(csKills.self.account_profile.stat.is_cs_ranking, true, 'CS stat flag');
assert.strictEqual(csKills.self.account_profile.stat.games_played, 2, 'CS games');
assert.strictEqual(csKills.self.account_profile.stat.wins, 1, 'CS wins');
const csWins = leaderboard.buildLeaderboardResponse(kas, { main_type: 12, page_size: 20 });
assert.strictEqual(csWins.self.score, 1, 'CS wins score');
const csScore = leaderboard.buildLeaderboardResponse(kas, { main_type: 13, page_size: 20 });
assert.strictEqual(csScore.self.score, 1150, 'CS score = CS ranking points');
assert.strictEqual(csScore.self.account_profile.ranking_points, 1150, 'CS profile points');
assert.strictEqual(csScore.self.account_profile.basic_info.cs_ranking_points, 1150, 'basic cs points');
roundTrip('AccountLeaderboardRes', csScore);

// --- daily: today's settled matches only ------------------------------------
const topDaily = require('../src/handlers/GetTopNDailyLeaderboard').handler({}, ctx);
const dailyMine = assertBoard(topDaily, 'daily top', 21);
assert.strictEqual(dailyMine.score, 35, 'daily score = net rank_points today (28-5+12)');
assert.strictEqual(dailyMine.account_profile.stat.games_played, 5, 'daily games today');
assert.strictEqual(dailyMine.account_profile.stat.kills, 31, 'daily kills today');
assert.strictEqual(dailyMine.account_profile.stat.wins, 2, 'daily wins today');
roundTrip('AccountLeaderboardRes', topDaily);

const dummyId = dummy.dummyAccounts('ME')[0].uid;
const dailyByDummy = require('../src/handlers/GetDailyLeaderboardByAccountID')
  .handler({ account_id: dummyId }, ctx);
assert.strictEqual(dailyByDummy.self.account_id, dummyId, 'daily-by-id self = requested dummy');
assert.ok(dailyByDummy.items.some((i) => i.account_id === kas.uid), 'caller still in daily items');

// --- stale DB copy must not override the fresh caller (post-settlement) ----
accounts.db.prepare('INSERT INTO accounts (account_id, state) VALUES (?, ?)')
  .run(kas.uid, JSON.stringify({ ...kas, nickname: 'KasStale', ranking_points: 1000 }));
const settled = { ...kas, nickname: 'KasFresh', ranking_points: 3900, max_ranking_points: 3900 };
const afterSettle = leaderboard.buildLeaderboardResponse(settled, { main_type: 1, page_size: 20 });
const settledMine = afterSettle.items.find((i) => i.account_id === kas.uid);
assert.strictEqual(afterSettle.leaderboard_size, 21, 'stale copy deduped, not double-counted');
assert.strictEqual(settledMine.score, 3900, 'fresh points on board after settlement');
assert.strictEqual(settledMine.pos, 1, 'fresh position after settlement');
assert.strictEqual(settledMine.account_profile.basic_info.nickname, 'KasFresh', 'fresh nickname');
assert.strictEqual(afterSettle.self.pos, 1, 'self pos agrees with item pos');

// Another real account joins the board; daily-by-id can centre on them.
const other = {
  uid: 10000002, nickname: 'TemanAsli', region: 'ME', level: 40,
  ranking_points: 2600, max_ranking_points: 2600,
  season_stats: { games_played: 200, wins: 40, kills: 300 },
  selected_items: {}, clan: { id: 0, name: null, members: [] }
};
accounts.db.prepare('INSERT INTO accounts (account_id, state) VALUES (?, ?)')
  .run(other.uid, JSON.stringify(other));
const withOther = leaderboard.buildLeaderboardResponse(kas, { main_type: 1, page_size: 20 });
assertBoard(withOther, 'BR with second real account', 22);
assert.ok(withOther.items.some((i) => i.account_id === other.uid), 'second real account present');
const dailyByOther = require('../src/handlers/GetDailyLeaderboardByAccountID')
  .handler({ account_id: other.uid }, ctx);
assert.strictEqual(dailyByOther.self.account_id, other.uid, 'daily-by-id self = other real account');
assert.ok(dailyByOther.items.some((i) => i.account_id === kas.uid), 'caller pinned in daily-by-other');

// --- guild board: fresh real guild, dummy guild, pinning --------------------
kas.clan = { id: 1700000001, name: 'GuildKas', captain_id: kas.uid, members: [kas.uid], honor_point: 500, level: 2 };
const clanBoard = leaderboard.buildClanLeaderboardResponse(kas, { main_type: 1001, page_size: 50 });
assert.strictEqual(clanBoard.leaderboard_size, 5, '4 dummy guilds + real guild');
assert.strictEqual(clanBoard.self.clan_id, 1700000001, 'self = fresh real guild (DB copy had none)');
assert.ok(clanBoard.items.some((i) => i.clan_id === 1700000001), 'real guild in items');
roundTrip('ClanLeaderboardRes', clanBoard);
for (const mainType of [1001, 1002, 1003, 1004]) {
  const b = leaderboard.buildClanLeaderboardResponse(kas, { main_type: mainType, page_size: 50 });
  assert.ok(b.items.some((i) => i.clan_id === 1700000001), `clan main_type=${mainType} has real guild`);
  assert.strictEqual(b.self.clan_id, 1700000001, `clan main_type=${mainType} self`);
}

// Pinning: 8 more real guilds push GuildKas off a 10-row page.
for (let i = 0; i < 8; i++) {
  const uid = 10000100 + i;
  accounts.db.prepare('INSERT INTO accounts (account_id, state) VALUES (?, ?)').run(uid, JSON.stringify({
    uid, nickname: `GuildOwner${i}`, region: 'ME', ranking_points: 1500,
    season_stats: { games_played: 0, wins: 0, kills: 0 }, selected_items: {},
    clan: { id: 1700001000 + i, name: `GuildLain${i}`, captain_id: uid, members: [uid], honor_point: 90000 - i * 1000, level: 3 }
  }));
}
const clanPage = leaderboard.buildClanLeaderboardResponse(kas, { main_type: 1001, page_index: 0, page_size: 10 });
assert.strictEqual(clanPage.leaderboard_size, 13, '13 guilds total');
const myGuildRow = clanPage.items.find((i) => i.clan_id === 1700000001);
assert.ok(myGuildRow, 'caller guild pinned into first page');
assert.strictEqual(myGuildRow.pos, 13, 'pinned guild keeps honest pos');
assert.strictEqual(clanPage.self.pos, 13, 'clan self pos agrees');

// Joined a dummy guild: self is that guild, member count includes caller.
kas.clan = { id: dummy.DUMMY_CLAN_ID_BASE, name: 'Garuda Nusantara', role: 'member', members: [kas.uid] };
const dummyClanBoard = leaderboard.buildClanLeaderboardResponse(kas, { main_type: 1001, page_size: 50 });
assert.strictEqual(dummyClanBoard.leaderboard_size, 12, 'dummy guilds + 8 real guilds, no double-count');
assert.strictEqual(dummyClanBoard.self.clan_id, dummy.DUMMY_CLAN_ID_BASE, 'self = joined dummy guild');
assert.strictEqual(dummyClanBoard.self.clan_profile.clan_info.member_num, 6, 'member_num includes caller');

// --- handler path + flag off: real account still boards ---------------------
kas.clan = { id: 1700000001, name: 'GuildKas', captain_id: kas.uid, members: [kas.uid], honor_point: 500, level: 2 };
const handler = leaderboard.endpoints.find((e) => e.endpoint === 'Leaderboard').handler;
const viaHandler = handler({ main_type: 13, page_size: 20 }, ctx);
assert.ok(viaHandler.items.some((i) => i.account_id === kas.uid), 'handler CS board has real account');

process.env.FF22_DUMMY = '0';
const offBoard = leaderboard.buildLeaderboardResponse(kas, { main_type: 1, page_size: 10 });
assert.ok(offBoard.items.some((i) => i.account_id === kas.uid), 'flag off: real account still on BR board');
assert.ok(!offBoard.items.some((i) => dummy.isDummyPlayerId(i.account_id)), 'flag off: no dummies');
const offDaily = require('../src/handlers/GetTopNDailyLeaderboard').handler({}, ctx);
assert.ok(offDaily.items.some((i) => i.account_id === kas.uid), 'flag off: daily still serves real account');
// Clan type with flag off must still answer ClanLeaderboardRes bytes.
const clanCtx = { account: kas, logger, savePlayer() { return kas; }, res: null };
clanCtx.res = {
  headersSent: false, statusCode: 0, body: null,
  status(c) { this.statusCode = c; return this; },
  type() { return this; },
  send(buf) { this.body = buf; this.headersSent = true; return this; }
};
assert.strictEqual(handler({ main_type: 1001, page_size: 50 }, clanCtx), undefined);
const decodedClan = lookup('ClanLeaderboardRes').toObject(
  lookup('ClanLeaderboardRes').decode(clanCtx.res.body), { longs: Number, defaults: true });
assert.ok(decodedClan.items.some((i) => i.clan_id === 1700000001), 'flag off: real guild on clan board');
process.env.FF22_DUMMY = '1';

console.log('leaderboard-real-account.test.js: ALL PASS');
console.log(`  kasPos=${brScore.self.pos}/${brScore.leaderboard_size} csKills=${csKills.self.score} ` +
  `daily=${dailyMine.score} guildPos=${myGuildRow.pos}/${clanPage.leaderboard_size}`);

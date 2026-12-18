'use strict';

/**
 * Event claim-state test: claim -> status flips to claimed/disabled ->
 * repeat claim grants nothing -> state survives relog (JSON round-trip of
 * the persisted account document, which is how player.save/load works).
 *
 * Covers: activity missions (events/index.js), festival attendance, bingo,
 * clan lucky bags, clan war personal/team awards, clan race award
 * (DummyLobbyTabs.js), and the base 7-day attendance handlers.
 * Run AFTER applying the overlay to the unpacked server:
 *
 *   FF22_DUMMY=1 node tests/event-claim-state.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-claim-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const { lookup } = require('../src/protocol/protos');
const logger = { info() {}, warn() {}, error() {} };

function makeAccount(overrides = {}) {
  return Object.assign({
    uid: 10000001, account_id: 10000001, nickname: 'KasReal', region: 'ID',
    level: 30, exp: 0, liked: 10, coins: 1000, gems: 0, ranking_points: 1500,
    max_ranking_points: 1500, max_rank: 5,
    backpack: { items: [] },
    selected_items: { avatar_id: 101000001, banner_id: 901000036, head_pic: 902000011, clothes: [], slots: [], shows: [] },
    profile: { profiles: [{ avatar_id: 101000001, is_selected: true, clothes: [], equiped_skills: [] }] },
    clan: { id: 0, name: null, role: 'none', rank: 0, points: 0, members: [] },
    friends: [], virtual_friends: [], requests: [], mails: []
  }, overrides);
}
function makeCtx(account) {
  const ctx = {
    account, logger, saves: 0, req: { headers: { host: '127.0.0.1:3002' } },
    savePlayer() { ctx.saves += 1; return account; }
  };
  return ctx;
}
// Relog = account document persisted (player.save JSON) and loaded fresh.
function relog(account) { return JSON.parse(JSON.stringify(account)); }
function roundTrip(typeName, obj) {
  const T = lookup(typeName);
  assert.ok(T, `proto type ${typeName} must resolve`);
  const bytes = T.encode(T.fromObject(obj)).finish();
  assert.ok(bytes.length > 0, `${typeName} must encode non-empty`);
  return T.toObject(T.decode(bytes), { longs: Number, enums: Number, defaults: true });
}

(async () => {
  const tabs = require('../src/handlers/DummyLobbyTabs');
  const byEndpoint = Object.fromEntries(tabs.endpoints.map((e) => [e.endpoint, e]));
  const dummy = require('../src/handlers/_dummy');
  const events = require('../src/events');

  // ---- 1. Activity mission (daily login 10101): REACHED -> CLAIMED ----
  {
    const acc = makeAccount();
    const before = events.buildActivityInfoResponse(acc).activitys.find((a) => a.id === 10101);
    assert.strictEqual(before.state, events.STATE_REACHED, 'daily login claimable');
    const r1 = events.claimActivities(acc, [10101]);
    assert.strictEqual(r1.changed, true);
    assert.ok(r1.awards.coins > 0, 'claim grants coins');
    assert.strictEqual(r1.activitys.find((a) => a.id === 10101).state, events.STATE_CLAIMED,
      'status flips to claimed in claim result');
    const coinsAfter = acc.coins;
    const r2 = events.claimActivities(acc, [10101]);
    assert.strictEqual(r2.changed, false, 'repeat claim rejected');
    assert.strictEqual(r2.awards.coins, 0);
    assert.strictEqual(acc.coins, coinsAfter, 'no double grant');
    const acc2 = relog(acc);
    assert.strictEqual(
      events.buildActivityInfoResponse(acc2).activitys.find((a) => a.id === 10101).state,
      events.STATE_CLAIMED, 'claimed persists after relog');
    roundTrip('CSGetActivityInfoRes', events.buildActivityInfoResponse(acc2));
    console.log('activity mission: OK');
  }

  // ---- 2. Festival attendance: sign -> signed/disabled -> repeat no grant ----
  {
    const acc = makeAccount();
    const ctx = makeCtx(acc);
    let info = await byEndpoint.GetFestivalAttendanceInfo.handler({}, ctx);
    assert.strictEqual(info.is_signed_today, false);
    assert.strictEqual(info.attendance[0].signed, 0);
    const coinsBefore = acc.coins;
    await byEndpoint.FestivalAttendanceSignin.handler({}, ctx);
    assert.strictEqual(acc.coins, coinsBefore + 100, 'day-1 award granted');
    info = await byEndpoint.GetFestivalAttendanceInfo.handler({}, ctx);
    assert.strictEqual(info.is_signed_today, true, 'signed today after claim');
    assert.strictEqual(info.attendance[0].signed, 1, 'day 1 renders signed');
    await byEndpoint.FestivalAttendanceSignin.handler({}, ctx);
    assert.strictEqual(acc.coins, coinsBefore + 100, 'repeat sign-in grants nothing');
    const acc2 = relog(acc);
    info = await byEndpoint.GetFestivalAttendanceInfo.handler({}, makeCtx(acc2));
    assert.strictEqual(info.is_signed_today, true, 'festival signed persists after relog');
    assert.strictEqual(info.attendance[0].signed, 1);
    roundTrip('CSGetFestivalAttendanceInfoRes', info);
    console.log('festival attendance: OK');
  }

  // ---- 3. Bingo: claim -> awarded -> repeat rejected -> relog ----
  {
    const acc = makeAccount();
    const ctx = makeCtx(acc);
    assert.ok(byEndpoint.GetBingoRewards, 'GetBingoRewards endpoint registered');
    let info = await byEndpoint.GetBingoRewardsInfo.handler({}, ctx);
    assert.deepStrictEqual(info.rewards.map((r) => r.awarded), [false, false, false]);
    const coinsBefore = acc.coins;
    const claim1 = await byEndpoint.GetBingoRewards.handler({ id: 2 }, ctx);
    assert.strictEqual(claim1.rewards.coins, 200);
    assert.strictEqual(acc.coins, coinsBefore + 200);
    info = await byEndpoint.GetBingoRewardsInfo.handler({}, ctx);
    assert.strictEqual(info.rewards.find((r) => r.rewards_id === 2).awarded, true,
      'bingo reward renders awarded');
    const claim2 = await byEndpoint.GetBingoRewards.handler({ id: 2 }, ctx);
    assert.strictEqual(claim2.rewards.coins, 0, 'repeat bingo claim rejected');
    assert.strictEqual(acc.coins, coinsBefore + 200);
    const acc2 = relog(acc);
    info = await byEndpoint.GetBingoRewardsInfo.handler({}, makeCtx(acc2));
    assert.strictEqual(info.rewards.find((r) => r.rewards_id === 2).awarded, true,
      'bingo awarded persists after relog');
    roundTrip('CSGetBingoRewardsInfoRes', info);
    roundTrip('CSGetBingoRewardsRes', claim1);
    const flip = await byEndpoint.FlipBingo.handler({ activity_id: 10101 }, ctx);
    assert.strictEqual(flip.rewards.find((r) => r.rewards_id === 2).awarded, true);
    roundTrip('CSFlipBingoRes', flip);
    console.log('bingo: OK');
  }

  // ---- 4. Clan lucky bags: draw -> caller in draws, taken+1 -> repeat 0 ----
  {
    const acc = makeAccount();
    const ctx = makeCtx(acc);
    const clanId = dummy.dummyClanInfos(acc)[0].clan_id;
    let info = await byEndpoint.GetClanLuckyBagsInfo.handler({ clan_id: clanId }, ctx);
    const bag = info.lucky_bags[0];
    assert.ok(!info.draws.some((d) => d.account_id === acc.uid), 'not drawn yet');
    const draw1 = await byEndpoint.DrawClanLuckyBag.handler({ clan_id: clanId, bag_id: bag.bag_id }, ctx);
    assert.strictEqual(draw1.award_data.coins, 100);
    info = await byEndpoint.GetClanLuckyBagsInfo.handler({ clan_id: clanId }, ctx);
    assert.ok(info.draws.some((d) => d.account_id === acc.uid && d.bag_id === bag.bag_id),
      'caller draw reported so bag renders drawn/disabled');
    assert.strictEqual(info.lucky_bags[0].taken_num, bag.taken_num + 1, 'taken_num reflects draw');
    assert.ok(info.drew_big_lucky_bags.some((d) => d.bag_id === bag.bag_id), 'big bag draw reported');
    const draw2 = await byEndpoint.DrawClanLuckyBag.handler({ clan_id: clanId, bag_id: bag.bag_id }, ctx);
    assert.strictEqual(draw2.award_data.coins, 0, 'repeat draw rejected');
    // Draw the rest -> max flag flips.
    for (const b of info.lucky_bags.slice(1)) {
      await byEndpoint.DrawClanLuckyBag.handler({ clan_id: clanId, bag_id: b.bag_id }, ctx);
    }
    info = await byEndpoint.GetClanLuckyBagsInfo.handler({ clan_id: clanId }, ctx);
    assert.strictEqual(info.is_reach_max_draw_num, true, 'all bags drawn -> max flag');
    const acc2 = relog(acc);
    info = await byEndpoint.GetClanLuckyBagsInfo.handler({ clan_id: clanId }, makeCtx(acc2));
    assert.ok(info.draws.some((d) => d.account_id === acc.uid), 'draws persist after relog');
    assert.strictEqual(info.is_reach_max_draw_num, true);
    roundTrip('CSGetClanLuckyBagInfoRes', info);
    console.log('lucky bags: OK');
  }

  // ---- 5. Clan war personal + team + race awards ----
  {
    const acc = makeAccount();
    const ctx = makeCtx(acc);
    const clanId = dummy.dummyClanInfos(acc)[0].clan_id;
    let team = await byEndpoint.GetClanWarTeamInfo.handler({ clan_id: clanId }, ctx);
    assert.strictEqual(team.member_award_status.has_claimed_award, false);
    const coinsBefore = acc.coins;
    const personal1 = await byEndpoint.ClaimClanWarPersonalAward.handler({ clan_id: clanId }, ctx);
    assert.strictEqual(personal1.award_data.coins, 500);
    team = await byEndpoint.GetClanWarTeamInfo.handler({ clan_id: clanId }, ctx);
    assert.strictEqual(team.member_award_status.has_claimed_award, true,
      'personal award renders claimed');
    const personal2 = await byEndpoint.ClaimClanWarPersonalAward.handler({ clan_id: clanId }, ctx);
    assert.strictEqual(personal2.award_data.coins, 0, 'repeat personal claim rejected');

    await byEndpoint.ClaimClanWarTeamAward.handler({ award_level: 2, clan_id: clanId }, ctx);
    assert.strictEqual(acc.coins, coinsBefore + 500 + 2000, 'team award level 2 granted');
    await byEndpoint.ClaimClanWarTeamAward.handler({ award_level: 2, clan_id: clanId }, ctx);
    assert.strictEqual(acc.coins, coinsBefore + 2500, 'repeat team claim rejected');

    let race = await byEndpoint.GetClanRaceInfo.handler({ clan_id: clanId }, ctx);
    assert.ok(!race.exchange_info.some((r) => r.account_id === acc.uid), 'race not claimed yet');
    await byEndpoint.ClaimClanRaceAward.handler({ clan_id: clanId }, ctx);
    const afterRace = acc.coins;
    assert.ok(afterRace > coinsBefore + 2500, 'race award granted');
    race = await byEndpoint.GetClanRaceInfo.handler({ clan_id: clanId }, ctx);
    assert.ok(race.exchange_info.some((r) => r.account_id === acc.uid),
      'caller exchange row appears after race claim');
    await byEndpoint.ClaimClanRaceAward.handler({ clan_id: clanId }, ctx);
    assert.strictEqual(acc.coins, afterRace, 'repeat race claim rejected');

    const acc2 = relog(acc);
    const ctx2 = makeCtx(acc2);
    team = await byEndpoint.GetClanWarTeamInfo.handler({ clan_id: clanId }, ctx2);
    assert.strictEqual(team.member_award_status.has_claimed_award, true,
      'clan war claimed persists after relog');
    race = await byEndpoint.GetClanRaceInfo.handler({ clan_id: clanId }, ctx2);
    assert.ok(race.exchange_info.some((r) => r.account_id === acc.uid),
      'race claimed persists after relog');
    roundTrip('CSClanWarTeamInfoRes', team);
    roundTrip('CSGetClanRaceInfoRes', race);
    console.log('clan war/race: OK');
  }

  // ---- 6. Base 7-day attendance handlers (not overlay; verify only) ----
  {
    const { normalizeAttendanceState } = require('../src/handlers/GetAttendanceList');
    const acc = makeAccount({ attendance: { signed_days: [1], last_sign_date: '2999-01-01' } });
    // Simulate signed-today via the real normalizer with today's key.
    const { todayUtcKey } = require('../src/db/rank');
    acc.attendance.last_sign_date = todayUtcKey();
    const { isSignedToday } = normalizeAttendanceState(acc);
    assert.strictEqual(isSignedToday, true, 'base attendance signed-today state');
    const acc2 = relog(acc);
    assert.strictEqual(normalizeAttendanceState(acc2).isSignedToday, true,
      'base attendance persists after relog');
    console.log('base attendance: OK (already correct, unchanged)');
  }

  console.log('event-claim-state.test.js: ALL PASS');
  process.exit(0);
})().catch((err) => {
  console.error('event-claim-state.test.js: FAIL');
  console.error(err);
  process.exit(1);
});

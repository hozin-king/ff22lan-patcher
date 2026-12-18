'use strict';

/**
 * Smoke/unit test for the CS Ranked season overlay. Run AFTER applying the
 * overlay onto a copy of the server tree:
 *
 *   node tests/cs-ranked.test.js
 *
 * Mock ctx only; no network. Covers: rolling season window covers now (and
 * future/past months), login desc / config / player info season agreement,
 * player rank state derivation + cs_* mirroring, unknown-account fallback,
 * and protobuf encode->decode round-trips of every response touched.
 */

const assert = require('assert');

const { lookup } = require('../src/protocol/protos');
const { buildCsRankingConfig, buildCsPlayerInfo } = require('../src/handlers/_csrank');
const csRanked = require('../src/handlers/CSRanked');
const loginGetDesc = require('../src/handlers/LoginGetDesc');

const logger = { info() {}, warn() {}, error() {} };

function roundTrip(typeName, obj) {
  const T = lookup(typeName);
  assert(T, `proto type ${typeName} must resolve`);
  const buf = Buffer.from(T.encode(T.fromObject(obj)).finish());
  return T.toObject(T.decode(buf), { defaults: true });
}

function handlerFor(endpoint) {
  const entry = csRanked.endpoints.find((e) => e.endpoint === endpoint);
  assert(entry, `${endpoint} must be registered by CSRanked.js`);
  return entry;
}

(async () => {
  const nowSec = Math.floor(Date.now() / 1000);

  // --- Season config: window always covers now, ids/dates roll ------------
  const cfg = buildCsRankingConfig();
  const si = cfg.season_info;
  assert(si.id >= 7, `season id ${si.id}`);
  assert.strictEqual(si.season_name, `Season ${si.id}`);
  assert(si.open_time <= nowSec && nowSec <= si.end_time,
    `season window ${si.open_time}..${si.end_time} must cover now ${nowSec}`);
  assert.strictEqual(si.starting_ranking_point, 1000);
  assert.strictEqual(si.map_id, '1');
  assert.strictEqual(cfg.awards.length, 20, 'full award table, not the old [{rank:1}] placeholder');

  // Rolling: a date 14 months out is a later season whose window covers it;
  // a date before the Dec-2026 anchor still yields a covering window.
  for (const offsetMonths of [-30, -1, 0, 1, 14, 60]) {
    const t = new Date();
    t.setUTCMonth(t.getUTCMonth() + offsetMonths);
    const c = buildCsRankingConfig(t.getTime()).season_info;
    const sec = Math.floor(t.getTime() / 1000);
    assert(c.open_time <= sec && sec <= c.end_time,
      `offset ${offsetMonths}mo: window must cover the probe time`);
  }
  const later = buildCsRankingConfig(Date.now() + 400 * 86400 * 1000).season_info;
  assert(later.id > si.id, 'season id advances with time');

  const dCfg = roundTrip('CSGetCurrentOrRecentCSRankingSeasonConfigRes', cfg);
  assert.strictEqual(Number(dCfg.season_info.id), si.id);
  assert.strictEqual(Number(dCfg.season_info.end_time), si.end_time);
  assert.strictEqual(dCfg.season_info.starting_ranking_point, 1000);
  assert.strictEqual(dCfg.awards.length, 20);

  // --- Player info: derived from the settlement pool, mirrored to cs_* ----
  const account = {
    uid: 10000001, rank: 7, max_rank: 7, ranking_points: 1650,
    max_ranking_points: 1650, show_rank: true
  };
  const ctx = {
    account, logger, req: { headers: {} },
    savePlayer: async () => { ctx.saved = (ctx.saved || 0) + 1; }
  };
  const info = await handlerFor('GetPlayerCSRankingInfo').handler({ season_id: si.id }, ctx);
  assert.strictEqual(info.account_id, 10000001);
  assert.strictEqual(info.season_id, si.id, 'player season matches config season');
  assert.strictEqual(info.ranking_points, 1650, 'points come from the match_mode-6 settlement pool');
  assert.strictEqual(info.rank, 7, '1650 pts = Gold I (tier table)');
  assert.strictEqual(info.max_rank, 7);
  assert.strictEqual(info.is_hang_up_ban, false);
  assert.strictEqual(info.last_season_info, undefined, 'last_season_info omitted (client crash precedent)');
  assert.strictEqual(account.cs_rank, 7, 'cs_rank mirrored for group/room payloads');
  assert.strictEqual(account.cs_ranking_points, 1650);
  assert.strictEqual(account.cs_rank_season_id, si.id);
  assert(ctx.saved >= 1, 'mirrored state persisted');

  // Idempotent: second call changes nothing and does not re-save.
  const savedBefore = ctx.saved;
  const info2 = await handlerFor('InitPlayerCSRankingInfo').handler({}, ctx);
  assert.deepStrictEqual(info2, info);
  assert.strictEqual(ctx.saved, savedBefore, 'no redundant save');

  // Fresh account: valid Bronze state, never an empty/ended response.
  const fresh = buildCsPlayerInfo({ uid: 10000002, ranking_points: 1000, show_rank: true }).info;
  assert.strictEqual(fresh.rank, 1);
  assert.strictEqual(fresh.ranking_points, 1000);
  assert.strictEqual(fresh.season_id, si.id);

  const dInfo = roundTrip('CSPlayerCSRankingInfoRes', info);
  assert.strictEqual(Number(dInfo.account_id), 10000001);
  assert.strictEqual(dInfo.season_id, si.id);
  assert.strictEqual(dInfo.rank, 7);
  assert.strictEqual(dInfo.ranking_points, 1650);

  // --- ByAccountID: unknown id still gets a current-season state ----------
  const other = await handlerFor('GetPlayerCSRankingInfoByAccountID')
    .handler({ account_id: 42424242 }, ctx);
  assert.strictEqual(Number(other.account_id), 42424242);
  assert.strictEqual(other.season_id, si.id);
  assert.strictEqual(other.rank, 1);
  assert.strictEqual(other.ranking_points, 1000);

  // --- Season stats endpoint ----------------------------------------------
  const stats = handlerFor('GetPlayerCSRankingSeasonStats')
    .handler({ season_id: si.id, account_id: 10000001 }, ctx);
  assert.strictEqual(stats.season_id, si.id);
  assert.strictEqual(Number(stats.ranking_stats.account_id), 10000001);
  const dStats = roundTrip('CSPlayerCSRankingSeasonStatsRes', stats);
  assert.strictEqual(dStats.season_id, si.id);

  // --- Login desc: cs_ranking_res rolls with everything else --------------
  const desc = loginGetDesc.handler({}, ctx);
  assert(desc.cs_ranking_res, 'cs_ranking_res present');
  assert.strictEqual(desc.cs_ranking_res.season_info.id, si.id,
    'login desc CS season id matches config (was static id 1)');
  assert(desc.cs_ranking_res.season_info.open_time <= nowSec);
  assert(nowSec <= desc.cs_ranking_res.season_info.end_time);
  assert.strictEqual(desc.ranking_res.season_info.id, si.id, 'BR and CS seasons agree');
  const dDesc = roundTrip('LoginDescRes', desc);
  assert.strictEqual(Number(dDesc.cs_ranking_res.season_info.id), si.id);
  assert.strictEqual(Number(dDesc.cs_ranking_res.season_info.end_time), si.end_time);

  console.log('cs-ranked.test.js: ALL PASS');
  console.log(
    `  season=${si.id} "${si.season_name}" window=${new Date(si.open_time * 1000).toISOString()}..` +
    `${new Date(si.end_time * 1000).toISOString()} rank=${info.rank} points=${info.ranking_points}`
  );
})().catch((e) => { console.error(e); process.exit(1); });

'use strict';

/**
 * Test for the local redeem code DIAMOND3LV47 (BR Diamond III + Level 47).
 * Run AFTER applying the overlay onto a copy of the server tree:
 *
 *   node tests/redeem-diamond3lv47.test.js
 *
 * Throwaway SQLite DB (lan.db shape) + real player/events/lan-profiles
 * modules; no real account, no network except a loopback portal fetch.
 * Covers: mapping (rank 17 / 2900 RP / exp floor 215368), persistence in
 * accounts.state JSON + denormalised level column, idempotent second
 * redeem, never-lower for higher accounts, wrong-code rejection, portal
 * tab/code rendering + POST, and LAN profile sync (stale phone snapshot
 * conflicts instead of rolling back; /lan snapshot bumps revision once).
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
delete process.env.FF22_AUTO_REDEEM;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-redeem-test-'));
process.env.DB_FILE = path.join(tmpDir, 'lan.db');

const player = require('../src/db/player');
const accountsDb = require('../src/db/accounts');
const events = require('../src/events');
const lanProfiles = require('../src/lan/profiles');
const { BR_RANK_TIERS, computeRankFromPoints, normalizeAccountRank } = require('../src/db/rank');
const { minExpForLevel, levelForExp, ensureProgressiveLevel } = require('../src/db/level');

function publicProfile(account) {
  const {
    open_id: _a, open_id_type: _b, device_id: _c, client_version: _d,
    token: _e, token_created_at: _f, uid: _g, account_id: _h,
    raw_login: _i, banned: _j, authorized: _k, last_login_at: _l, ...state
  } = account;
  return state;
}
const digest = (v) => crypto.createHash('sha256').update(v).digest('hex');

(async () => {
  // --- mapping proof -----------------------------------------------------
  const tier = BR_RANK_TIERS.find((t) => t.name === 'Diamond III');
  assert.deepStrictEqual(
    { rank: tier.rank, min: tier.minPoints, max: tier.maxPoints },
    { rank: 17, min: 2900, max: 3049 });
  assert.strictEqual(computeRankFromPoints(2900), 17);
  assert.strictEqual(minExpForLevel(47), 215368);
  assert.strictEqual(levelForExp(215368), 47);
  assert.strictEqual(events.DIAMOND3LV47_CODE, 'DIAMOND3LV47');

  // --- fresh low account + LAN profile row (pre-redeem snapshot) ---------
  const acc = player.createFromLogin({ open_id: 'lan:test-profile', nickname: 'RedeemTester' });
  acc.level = 5; acc.exp = 2000; acc.level_migrated = true;
  acc.ranking_points = 1200; acc.rank = 3; acc.max_rank = 3; acc.max_ranking_points = 1200;
  acc.token = 'a'.repeat(64);
  player.save(acc);
  const uid = acc.uid;
  const preState = publicProfile(player.getById(uid));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const profileId = crypto.randomUUID();
  accountsDb.db.prepare(
    'INSERT INTO lan_profiles (profile_id, public_key, permanent_uid, local_uid, revision, state_hash) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(profileId, publicKeyB64, 123456789, uid, 5, digest(JSON.stringify(preState)));

  // --- wrong code rejected, nothing changes ------------------------------
  const bad = await events.redeemAnyCode(String(uid), 'DIAMOND3LV48');
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(player.getById(uid).level, 5);

  // --- redeem via the generic portal path --------------------------------
  const res = await events.redeemAnyCode(String(uid), ' diamond3lv47 ');
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(res.event, 'diamond3lv47');
  assert.strictEqual(res.changed, true);
  assert.strictEqual(res.level, 47);
  assert.strictEqual(res.rank, 17);
  assert.strictEqual(res.rankName, 'Diamond III');
  assert.strictEqual(res.rankingPoints, 2900);

  // Persisted in lan.db: state JSON + denormalised level column.
  const row = accountsDb.db.prepare('SELECT level, state FROM accounts WHERE account_id = ?').get(uid);
  const stored = JSON.parse(row.state);
  assert.strictEqual(row.level, 47);
  assert.strictEqual(stored.level, 47);
  assert.strictEqual(stored.exp, 215368);
  assert.strictEqual(stored.rank, 17);
  assert.strictEqual(stored.max_rank, 17);
  assert.strictEqual(stored.ranking_points, 2900);
  assert.strictEqual(stored.max_ranking_points, 2900);
  assert.strictEqual(stored.diamond3lv47_redeemed_code, 'DIAMOND3LV47');
  // Login-time recomputation must not undo it.
  const reloaded = player.getById(uid);
  ensureProgressiveLevel(reloaded);
  assert.strictEqual(reloaded.level, 47);
  assert.strictEqual(normalizeAccountRank(reloaded).rank, 17);

  // --- stale phone snapshot cannot roll the redeem back ------------------
  const nonce = lanProfiles.challenge();
  const payload = JSON.stringify({
    profileId, uid: 123456789, revision: 6, state: preState, publicKey: publicKeyB64
  });
  const signature = crypto.sign(null, Buffer.from(`ff22-lan-v1\n${nonce}\n${payload}`), privateKey)
    .toString('base64');
  const admitRes = lanProfiles.admit({ nonce, payload, signature });
  assert.deepStrictEqual(admitRes, { conflict: true });
  assert.strictEqual(player.getById(uid).level, 47, 'host redeem survives stale admit');

  // --- snapshot sync: revision bumps once, carries new state -------------
  const snap1 = lanProfiles.snapshot(`lan:${profileId}`, 'a'.repeat(64));
  assert.strictEqual(snap1.revision, 6);
  assert.strictEqual(snap1.state.level, 47);
  assert.strictEqual(snap1.state.rank, 17);
  assert.strictEqual(snap1.state.ranking_points, 2900);
  const snap2 = lanProfiles.snapshot(`lan:${profileId}`, 'a'.repeat(64));
  assert.strictEqual(snap2.revision, 6, 'no change -> no revision bump');

  // --- idempotent second redeem ------------------------------------------
  const again = await events.redeemDiamond3Lv47Code(String(uid), 'DIAMOND3LV47');
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.changed, false);
  assert.strictEqual(again.alreadyRedeemed, true);
  assert.strictEqual(again.level, 47);
  assert.strictEqual(again.rankingPoints, 2900);
  const mails = player.getById(uid).mails.filter((m) => m.dedupe_key === `diamond3lv47_${uid}`
    || (m.title || '').includes('Diamond III'));
  assert.strictEqual(mails.length, 1, 'exactly one redeem mail');

  // --- higher account is never lowered ------------------------------------
  const pro = player.createFromLogin({ open_id: 'pro-tester', nickname: 'ProTester' });
  pro.exp = minExpForLevel(60); pro.level = 60; pro.level_migrated = true;
  pro.ranking_points = 3400; pro.rank = 19; pro.max_rank = 19; pro.max_ranking_points = 3400;
  player.save(pro);
  const proRes = await events.redeemDiamond3Lv47Code('ProTester', 'DIAMOND3LV47');
  assert.strictEqual(proRes.ok, true);
  assert.strictEqual(proRes.level, 60);
  assert.strictEqual(proRes.rank, 19);
  assert.strictEqual(proRes.rankingPoints, 3400);
  assert.strictEqual(player.getById(pro.uid).exp, minExpForLevel(60));

  // --- portal: tab + code rendered, POST works ----------------------------
  const express = require('express');
  const app = express();
  app.use('/events', require('../src/routes/eventsWeb'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const page = await (await fetch(`${base}/events/diamond3lv47`)).text();
    assert(page.includes('DIAMOND3LV47'), 'portal shows the code');
    assert(page.includes('Diamond 3 + Lv.47'), 'portal tab present');
    assert(page.includes('Diamond III'), 'portal explains reward');
    const mainPage = await (await fetch(`${base}/events/redeem`)).text();
    assert(mainPage.includes('DIAMOND3LV47'), 'main redeem page also shows the code');
    const post = await (await fetch(`${base}/events/diamond3lv47`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: String(uid), code: 'DIAMOND3LV47' })
    })).json();
    assert.strictEqual(post.ok, true);
    assert.strictEqual(post.changed, false, 'portal re-redeem is idempotent');
  } finally {
    server.close();
  }

  console.log('redeem-diamond3lv47.test.js: ALL PASS');
  console.log('  code=DIAMOND3LV47 rank=17(Diamond III,2900RP) level=47(exp=215368) idempotent=1 never-lower=1 lan-sync=conflict+rev6 portal=1');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

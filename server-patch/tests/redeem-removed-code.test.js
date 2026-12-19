'use strict';
/** v2.42: kode lama terhapus; redeem lain tetap bekerja. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
delete process.env.FF22_AUTO_REDEEM;
process.env.DB_FILE = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-removed-code-test-')), 'lan.db');
const player = require('../src/db/player');
const events = require('../src/events');

(async () => {
  assert.strictEqual(events.GMMAXALL_CODE, undefined);
  assert.strictEqual(events.redeemGmMaxAllCode, undefined);
  assert.strictEqual(events.applyGmMaxAll, undefined);

  const acc = player.createFromLogin({
    open_id: 'lan:removed-code-test', nickname: 'RemovedCodeTester'
  });
  acc.level = 5;
  acc.exp = 2000;
  acc.level_migrated = true;
  acc.ranking_points = 1200;
  acc.rank = 3;
  acc.coins = 122340;
  acc.gems = 98423;
  acc.wallet = { coins: acc.coins, gems: acc.gems };
  player.save(acc);
  const before = JSON.stringify(player.getById(acc.uid));

  for (const mode of ['', 'unlock_all', 'vbadge', 'gmmaxall', 'gm']) {
    const res = await events.redeemAnyCode(
      String(acc.uid), 'GMMAXALL', mode);
    assert.strictEqual(res.ok, false, mode + ' ' + JSON.stringify(res));
  }
  assert.strictEqual(JSON.stringify(player.getById(acc.uid)), before);

  const express = require('express');
  const app = express();
  app.use('/events', require('../src/routes/eventsWeb'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.strictEqual((await fetch(`${base}/events/gmmaxall`)).status, 404);
    const gonePost = await fetch(`${base}/events/gmmaxall`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: String(acc.uid), code: 'GMMAXALL' })
    });
    assert.strictEqual(gonePost.status, 404);
    for (const ep of ['/events/redeem', '/events/unlock-all']) {
      const res = await fetch(base + ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: String(acc.uid), code: 'GMMAXALL' })
      });
      assert.strictEqual(res.status, 400, ep);
      assert.strictEqual((await res.json()).ok, false, ep);
    }
    const main = await (await fetch(`${base}/events/redeem`)).text();
    assert(!/GMMAXALL|GM Max/.test(main));
    assert(main.includes('Unlock Everything'));
    assert(main.includes('Diamond 3 + Lv.47'));
  } finally {
    server.close();
  }
  assert.strictEqual(JSON.stringify(player.getById(acc.uid)), before);

  const unlock = await events.redeemAnyCode(
    String(acc.uid), 'UNLOCKALL170', 'unlock_all');
  assert.strictEqual(unlock.ok, true, JSON.stringify(unlock));
  assert.strictEqual(player.getById(acc.uid).all_items_unlocked, true);

  console.log('redeem-removed-code.test.js: ALL PASS');
  console.log('  handler=0 portal=404 label=0 akun-unchanged=1 unlock-all=1');
})().catch((err) => { console.error(err); process.exit(1); });

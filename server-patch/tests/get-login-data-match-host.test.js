'use strict';

/**
 * GetLoginData matchHost embedded: alamat lokal socket klien mengalahkan
 * pin 127.0.0.1 (MATCH_PUBLIC_HOST/SERVER_PUBLIC_HOST) agar guest LAN
 * diarahkan ke ponsel host, bukan ke dirinya sendiri. Host lokal lewat
 * 127.0.0.1 tetap mendapat 127.0.0.1.
 *
 * Jalankan di pohon server terakit (overlay terpasang):
 *   node tests/get-login-data-match-host.test.js
 */

const assert = require('assert');
const path = require('path');

process.env.FF22_EMBEDDED = '1';
process.env.MATCH_PUBLIC_HOST = '127.0.0.1';
process.env.SERVER_PUBLIC_HOST = '127.0.0.1';
delete process.env.FF22_AUTO_REDEEM;

const src = (...p) => path.join(__dirname, '..', ...p);
function stub(rel, exports) {
  const resolved = require.resolve(src(...rel));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

// Pin 127.0.0.1 persis seperti .env embedded di ponsel host.
stub(['config', 'default'], {
  protocol: { publicHost: '127.0.0.1', gameServerPort: '10100', chatPort: '10200' },
  domains: { match: '127.0.0.1', tcp: '' },
  ports: { tcp: 10300 }
});
stub(['src', 'utils', 'address'], { getLocalIp: async () => '127.0.0.1' });
stub(['src', 'handlers', '_authGate'], {
  checkBan: async () => null,
  reject: () => ({})
});
stub(['src', 'handlers', '_shared'], {
  requireAccount: (ctx) => ctx.account,
  nowSecs: () => 1700000000,
  serverUrl: () => 'http://127.0.0.1:3002',
  DEFAULT_REGION: 'US',
  effectiveAccountType: () => 1,
  effectiveRole: () => 0
});
stub(['src', 'db', 'rank'], {
  ensureAccountRankSeason: () => ({ changed: false, season: { seasonName: 'S1', seasonId: 1 } }),
  normalizeAccountRank: () => ({ rank: 1, maxRank: 1, points: 0, showRank: true, tokenNum: 0 })
});
stub(['src', 'db', 'level'], { ensureProgressiveLevel: () => false });
stub(['src', 'events'], { ensureEventState: () => ({ changed: false }), autoRedeemAll: async () => {} });
stub(['src', 'db', 'player'], { getById: () => null });

const { handler } = require(src('src', 'handlers', 'GetLoginData'));

const account = {
  uid: 1001, open_id: 'guest-1', region: 'ID', nickname: 'Guest',
  created_at: 1700000000000, level: 10, exp: 0, coins: 0, gems: 0,
  clan: null, v_badge: true, all_items_unlocked: true, elite_pass: false
};
const logger = { info() {}, warn() {}, error() {} };

async function login(localAddress) {
  const ctx = {
    account: { ...account },
    logger,
    req: { socket: { localAddress }, headers: { host: '127.0.0.1:3002' } }
  };
  return handler({}, ctx);
}

(async () => {
  const guest = await login('192.168.1.50');
  assert.strictEqual(guest.game_server_node_manager[0].server_ip, '192.168.1.50',
    'guest: node ping host = IP LAN host, bukan pin 127.0.0.1');
  assert.strictEqual(guest.ping_addr_desc_list[0].ip, '192.168.1.50',
    'guest: ping addr = IP LAN host');
  // Chat global + notifikasi mengikuti aturan yang sama: guest tidak
  // boleh diarahkan ke 127.0.0.1:10200 (ponselnya sendiri) — itu yang
  // membuat chat global/tab Rekrut kosong di guest.
  assert.strictEqual(guest.chat_addr, '192.168.1.50:10200',
    'guest: chat_addr = IP LAN host:10200, bukan pin 127.0.0.1');
  assert.strictEqual(guest.notification_channel, '192.168.1.50:10300',
    'guest: notification_channel = IP LAN host:10300');

  const host = await login('127.0.0.1');
  assert.strictEqual(host.game_server_node_manager[0].server_ip, '127.0.0.1',
    'host lokal tetap 127.0.0.1');
  assert.strictEqual(host.chat_addr, '127.0.0.1:10200', 'host: chat tetap 127.0.0.1:10200');
  assert.strictEqual(host.notification_channel, '127.0.0.1:10300',
    'host: notifikasi tetap 127.0.0.1:10300');

  const v4mapped = await login('::ffff:192.168.1.51');
  assert.strictEqual(v4mapped.game_server_node_manager[0].server_ip, '192.168.1.51',
    '::ffff: dilepas');

  const wildcard = await login('0.0.0.0');
  assert.strictEqual(wildcard.game_server_node_manager[0].server_ip, '127.0.0.1',
    'socket wildcard jatuh ke pin/fallback');

  console.log('get-login-data-match-host: ALL PASS');
})().catch((e) => { console.error(e); process.exit(1); });

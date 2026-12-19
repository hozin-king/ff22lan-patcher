// Tes dashboard real-time: root / + /status + GET /v1/public/stats.
// Kontrak: dashboard-draft/CONTRACT.md. D1 palsu SQLite Node, tanpa deploy.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { DASHBOARD_HTML, DASHBOARD_CSS, DASHBOARD_JS }
  from '../src/dashboard-assets.js';

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(new URL('../migrations/', import.meta.url))
      .filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(fs.readFileSync(new URL('../migrations/' + f, import.meta.url), 'utf8'));
  }
  const wrap = (sql, binds = []) => ({
    bind: (...b) => wrap(sql, b),
    first: async () => db.prepare(sql).get(...binds) || null,
    all: async () => ({ results: db.prepare(sql).all(...binds) }),
    run: async () => {
      const r = db.prepare(sql).run(...binds);
      return { meta: { last_row_id: Number(r.lastInsertRowid) } };
    },
    _sql: sql, _binds: binds
  });
  return {
    DB: {
      prepare: (sql) => wrap(sql),
      batch: async (stmts) => { for (const s of stmts) await s.run(); }
    }
  };
}

async function call(env, method, path, headers = {}) {
  const req = new Request('https://social.test' + path, { method, headers });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) { /* html/css/js */ }
  return { status: res.status, text, json, headers: res.headers };
}

const STATS_KEYS = [
  'schema_version', 'generated_at', 'status', 'online_5m_avg',
  'chat_last_1h', 'chat_last_24h', 'load_percent', 'latency_p50_ms',
  'latency_p95_ms', 'error_rate_percent_1h', 'requests_per_minute_5m_avg',
  'uptime_percent_30d', 'accounts_total', 'accounts', 'history'
];
const ACCOUNT_KEYS = ['nickname', 'uid', 'guild', 'guild_name', 'guild_tag', 'online',
  'replay_count', 'maps_downloaded', 'backsound_owned'];
const POINT_KEYS = ['t', 'online', 'chat_count', 'load_percent', 'latency_p95_ms'];

function currentBucket(now = Date.now()) {
  return Math.floor(now / 300000) * 300000;
}

async function seedOnlineChat(env, users, messages) {
  const t = Date.now() - 5000; // heartbeat/chat real-time
  for (let i = 0; i < users; i++) {
    await env.DB.prepare(
      'INSERT INTO sessions(token_hash, uid, profile_id, expires_at, created_at, last_seen_at) '
      + 'VALUES(?,?,?,?,?,?)')
      .bind('hash' + i, 100000001 + i, 'profile-' + i, t + 3600000, t, t).run();
    await env.DB.prepare(
      'INSERT INTO profiles(uid, profile_id, public_key, nickname, bio) VALUES(?,?,?,?,?)')
      .bind(100000001 + i, 'profile-' + i, 'key', 'RahasiaNama' + i, 'bio rahasia').run();
  }
  for (let i = 0; i < messages; i++) {
    await env.DB.prepare(
      'INSERT INTO chat_messages(kind, from_uid, content, created_at) VALUES(?,?,?,?)')
      .bind(i % 2 ? 'dm' : 'global', 100000001, 'isi chat rahasia ' + i, t).run();
  }
}

test('stats: agregat aman sesuai kontrak, tanpa data pribadi', async () => {
  const env = makeEnv();
  await seedOnlineChat(env, 6, 7);
  // Bucket berjalan + sebelumnya masing-masing 2500 req: jendela 5 menit
  // berjalan selalu setara 500 rpm; kapasitas 1000 rpm -> beban 50%.
  // Latensi gabungan: 20x <=50ms + 20x <=100ms. Galat 50/5000 = 1,0%.
  for (const bucket of [currentBucket() - 300000, currentBucket()]) {
    await env.DB.prepare(
      'INSERT INTO public_stats_buckets(bucket_start, requests, errors, lat_2, lat_3) '
      + 'VALUES(?,?,?,?,?)')
      .bind(bucket, 2500, 25, 10, 10).run();
  }

  const res = await call(env, 'GET', '/v1/public/stats');
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(Object.keys(res.json).sort(), [...STATS_KEYS].sort());
  assert.equal(res.json.schema_version, 1);
  assert.equal(res.json.status, 'operational');
  assert.equal(res.json.online_5m_avg, 6);
  assert.equal(res.json.chat_last_1h, 7);
  assert.equal(res.json.chat_last_24h, 7);
  // Seed kedua bucket penuh: beban jendela berjalan 50-100% tergantung
  // posisi dalam bucket; yang penting bergerak real-time, bukan bucket lama.
  assert.ok(res.json.load_percent >= 50 && res.json.load_percent <= 100);
  assert.ok(res.json.requests_per_minute_5m_avg >= 500
    && res.json.requests_per_minute_5m_avg <= 1000);
  assert.equal(res.json.latency_p50_ms, 50);
  assert.equal(res.json.latency_p95_ms, 100);
  assert.equal(res.json.error_rate_percent_1h, 1.0);
  assert.equal(res.json.uptime_percent_30d, null); // tidak dikarang
  // Akun terdaftar (Kas): total + nama/ID/guild/online saja.
  assert.equal(res.json.accounts_total, 6);
  assert.equal(res.json.accounts.length, 6);
  for (const account of res.json.accounts) {
    assert.deepEqual(Object.keys(account).sort(), [...ACCOUNT_KEYS].sort());
    assert.match(account.nickname, /^RahasiaNama\d$/);
    assert.ok(account.uid >= 100000001 && account.uid <= 100000006);
    assert.equal(account.guild, null);
    assert.equal(account.guild_name, null);
    assert.equal(account.guild_tag, null);
    assert.equal(account.online, true);
  }
  // generated_at real-time presisi detik, tidak tertunda semenit.
  const gen = Date.parse(res.json.generated_at);
  assert.equal(gen % 1000, 0);
  assert.ok(Math.abs(Date.now() - gen) < 10000, 'data real-time');
  // History 72 titik kronologis, kunci persis kontrak.
  assert.equal(res.json.history.length, 72);
  for (const point of res.json.history) {
    assert.deepEqual(Object.keys(point).sort(), [...POINT_KEYS].sort());
  }
  const times = res.json.history.map((p) => Date.parse(p.t));
  assert.ok(times.every((v, i) => i === 0 || v - times[i - 1] === 300000));
  const last = res.json.history[71];
  assert.equal(last.load_percent, res.json.load_percent);
  assert.equal(last.latency_p95_ms, 100);
  // Nama+ID memang tampil (permintaan Kas); selain itu tanpa data
  // pribadi/isi chat/profile_id/public key/hash sesi dalam bentuk apa pun.
  for (const secret of ['bio rahasia', 'isi chat rahasia',
      'profile-', 'hash0']) {
    assert.ok(!res.text.includes(secret), 'bocor: ' + secret);
  }
  // Header kontrak.
  assert.equal(res.headers.get('content-type'),
    'application/json; charset=utf-8');
  assert.equal(res.headers.get('cache-control'),
    'public, max-age=5, s-maxage=5, stale-while-revalidate=10');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.ok(res.headers.get('etag'));

  // ETag/304 + HEAD + cache in-isolate (badan sama).
  const again = await call(env, 'GET', '/v1/public/stats');
  assert.equal(again.text, res.text);
  const notModified = await call(env, 'GET', '/v1/public/stats',
    { 'if-none-match': res.headers.get('etag') });
  assert.equal(notModified.status, 304);
  assert.equal(notModified.text, '');
  const head = await call(env, 'HEAD', '/v1/public/stats');
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
  // Auth palsu tidak dibaca/diperlukan.
  const bogus = await call(env, 'GET', '/v1/public/stats',
    { authorization: 'Bearer ' + 'a'.repeat(64) });
  assert.equal(bogus.status, 200);
});

test('stats: hitungan kecil tampil apa adanya, query/method ditolak', async () => {
  const env = makeEnv();
  await seedOnlineChat(env, 3, 4);
  const res = await call(env, 'GET', '/v1/public/stats');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.online_5m_avg, 3);
  assert.equal(res.json.chat_last_1h, 4);
  assert.equal(res.json.chat_last_24h, 4);
  assert.equal(res.json.accounts_total, 3);
  assert.equal(res.json.accounts.length, 3);
  assert.equal(res.json.load_percent, 0);
  assert.equal(res.json.requests_per_minute_5m_avg, 0);
  assert.equal(res.json.latency_p50_ms, null);
  assert.equal(res.json.latency_p95_ms, null);
  assert.equal(res.json.error_rate_percent_1h, null);
  assert.equal(res.json.history.length, 72);
  for (const point of res.json.history.slice(0, -1)) {
    assert.equal(point.online, null);
    assert.equal(point.chat_count, 0);
    assert.equal(point.load_percent, null);
    assert.equal(point.latency_p95_ms, null);
  }
  const current = res.json.history.at(-1);
  assert.equal(current.online, 3);
  assert.equal(current.chat_count, 4);
  assert.equal(current.load_percent, 0);
  // Parameter bebas = serangan selisih; ditolak.
  assert.equal((await call(env, 'GET', '/v1/public/stats?channel=global')).status, 400);
  assert.equal((await call(env, 'GET', '/v1/public/stats?since=0')).status, 400);
  const post = await call(env, 'POST', '/v1/public/stats');
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
});

test('dashboard root / + /status: aset tertanam = draf, header keamanan', async () => {
  const env = makeEnv();
  const root = await call(env, 'GET', '/');
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type'), /text\/html/);
  assert.match(root.text, /Status Server FF22LAN/);
  assert.match(root.text, /tiap 5 detik/);
  assert.match(root.text, /Akun Terdaftar/);
  assert.match(root.text, /id="accounts-table"/);
  assert.equal((await call(env, 'GET', '/dashboard.css')).status, 200);
  assert.equal((await call(env, 'GET', '/dashboard.js')).status, 200);
  const page = await call(env, 'GET', '/status');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.text, /Status Server FF22LAN/);
  assert.match(page.text, /\/status\/dashboard\.css/);
  assert.match(page.text, /\/status\/dashboard\.js/);
  const csp = page.headers.get('content-security-policy');
  for (const part of ["default-src 'none'", "script-src 'self'",
      "style-src 'self'", "connect-src 'self'", "frame-ancestors 'none'"]) {
    assert.ok(csp.includes(part), part);
  }
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(page.headers.get('cache-control'), 'public, max-age=300');

  const css = await call(env, 'GET', '/status/dashboard.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
  const js = await call(env, 'GET', '/status/dashboard.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.match(js.text, /\/v1\/public\/stats/);
  assert.match(js.text, /5_000/);
  assert.equal((await call(env, 'POST', '/status')).status, 405);
  assert.equal((await call(env, 'HEAD', '/status')).text, '');

  // Aset tertanam tidak drift dari sumber draf (selain awalan /status).
  const draft = (rel) => fs.readFileSync(
    new URL('../dashboard-draft/public/' + rel, import.meta.url), 'utf8');
  assert.equal(DASHBOARD_HTML, draft('index.html')
    .replaceAll('./dashboard.css', '/status/dashboard.css')
    .replaceAll('./dashboard.js', '/status/dashboard.js'));
  assert.equal(DASHBOARD_CSS, draft('dashboard.css'));
  assert.equal(DASHBOARD_JS, draft('dashboard.js'));
});

test('metrik agregat tercatat dari API, stats/dashboard tidak ikut', async () => {
  const env = makeEnv();
  const health = await call(env, 'GET', '/v1/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.version, '2.49.2');
  await call(env, 'GET', '/status');
  await call(env, 'GET', '/v1/public/stats');
  const row = await env.DB.prepare(
    'SELECT COALESCE(SUM(requests),0) AS n, COALESCE(SUM(errors),0) AS e '
    + 'FROM public_stats_buckets').first();
  assert.equal(Number(row.n), 1); // hanya /v1/health
  assert.equal(Number(row.e), 0);
});

// Tes Settings Sync v2.49.1: upload pengaturan akun ke D1 lalu
// download lagi persis sama, hanya pemilik sesi yang bisa mengakses.
// D1 palsu SQLite, semua migrasi, auth Ed25519 asli (pola guild.test).
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';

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
  const env = {
    FF22_SOCIAL_SYNC_SECRET: 'test-secret',
    DB: {
      prepare: (sql) => wrap(sql),
      batch: async (stmts) => { for (const s of stmts) await s.run(); }
    }
  };
  return { env, db };
}

async function callRaw(env, method, path, rawBody, headers = {}) {
  const req = new Request('https://social.test' + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: rawBody == null ? undefined : rawBody
  });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  return { status: res.status, text, json: text ? JSON.parse(text) : null };
}
const call = (env, method, path, body, headers) =>
  callRaw(env, method, path, body == null ? null : JSON.stringify(body), headers);

async function authAs(env, identity, uid) {
  const ch = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: identity.profileId, uid, public_key: identity.publicKey });
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  const sig = await crypto.subtle.sign('Ed25519', identity.pair.privateKey,
    new TextEncoder().encode(ch.json.sign));
  const v = await call(env, 'POST', '/v1/auth/verify',
    { profile_id: identity.profileId, uid, nonce: ch.json.nonce,
      signature: Buffer.from(sig).toString('base64') });
  assert.equal(v.status, 200, JSON.stringify(v.json));
  return { authorization: 'Bearer ' + v.json.token };
}

async function makeUser(env, uid, nickname) {
  const profileId = crypto.randomUUID();
  const pair = await crypto.subtle.generateKey(
    { name: 'Ed25519' }, true, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  const identity = { profileId, pair,
    publicKey: Buffer.from(spki).toString('base64') };
  const auth = await authAs(env, identity, uid);
  const up = await call(env, 'POST', '/v1/profile',
    { uid, nickname, bio: 'bio ' + nickname, level: 30 }, auth);
  assert.equal(up.status, 200, JSON.stringify(up.json));
  return { uid, nickname, auth, ...identity };
}

test('upload lalu download sama persis; upload kedua menimpa, version naik', async () => {
  const { env } = makeEnv();
  const health = await call(env, 'GET', '/v1/health');
  assert.equal(health.json.version, '2.49.2');
  const kas = await makeUser(env, 100000401, 'Kas');

  // Belum pernah upload: download 404 jelas, meta exists=false.
  const kosong = await call(env, 'GET', '/v1/settings/download', null, kas.auth);
  assert.equal(kosong.status, 404);
  assert.equal(kosong.json.error, 'settings_not_found');
  assert.equal(kosong.json.settings, null);
  assert.equal(kosong.json.version, 0);
  const meta0 = await call(env, 'GET', '/v1/settings/meta', null, kas.auth);
  assert.deepEqual(
    { exists: meta0.json.exists, version: meta0.json.version },
    { exists: false, version: 0 });

  const settings = {
    sensitivity: 87.5, gyro: true, hud: null,
    layout: { fire_button: { x: 0.82, y: 0.61 }, scope: [1, 2, 4] },
    crosshair: 'hijau ✓', binds: ['A', 'B'], volume: { sfx: 70, music: 0 }
  };
  const up1 = await call(env, 'POST', '/v1/settings/upload',
    { settings, device_label: 'HP Kas' }, kas.auth);
  assert.equal(up1.status, 200, JSON.stringify(up1.json));
  assert.equal(up1.json.version, 1);
  assert.ok(up1.json.updated_at > 0);
  assert.equal(up1.json.device_label, 'HP Kas');

  const down1 = await call(env, 'GET', '/v1/settings/download', null, kas.auth);
  assert.equal(down1.status, 200);
  assert.deepEqual(down1.json.settings, settings);
  assert.equal(down1.json.version, 1);
  assert.equal(down1.json.updated_at, up1.json.updated_at);
  assert.equal(down1.json.device_label, 'HP Kas');

  const meta1 = await call(env, 'GET', '/v1/settings/meta', null, kas.auth);
  assert.equal(meta1.json.exists, true);
  assert.equal(meta1.json.version, 1);
  assert.equal(meta1.json.size_bytes,
    new TextEncoder().encode(JSON.stringify(settings)).length);

  // Upload kedua menimpa utuh (bukan merge) dan version naik.
  const settings2 = { sensitivity: 90, gyro: false };
  const up2 = await call(env, 'POST', '/v1/settings/upload',
    { settings: settings2 }, kas.auth);
  assert.equal(up2.status, 200);
  assert.equal(up2.json.version, 2);
  const down2 = await call(env, 'GET', '/v1/settings/download', null, kas.auth);
  assert.deepEqual(down2.json.settings, settings2);
  assert.equal(down2.json.version, 2);
  assert.equal(down2.json.device_label, '');
});

test('akun lain tidak bisa ambil; uid body diabaikan (anti-spoof); tanpa sesi 401', async () => {
  const { env, db } = makeEnv();
  const kas = await makeUser(env, 100000402, 'Kas');
  const lain = await makeUser(env, 100000403, 'Lain');

  // Tanpa sesi / token ngawur: semua endpoint settings 401.
  assert.equal((await call(env, 'POST', '/v1/settings/upload',
    { settings: { a: 1 } })).status, 401);
  assert.equal((await call(env, 'GET', '/v1/settings/download')).status, 401);
  assert.equal((await call(env, 'GET', '/v1/settings/meta')).status, 401);
  assert.equal((await call(env, 'GET', '/v1/settings/download', null,
    { authorization: 'Bearer ' + '0'.repeat(64) })).status, 401);

  // Anti-spoof: body mengaku uid Lain, tetap tersimpan atas nama Kas.
  const up = await call(env, 'POST', '/v1/settings/upload',
    { uid: lain.uid, settings: { rahasia: 'punya-kas' } }, kas.auth);
  assert.equal(up.status, 200);
  const rows = db.prepare('SELECT uid FROM account_settings').all();
  assert.deepEqual(rows.map((r) => Number(r.uid)), [kas.uid]);

  // Lain tidak bisa mengambil settings Kas (download hanya milik sesi).
  const downLain = await call(env, 'GET', '/v1/settings/download', null, lain.auth);
  assert.equal(downLain.status, 404);
  assert.equal(downLain.json.settings, null);
  const metaLain = await call(env, 'GET', '/v1/settings/meta', null, lain.auth);
  assert.equal(metaLain.json.exists, false);

  // Upload Lain tidak menimpa punya Kas.
  await call(env, 'POST', '/v1/settings/upload',
    { settings: { rahasia: 'punya-lain' } }, lain.auth);
  const downKas = await call(env, 'GET', '/v1/settings/download', null, kas.auth);
  assert.deepEqual(downKas.json.settings, { rahasia: 'punya-kas' });
});

test('validasi: bukan object, kunci berbahaya, terlalu besar ditolak tanpa menimpa', async () => {
  const { env } = makeEnv();
  const kas = await makeUser(env, 100000404, 'Kas');
  await call(env, 'POST', '/v1/settings/upload',
    { settings: { awal: true } }, kas.auth);

  for (const bad of [
    { settings: [1, 2] }, { settings: 'teks' }, { settings: 42 },
    { settings: null }, {}, { device_label: 'x' }
  ]) {
    const r = await call(env, 'POST', '/v1/settings/upload', bad, kas.auth);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.json.error, 'invalid_settings');
  }
  assert.equal((await call(env, 'POST', '/v1/settings/upload',
    [1, 2], kas.auth)).status, 400);
  assert.equal((await callRaw(env, 'POST', '/v1/settings/upload',
    '{bukan json', kas.auth)).status, 400);
  assert.equal((await call(env, 'POST', '/v1/settings/upload',
    { settings: { a: 1 }, device_label: 123 }, kas.auth)).status, 400);

  // Kunci berbahaya di level mana pun (raw JSON supaya __proto__
  // benar-benar kunci, bukan setter prototipe).
  for (const raw of [
    '{"settings":{"__proto__":{"polluted":1}}}',
    '{"settings":{"nested":{"constructor":{"x":1}}}}',
    '{"settings":{"list":[{"prototype":1}]}}'
  ]) {
    const r = await callRaw(env, 'POST', '/v1/settings/upload', raw, kas.auth);
    assert.equal(r.status, 400, raw);
  }
  assert.equal({}.polluted, undefined);

  // Terlalu besar (>64KB settings) -> 413; di bawah batas diterima.
  const besar = await call(env, 'POST', '/v1/settings/upload',
    { settings: { blob: 'x'.repeat(70 * 1024) } }, kas.auth);
  assert.equal(besar.status, 413);
  assert.equal(besar.json.error, 'payload_too_large');

  // Semua penolakan di atas tidak menimpa simpanan awal.
  const down = await call(env, 'GET', '/v1/settings/download', null, kas.auth);
  assert.deepEqual(down.json.settings, { awal: true });
  assert.equal(down.json.version, 1);

  const pas = { blob: 'y'.repeat(60 * 1024) };
  const upPas = await call(env, 'POST', '/v1/settings/upload',
    { settings: pas }, kas.auth);
  assert.equal(upPas.status, 200, JSON.stringify(upPas.json));
  assert.equal(upPas.json.version, 2);
  const downPas = await call(env, 'GET', '/v1/settings/download', null, kas.auth);
  assert.deepEqual(downPas.json.settings, pas);
});

test('migrasi UID ikut memindahkan account_settings; yatim uid baru dibuang', async () => {
  const { env, db } = makeEnv();
  const OLD = 100000405;
  const NEW = 12345679;
  const kas = await makeUser(env, OLD, 'Kas');
  const settings = { sensitivity: 77, hud: { opacity: 0.9 } };
  const up = await call(env, 'POST', '/v1/settings/upload',
    { settings, device_label: 'HP lama' }, kas.auth);
  assert.equal(up.json.version, 1);
  await call(env, 'POST', '/v1/settings/upload',
    { settings, device_label: 'HP lama' }, kas.auth);

  // Baris yatim menunjuk uid tujuan (profilnya belum ada) tidak boleh
  // diwarisi/dikonflikkan dengan settings hasil migrasi.
  db.prepare('INSERT INTO account_settings(uid, settings_json, version, '
    + 'updated_at, device_label) VALUES(?,?,?,?,?)')
    .run(NEW, JSON.stringify({ yatim: true }), 99, Date.now(), 'yatim');

  const authBaru = await authAs(env, kas, NEW);
  const down = await call(env, 'GET', '/v1/settings/download', null, authBaru);
  assert.equal(down.status, 200, JSON.stringify(down.json));
  assert.deepEqual(down.json.settings, settings);
  assert.equal(down.json.version, 2);
  assert.equal(down.json.device_label, 'HP lama');
  const rows = db.prepare('SELECT uid FROM account_settings').all();
  assert.deepEqual(rows.map((r) => Number(r.uid)), [NEW]);
});

test('rate limit upload settings per akun', async () => {
  const { env } = makeEnv();
  const kas = await makeUser(env, 100000406, 'Kas');
  let last = null;
  for (let i = 0; i < 31; i++) {
    last = await call(env, 'POST', '/v1/settings/upload',
      { settings: { i } }, kas.auth);
    if (i < 30) assert.equal(last.status, 200, 'upload ke-' + (i + 1));
  }
  assert.equal(last.status, 429);
  assert.equal(last.json.error, 'rate_limited');
});

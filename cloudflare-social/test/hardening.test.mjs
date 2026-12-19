// Tes hardening: anti-squat, event monoton+validasi aset, sync replay,
// logout, decline/remove/search. D1 palsu = SQLite Node, tanpa kredensial asli.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';

const SYNC_SECRET = 'test-only-sync-secret';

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
    FF22_SOCIAL_SYNC_SECRET: SYNC_SECRET,
    DB: {
      prepare: (sql) => wrap(sql),
      batch: async (stmts) => { for (const s of stmts) await s.run(); }
    }
  };
}

async function call(env, method, path, body, headers = {}) {
  const req = new Request('https://social.test' + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
}

async function keypair() {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  return { pair, publicKey: Buffer.from(spki).toString('base64') };
}

async function authUser(env, uid, nickname) {
  const profileId = crypto.randomUUID();
  const { pair, publicKey } = await keypair();
  const ch = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: profileId, uid, public_key: publicKey });
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  const sig = await crypto.subtle.sign('Ed25519', pair.privateKey,
    new TextEncoder().encode(ch.json.sign));
  const v = await call(env, 'POST', '/v1/auth/verify', {
    profile_id: profileId, uid, nonce: ch.json.nonce,
    signature: Buffer.from(sig).toString('base64')
  });
  assert.equal(v.status, 200, JSON.stringify(v.json));
  const auth = { authorization: 'Bearer ' + v.json.token };
  await call(env, 'POST', '/v1/profile', { uid, nickname, bio: 'bio ' + nickname }, auth);
  return { uid, profileId, auth, token: v.json.token };
}

async function syncHeaders(raw, nonceHex) {
  const ts = String(Date.now());
  const nonce = nonceHex || Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
  const bodyHash = Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))).toString('hex');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SYNC_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key,
    new TextEncoder().encode(`${ts}.${nonce}.${bodyHash}`));
  return { 'x-ff22-sync': `${ts}.${nonce}.${Buffer.from(mac).toString('hex')}` };
}

test('challenge tanpa bukti tanda tangan tidak mengikat uid (anti-squat)', async () => {
  const env = makeEnv();
  const uid = 100000010;
  const squatter = await keypair();
  const ch1 = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: crypto.randomUUID(), uid, public_key: squatter.publicKey });
  assert.equal(ch1.status, 200);
  // Pemilik sah dengan key berbeda masih bisa daftar uid yang sama.
  const legit = await authUser(env, uid, 'Legit');
  assert.equal(legit.uid, uid);
  // Sesudah terikat, key lain untuk profil yang sama ditolak.
  const other = await keypair();
  const mismatch = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: legit.profileId, uid, public_key: other.publicKey });
  assert.equal(mismatch.status, 403);
  // Public key bukan SPKI Ed25519 ditolak.
  const badKey = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: crypto.randomUUID(), uid: 100000011, public_key: 'AAAA' });
  assert.equal(badKey.status, 400);
});

test('event manifest: sync HMAC, versi monoton, validasi aset, replay ditolak', async () => {
  const env = makeEnv();
  const payload = { events: [{ id: 'ev1', title: 'Event', assets: [
    { name: 'a.bin', url: 'https://cdn.example/a.bin', sha256: 'a'.repeat(64), size: 10 }] }] };
  const raw = JSON.stringify({ version: 2, payload });
  const headers = await syncHeaders(raw);
  assert.equal((await call(env, 'POST', '/v1/events', raw, headers)).status, 200);
  // Replay header sync yang sama ditolak.
  assert.equal((await call(env, 'POST', '/v1/events', raw, headers)).status, 403);
  // Versi tidak lebih baru ditolak.
  const rawOld = JSON.stringify({ version: 2, payload });
  assert.equal((await call(env, 'POST', '/v1/events', rawOld,
    await syncHeaders(rawOld))).status, 409);
  // Aset http / sha256 invalid ditolak.
  const rawBad = JSON.stringify({ version: 3, payload: { events: [{ assets: [
    { url: 'http://cdn.example/a.bin', sha256: 'xyz', size: 1 }] }] } });
  assert.equal((await call(env, 'POST', '/v1/events', rawBad,
    await syncHeaders(rawBad))).status, 400);
  const got = await call(env, 'GET', '/v1/events');
  assert.equal(got.json.version, 2);
  assert.match(got.headers.get('cache-control') || '', /public/);
  const notModified = await call(env, 'GET', '/v1/events', null,
    { 'if-none-match': got.headers.get('etag') });
  assert.equal(notModified.status, 304);
});

test('logout mencabut sesi; decline/remove/search bekerja', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000020, 'Alpha');
  const b = await authUser(env, 100000021, 'Beta');
  const search = await call(env, 'GET', '/v1/users?search=Bet', null, a.auth);
  assert.deepEqual(search.json.users.map((u) => u.nickname), ['Beta']);

  await call(env, 'POST', '/v1/friends/request', { to_uid: b.uid }, a.auth);
  assert.equal((await call(env, 'POST', '/v1/friends/decline',
    { from_uid: a.uid }, b.auth)).status, 200);
  let list = await call(env, 'GET', '/v1/friends', null, b.auth);
  assert.equal(list.json.requests.length, 0);

  await call(env, 'POST', '/v1/friends/request', { to_uid: b.uid }, a.auth);
  await call(env, 'POST', '/v1/friends/confirm', { from_uid: a.uid }, b.auth);
  assert.equal((await call(env, 'POST', '/v1/friends/remove',
    { friend_uid: b.uid }, a.auth)).status, 200);
  list = await call(env, 'GET', '/v1/friends', null, a.auth);
  assert.equal(list.json.friends.length, 0);

  assert.equal((await call(env, 'POST', '/v1/auth/logout', {}, a.auth)).status, 200);
  assert.equal((await call(env, 'GET', '/v1/friends', null, a.auth)).status, 401);
});

test('sync points monoton dan wajib HMAC', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000030, 'Poin');
  const raw = JSON.stringify({ uid: a.uid, ranking_points: 5000 });
  assert.equal((await call(env, 'POST', '/v1/sync/points', raw)).status, 403);
  assert.equal((await call(env, 'POST', '/v1/sync/points', raw,
    await syncHeaders(raw))).status, 200);
  const rawLow = JSON.stringify({ uid: a.uid, ranking_points: 10 });
  await call(env, 'POST', '/v1/sync/points', rawLow, await syncHeaders(rawLow));
  const prof = await call(env, 'GET', '/v1/profile/' + a.uid, null, a.auth);
  assert.equal(prof.json.profile.ranking_points, 5000);
});

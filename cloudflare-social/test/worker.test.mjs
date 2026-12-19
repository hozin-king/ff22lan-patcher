// Tes lokal Worker+D1 palsu (SQLite Node), tanpa deploy/kredensial.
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
  return {
    FF22_SOCIAL_SYNC_SECRET: 'test-secret-local-only',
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
    body: body == null ? undefined : JSON.stringify(body)
  });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
}

async function makeUser(env, uid, nickname, points) {
  const profileId = crypto.randomUUID();
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  const publicKey = Buffer.from(spki).toString('base64');
  const ch = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: profileId, uid, public_key: publicKey });
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  const sig = await crypto.subtle.sign('Ed25519', pair.privateKey,
    new TextEncoder().encode(ch.json.sign));
  const verifyBody = { profile_id: profileId, uid, nonce: ch.json.nonce,
    signature: Buffer.from(sig).toString('base64') };
  const v = await call(env, 'POST', '/v1/auth/verify', verifyBody);
  assert.equal(v.status, 200, JSON.stringify(v.json));
  // Replay nonce yang sama harus ditolak.
  const replay = await call(env, 'POST', '/v1/auth/verify', verifyBody);
  assert.equal(replay.status, 403);
  const auth = { authorization: 'Bearer ' + v.json.token };
  const up = await call(env, 'POST', '/v1/profile',
    { uid, nickname, bio: 'halo dari ' + nickname, level: 47, ranking_points: points }, auth);
  assert.equal(up.status, 200);
  return { uid, profileId, auth, token: v.json.token };
}

test('social cloud: auth tanda tangan, teman, chat, leaderboard, event', async () => {
  const env = makeEnv();
  const kas = await makeUser(env, 100000001, 'Kas', 2900);
  const kawan = await makeUser(env, 100000002, 'Kawan', 3500);
  const asing = await makeUser(env, 100000003, 'Asing', 9999);

  // Spoof uid lain ditolak.
  const spoof = await call(env, 'POST', '/v1/profile',
    { uid: kawan.uid, nickname: 'Palsu' }, kas.auth);
  assert.equal(spoof.status, 403);
  // Tanpa sesi ditolak.
  assert.equal((await call(env, 'GET', '/v1/friends')).status, 401);

  assert.equal((await call(env, 'POST', '/v1/friends/request',
    { to_uid: kawan.uid }, kas.auth)).status, 200);
  let list = await call(env, 'GET', '/v1/friends', null, kawan.auth);
  assert.equal(list.json.requests.length, 1);
  assert.equal((await call(env, 'POST', '/v1/friends/confirm',
    { from_uid: kas.uid }, kawan.auth)).status, 200);
  list = await call(env, 'GET', '/v1/friends', null, kas.auth);
  assert.deepEqual(list.json.friends.map((f) => f.nickname), ['Kawan']);
  assert.equal(list.json.friends[0].bio, 'halo dari Kawan');

  const prof = await call(env, 'GET', '/v1/profile/' + kawan.uid, null, kas.auth);
  assert.equal(prof.json.profile.nickname, 'Kawan');

  await call(env, 'POST', '/v1/chat/global', { content: 'halo semua' }, kas.auth);
  const global = await call(env, 'GET', '/v1/chat/global', null, kawan.auth);
  assert.equal(global.json.messages[0].content, 'halo semua');
  await call(env, 'POST', '/v1/chat/dm', { to_uid: kawan.uid, content: 'dm kawan' }, kas.auth);
  const dm = await call(env, 'GET', '/v1/chat/dm?peer=' + kas.uid, null, kawan.auth);
  assert.equal(dm.json.messages[0].content, 'dm kawan');
  const dmAsing = await call(env, 'GET', '/v1/chat/dm?peer=' + kas.uid, null, asing.auth);
  assert.equal(dmAsing.json.messages.length, 0);

  const board = await call(env, 'GET', '/v1/leaderboard/friends', null, kas.auth);
  assert.deepEqual(board.json.leaderboard.map((r) => r.nickname), ['Kawan', 'Kas']);

  // Event: tulis tanpa sync auth ditolak, baca publik + ETag.
  assert.equal((await call(env, 'POST', '/v1/events',
    { version: 1, payload: { title: 'Event' } })).status, 403);
  const ev = await call(env, 'GET', '/v1/events');
  assert.equal(ev.json.version, 0);
});

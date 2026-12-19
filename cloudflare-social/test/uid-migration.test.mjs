// Tes UID 8 digit + migrasi UID aman: profil lama (profile_id +
// public_key sama) auth dengan uid baru yang belum dipakai, sesudah
// tanda tangan Ed25519 terbukti semua referensi uid lama pindah ke
// uid baru. D1 palsu SQLite, semua migrasi (pola worker.test.mjs).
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
    FF22_SOCIAL_SYNC_SECRET: 'test-secret-local-only',
    DB: {
      prepare: (sql) => wrap(sql),
      batch: async (stmts) => { for (const s of stmts) await s.run(); }
    }
  };
  return { env, db };
}

async function call(env, method, path, body, headers = {}) {
  const req = new Request('https://social.test' + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body == null ? undefined : JSON.stringify(body)
  });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

// Challenge + verify untuk identitas yang sudah ada (profil lama
// maupun baru). signWith memungkinkan tanda tangan kunci yang salah.
async function authAs(env, identity, uid, signWith = null) {
  const ch = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: identity.profileId, uid, public_key: identity.publicKey });
  if (ch.status !== 200) return { ch, v: null };
  const sig = await crypto.subtle.sign('Ed25519',
    signWith || identity.pair.privateKey,
    new TextEncoder().encode(ch.json.sign));
  const v = await call(env, 'POST', '/v1/auth/verify',
    { profile_id: identity.profileId, uid, nonce: ch.json.nonce,
      signature: Buffer.from(sig).toString('base64') });
  return { ch, v };
}

async function makeUser(env, uid, nickname) {
  const profileId = crypto.randomUUID();
  const pair = await crypto.subtle.generateKey(
    { name: 'Ed25519' }, true, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  const identity = { profileId, pair,
    publicKey: Buffer.from(spki).toString('base64') };
  const { ch, v } = await authAs(env, identity, uid);
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  assert.equal(v.status, 200, JSON.stringify(v.json));
  const auth = { authorization: 'Bearer ' + v.json.token };
  const up = await call(env, 'POST', '/v1/profile',
    { uid, nickname, bio: 'halo dari ' + nickname, level: 47,
      ranking_points: 2900 }, auth);
  assert.equal(up.status, 200, JSON.stringify(up.json));
  return { uid, nickname, auth, token: v.json.token, ...identity };
}

async function befriend(env, a, b) {
  assert.equal((await call(env, 'POST', '/v1/friends/request',
    { to_uid: b.uid }, a.auth)).status, 200);
  assert.equal((await call(env, 'POST', '/v1/friends/confirm',
    { from_uid: a.uid }, b.auth)).status, 200);
}

const OLD = 100000001;
const NEW = 12345678;

test('uid 8 digit diterima (12345678, batas bawah), di luar rentang ditolak', async () => {
  const { env } = makeEnv();
  const kas = await makeUser(env, NEW, 'Kas');
  const prof = await call(env, 'GET', '/v1/profile/' + NEW, null, kas.auth);
  assert.equal(prof.status, 200);
  assert.equal(prof.json.profile.uid, NEW);
  assert.equal(prof.json.profile.nickname, 'Kas');

  await makeUser(env, 10000000, 'BatasBawah');
  await makeUser(env, 999999999, 'BatasAtas');

  for (const bad of [9999999, 1234567, 1000000000, 0, -12345678]) {
    const ch = await call(env, 'POST', '/v1/auth/challenge',
      { profile_id: crypto.randomUUID(), uid: bad,
        public_key: kas.publicKey });
    assert.equal(ch.status, 400, 'uid ' + bad + ' harus ditolak');
    assert.equal(ch.json.error, 'invalid');
  }
});

test('migrasi uid: teman/chat/lobby/sesi ikut pindah ke 12345678', async () => {
  const { env, db } = makeEnv();
  const kas = await makeUser(env, OLD, 'Kas');
  const kawan = await makeUser(env, 100000002, 'Kawan');
  const asing = await makeUser(env, 100000003, 'Asing');
  await befriend(env, kas, kawan);
  // Permintaan teman pending dari Asing ke Kas (belum dikonfirmasi).
  assert.equal((await call(env, 'POST', '/v1/friends/request',
    { to_uid: OLD }, asing.auth)).status, 200);

  await call(env, 'POST', '/v1/chat/dm',
    { to_uid: kawan.uid, content: 'dm sebelum migrasi' }, kas.auth);
  await call(env, 'POST', '/v1/chat/dm',
    { to_uid: OLD, content: 'balasan sebelum migrasi' }, kawan.auth);
  await call(env, 'POST', '/v1/chat/global',
    { content: 'global sebelum migrasi' }, kas.auth);

  const created = await call(env, 'POST', '/v1/lobby/create',
    { game_mode: 1, match_mode: 2, group_mode: 'duo', map_ids: [11] },
    kas.auth);
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const lobbyId = created.json.lobby.id;
  assert.equal((await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: lobbyId, to_uid: kawan.uid }, kas.auth)).status, 200);
  // Lobby lain milik Asing yang mengundang Kas.
  const asingLobbyId = crypto.randomUUID();
  const t = Date.now();
  db.prepare('INSERT INTO lobbies(id, host_uid, created_at, updated_at) '
    + 'VALUES(?,?,?,?)').run(asingLobbyId, asing.uid, t, t);
  db.prepare('INSERT INTO lobby_members(lobby_id, uid, ready, joined_at) '
    + 'VALUES(?,?,1,?)').run(asingLobbyId, asing.uid, t);
  db.prepare('INSERT INTO lobby_members(lobby_id, uid, ready, joined_at) '
    + 'VALUES(?,?,0,?)').run(lobbyId, asing.uid, t);
  db.prepare('INSERT INTO lobby_invites(lobby_id, from_uid, to_uid, status, '
    + 'created_at, expires_at) VALUES(?,?,?,\'pending\',?,?)')
    .run(asingLobbyId, asing.uid, OLD, t, t + 120000);

  // Tabel moderasi/lainnya yang tidak mudah dibuat lewat API.
  db.prepare('INSERT INTO chat_reports(reporter_uid, target_uid, reason, '
    + 'created_at) VALUES(?,?,?,?)').run(OLD, kawan.uid, 'spam', t);
  db.prepare('INSERT INTO chat_reports(reporter_uid, target_uid, reason, '
    + 'created_at) VALUES(?,?,?,?)').run(kawan.uid, OLD, 'other', t);
  db.prepare('INSERT INTO user_blocks(blocker_uid, blocked_uid, created_at) '
    + 'VALUES(?,?,?)').run(OLD, asing.uid, t);
  db.prepare('INSERT INTO user_blocks(blocker_uid, blocked_uid, created_at) '
    + 'VALUES(?,?,?)').run(asing.uid, OLD, t);
  db.prepare('INSERT INTO personal_mutes(muter_uid, muted_uid, created_at) '
    + 'VALUES(?,?,?)').run(OLD, asing.uid, t);
  db.prepare('INSERT INTO personal_mutes(muter_uid, muted_uid, created_at) '
    + 'VALUES(?,?,?)').run(asing.uid, OLD, t);
  // Sanksi Kas sendiri sudah kedaluwarsa; barisnya tetap harus pindah.
  db.prepare('INSERT INTO user_sanctions(uid, muted_until, created_at, '
    + 'updated_at) VALUES(?,?,?,?)').run(OLD, 1, t, t);
  db.prepare('INSERT INTO moderation_log(actor_uid, target_uid, action, '
    + 'created_at) VALUES(?,?,?,?)').run(OLD, kawan.uid, 'censored', t);
  db.prepare('INSERT INTO moderation_log(actor_uid, target_uid, action, '
    + 'created_at) VALUES(?,?,?,?)').run(kawan.uid, OLD, 'censored', t);
  const seededNonce = 'a'.repeat(64);
  db.prepare('INSERT INTO auth_challenges(nonce, profile_id, uid, '
    + 'public_key, expires_at) VALUES(?,?,?,?,?)')
    .run(seededNonce, kas.profileId, OLD, kas.publicKey, t + 300000);
  // Baris yatim untuk uid baru (profilnya belum ada): ban aktif,
  // presence, dan pertemanan titipan tidak boleh diwarisi Kas dan
  // tidak boleh menggagalkan migrasi karena konflik PK.
  db.prepare('INSERT INTO user_sanctions(uid, muted_until, banned_until, '
    + 'created_at, updated_at) VALUES(?,?,?,?,?)')
    .run(NEW, t + 3600000, t + 3600000, t, t);
  db.prepare('INSERT INTO presence(uid, state, updated_at) VALUES(?,?,?)')
    .run(NEW, 'idle', t);
  db.prepare('INSERT INTO friendships(uid, friend_uid, created_at) '
    + 'VALUES(?,?,?)').run(NEW, asing.uid, t);
  db.prepare('INSERT INTO friendships(uid, friend_uid, created_at) '
    + 'VALUES(?,?,?)').run(asing.uid, NEW, t);

  // Migrasi: profil + kunci yang sama, uid baru.
  const { ch, v } = await authAs(env, kas, NEW);
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  assert.equal(v.status, 200, JSON.stringify(v.json));
  const newAuth = { authorization: 'Bearer ' + v.json.token };

  // Tidak ada lagi referensi uid lama di tabel mana pun.
  const refs = [
    ['profiles', 'uid'], ['sessions', 'uid'],
    ['friend_requests', 'from_uid'], ['friend_requests', 'to_uid'],
    ['friendships', 'uid'], ['friendships', 'friend_uid'],
    ['chat_messages', 'from_uid'], ['chat_messages', 'to_uid'],
    ['chat_reports', 'reporter_uid'], ['chat_reports', 'target_uid'],
    ['user_blocks', 'blocker_uid'], ['user_blocks', 'blocked_uid'],
    ['personal_mutes', 'muter_uid'], ['personal_mutes', 'muted_uid'],
    ['user_sanctions', 'uid'],
    ['moderation_log', 'actor_uid'], ['moderation_log', 'target_uid'],
    ['presence', 'uid'], ['lobbies', 'host_uid'],
    ['lobby_members', 'uid'],
    ['lobby_invites', 'from_uid'], ['lobby_invites', 'to_uid'],
    ['auth_challenges', 'uid']
  ];
  for (const [table, col] of refs) {
    const row = db.prepare(
      `SELECT COUNT(*) AS c FROM ${table} WHERE ${col} = ?`).get(OLD);
    assert.equal(Number(row.c), 0, `${table}.${col} masih menunjuk uid lama`);
  }

  // Baris yang pindah utuh, bukan sekadar hilang.
  const profile = db.prepare('SELECT * FROM profiles WHERE uid = ?').get(NEW);
  assert.equal(profile.nickname, 'Kas');
  assert.equal(profile.profile_id, kas.profileId);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM friendships '
    + 'WHERE (uid = ? AND friend_uid = ?) OR (uid = ? AND friend_uid = ?)')
    .get(NEW, kawan.uid, kawan.uid, NEW).c, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM friend_requests '
    + 'WHERE from_uid = ? AND to_uid = ?').get(asing.uid, NEW).c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM chat_messages '
    + 'WHERE (from_uid = ? AND to_uid = ?) OR (from_uid = ? AND to_uid = ?) '
    + 'OR (from_uid = ? AND kind = \'global\')')
    .get(NEW, kawan.uid, kawan.uid, NEW, NEW).c, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM chat_reports '
    + 'WHERE reporter_uid = ? OR target_uid = ?').get(NEW, NEW).c, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM user_blocks '
    + 'WHERE blocker_uid = ? OR blocked_uid = ?').get(NEW, NEW).c, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM personal_mutes '
    + 'WHERE muter_uid = ? OR muted_uid = ?').get(NEW, NEW).c, 2);
  const sanction = db.prepare(
    'SELECT * FROM user_sanctions WHERE uid = ?').get(NEW);
  assert.equal(Number(sanction.muted_until), 1,
    'sanksi Kas sendiri yang pindah, bukan ban yatim uid baru');
  assert.equal(Number(sanction.banned_until), 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM moderation_log '
    + 'WHERE actor_uid = ? OR target_uid = ?').get(NEW, NEW).c, 2);
  const presence = db.prepare('SELECT * FROM presence WHERE uid = ?').get(NEW);
  assert.equal(presence.state, 'lobby');
  assert.equal(presence.lobby_id, lobbyId);
  assert.equal(db.prepare('SELECT host_uid FROM lobbies WHERE id = ?')
    .get(lobbyId).host_uid, NEW);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM lobby_members '
    + 'WHERE lobby_id = ? AND uid = ?').get(lobbyId, NEW).c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM lobby_invites '
    + 'WHERE (from_uid = ? AND to_uid = ?) OR (from_uid = ? AND to_uid = ?)')
    .get(NEW, kawan.uid, asing.uid, NEW).c, 2);
  assert.equal(db.prepare('SELECT uid FROM auth_challenges WHERE nonce = ?')
    .get(seededNonce).uid, NEW);
  assert.ok(db.prepare('SELECT COUNT(*) AS c FROM sessions '
    + 'WHERE uid = ? AND profile_id = ?').get(NEW, kas.profileId).c >= 2);

  // Lewat API: teman melihat uid baru, riwayat DM tetap terbaca.
  const kawanFriends = await call(env, 'GET', '/v1/friends', null, kawan.auth);
  assert.deepEqual(kawanFriends.json.friends.map((f) => f.uid), [NEW]);
  assert.equal(kawanFriends.json.friends[0].nickname, 'Kas');
  const dm = await call(env, 'GET', '/v1/chat/dm?peer=' + NEW, null, kawan.auth);
  assert.deepEqual(dm.json.messages.map((m) => m.content),
    ['dm sebelum migrasi', 'balasan sebelum migrasi']);

  // Sesi lama ikut pindah: token lama kini beraksi sebagai uid baru.
  const kasFriends = await call(env, 'GET', '/v1/friends', null, kas.auth);
  assert.deepEqual(kasFriends.json.friends.map((f) => f.uid), [kawan.uid]);
  assert.deepEqual(kasFriends.json.requests.map((r) => r.uid), [asing.uid]);
  const renamed = await call(env, 'POST', '/v1/profile',
    { uid: NEW, nickname: 'KasBaru', bio: '', level: 47,
      ranking_points: 2900 }, kas.auth);
  assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
  assert.equal((await call(env, 'GET', '/v1/profile/' + OLD, null,
    kawan.auth)).status, 404);
  const newProf = await call(env, 'GET', '/v1/profile/' + NEW, null, newAuth);
  assert.equal(newProf.json.profile.nickname, 'KasBaru');

  // Auth ulang dengan uid baru berjalan seperti biasa.
  const again = await authAs(env, kas, NEW);
  assert.equal(again.v.status, 200, JSON.stringify(again.v.json));
});

test('migrasi ke uid yang sudah dipakai profil lain ditolak (uid_taken)', async () => {
  const { env, db } = makeEnv();
  const kas = await makeUser(env, OLD, 'Kas');
  await makeUser(env, NEW, 'PemilikBaru');

  const { ch, v } = await authAs(env, kas, NEW);
  assert.equal(ch.status, 403);
  assert.equal(ch.json.error, 'uid_taken');
  assert.equal(v, null);
  assert.equal(db.prepare('SELECT uid FROM profiles WHERE profile_id = ?')
    .get(kas.profileId).uid, OLD);
});

test('uid diambil profil lain sesudah challenge: verify menolak uid_taken', async () => {
  const { env, db } = makeEnv();
  const kas = await makeUser(env, OLD, 'Kas');
  const kawan = await makeUser(env, 100000002, 'Kawan');
  await befriend(env, kas, kawan);

  const ch = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: kas.profileId, uid: NEW, public_key: kas.publicKey });
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  // Profil lain mendaftar uid itu sebelum Kas verify.
  const lain = await makeUser(env, NEW, 'Lain');
  const sig = await crypto.subtle.sign('Ed25519', kas.pair.privateKey,
    new TextEncoder().encode(ch.json.sign));
  const v = await call(env, 'POST', '/v1/auth/verify',
    { profile_id: kas.profileId, uid: NEW, nonce: ch.json.nonce,
      signature: Buffer.from(sig).toString('base64') });
  assert.equal(v.status, 403);
  assert.equal(v.json.error, 'uid_taken');
  // Tidak ada yang berpindah / tertimpa.
  assert.equal(db.prepare('SELECT uid FROM profiles WHERE profile_id = ?')
    .get(kas.profileId).uid, OLD);
  assert.equal(db.prepare('SELECT profile_id FROM profiles WHERE uid = ?')
    .get(NEW).profile_id, lain.profileId);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM friendships '
    + 'WHERE uid = ? AND friend_uid = ?').get(OLD, kawan.uid).c, 1);
});

test('kunci salah ditolak: public key beda dan tanda tangan beda', async () => {
  const { env, db } = makeEnv();
  const kas = await makeUser(env, OLD, 'Kas');
  const kawan = await makeUser(env, 100000002, 'Kawan');
  await befriend(env, kas, kawan);
  const penyerang = await makeUser(env, 100000009, 'Penyerang');

  // Public key beda untuk profile_id Kas: challenge ditolak.
  const chBeda = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: kas.profileId, uid: NEW,
      public_key: penyerang.publicKey });
  assert.equal(chBeda.status, 403);
  assert.equal(chBeda.json.error, 'profile_key_mismatch');

  // Public key benar (memang publik) tetapi tanda tangan kunci lain.
  const { ch, v } = await authAs(env, kas, NEW, penyerang.pair.privateKey);
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  assert.equal(v.status, 403);
  assert.equal(v.json.error, 'signature_invalid');

  // Tidak ada migrasi setengah jalan.
  assert.equal(db.prepare('SELECT uid FROM profiles WHERE profile_id = ?')
    .get(kas.profileId).uid, OLD);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM profiles WHERE uid = ?')
    .get(NEW).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM friendships '
    + 'WHERE uid = ? AND friend_uid = ?').get(OLD, kawan.uid).c, 1);
});

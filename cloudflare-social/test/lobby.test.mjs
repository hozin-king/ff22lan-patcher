// Tes lobby jarak jauh + presence v2.48: D1 palsu SQLite, semua
// migrasi, auth tanda tangan Ed25519 asli (pola worker.test.mjs).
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

async function makeUser(env, uid, nickname) {
  const profileId = crypto.randomUUID();
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  const ch = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: profileId, uid, public_key: Buffer.from(spki).toString('base64') });
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  const sig = await crypto.subtle.sign('Ed25519', pair.privateKey,
    new TextEncoder().encode(ch.json.sign));
  const v = await call(env, 'POST', '/v1/auth/verify',
    { profile_id: profileId, uid, nonce: ch.json.nonce,
      signature: Buffer.from(sig).toString('base64') });
  assert.equal(v.status, 200, JSON.stringify(v.json));
  const auth = { authorization: 'Bearer ' + v.json.token };
  const up = await call(env, 'POST', '/v1/profile',
    { uid, nickname, bio: '', level: 30, ranking_points: 100,
      head_pic: 7, banner_id: 9 }, auth);
  assert.equal(up.status, 200, JSON.stringify(up.json));
  return { uid, nickname, auth };
}

async function befriend(env, a, b) {
  assert.equal((await call(env, 'POST', '/v1/friends/request',
    { to_uid: b.uid }, a.auth)).status, 200);
  assert.equal((await call(env, 'POST', '/v1/friends/confirm',
    { from_uid: a.uid }, b.auth)).status, 200);
}

const CREATE = { game_mode: 1, match_mode: 2, group_mode: 'duo', map_ids: [11, 22] };

test('presence online di friends + create/invite/accept/ready/start', async () => {
  const { env, db } = makeEnv();
  const host = await makeUser(env, 100000001, 'Host');
  const kawan = await makeUser(env, 100000002, 'Kawan');
  const asing = await makeUser(env, 100000003, 'Asing');
  await befriend(env, host, kawan);

  const health = await call(env, 'GET', '/v1/health');
  assert.equal(health.json.version, '2.49.2');

  // Belum heartbeat: presence null. Sesudah heartbeat: online.
  let friends = await call(env, 'GET', '/v1/friends', null, host.auth);
  assert.equal(friends.json.friends[0].presence, null);
  assert.equal((await call(env, 'POST', '/v1/presence',
    { state: 'idle' }, kawan.auth)).status, 200);
  friends = await call(env, 'GET', '/v1/friends', null, host.auth);
  assert.equal(friends.json.friends[0].presence.online, true);
  assert.equal(friends.json.friends[0].presence.state, 'idle');
  assert.equal(friends.json.friends[0].presence.lobby_id, null);
  assert.ok(friends.json.friends[0].presence.last_seen_at > 0);
  // Heartbeat lama >60 detik: offline. State ngawur ditolak.
  db.prepare('UPDATE presence SET updated_at = ? WHERE uid = ?')
    .run(Date.now() - 61000, kawan.uid);
  friends = await call(env, 'GET', '/v1/friends', null, host.auth);
  assert.equal(friends.json.friends[0].presence.online, false);
  assert.equal((await call(env, 'POST', '/v1/presence',
    { state: 'tidur' }, kawan.auth)).status, 400);
  assert.equal((await call(env, 'POST', '/v1/presence', { state: 'idle' })).status, 401);

  // Create: host member ready, mode/map_ids apa adanya, presence host
  // menunjuk lobby (terlihat teman di friends).
  const created = await call(env, 'POST', '/v1/lobby/create', CREATE, host.auth);
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const lobby = created.json.lobby;
  assert.equal(lobby.state, 'open');
  assert.equal(lobby.host_uid, host.uid);
  assert.equal(lobby.game_mode, 1);
  assert.equal(lobby.group_mode, 'duo');
  assert.deepEqual(lobby.map_ids, [11, 22]);
  assert.equal(lobby.started_at, null);
  assert.equal(lobby.members.length, 1);
  assert.equal(lobby.members[0].uid, host.uid);
  assert.equal(lobby.members[0].ready, true);
  assert.equal(lobby.members[0].online, true);
  assert.equal(lobby.members[0].head_pic, 7);
  friends = await call(env, 'GET', '/v1/friends', null, kawan.auth);
  assert.equal(friends.json.friends[0].presence.state, 'lobby');
  assert.equal(friends.json.friends[0].presence.lobby_id, lobby.id);
  assert.equal(friends.json.friends[0].presence.online, true);

  // Orang asing tidak bisa lihat state / join langsung.
  assert.equal((await call(env, 'GET',
    '/v1/lobby/state?lobby_id=' + lobby.id, null, asing.auth)).status, 404);
  assert.equal((await call(env, 'POST', '/v1/lobby/join',
    { lobby_id: lobby.id }, asing.auth)).status, 403);

  // Invite: idempoten, muncul di daftar invitee dengan rincian lobby.
  const inv = await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: lobby.id, to_uid: kawan.uid }, host.auth);
  assert.equal(inv.status, 200, JSON.stringify(inv.json));
  assert.ok(inv.json.expires_at > Date.now());
  assert.ok(inv.json.expires_at <= Date.now() + 120000);
  const inv2 = await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: lobby.id, to_uid: kawan.uid }, host.auth);
  assert.equal(inv2.json.invite_id, inv.json.invite_id);
  const invites = await call(env, 'GET', '/v1/lobby/invites', null, kawan.auth);
  assert.equal(invites.json.invites.length, 1);
  assert.equal(invites.json.invites[0].id, inv.json.invite_id);
  assert.equal(invites.json.invites[0].from_nickname, 'Host');
  assert.deepEqual(invites.json.invites[0].map_ids, [11, 22]);
  // Invitee pending boleh baca state sebelum accept.
  assert.equal((await call(env, 'GET',
    '/v1/lobby/state?lobby_id=' + lobby.id, null, kawan.auth)).status, 200);
  // Bukan member tidak bisa mengundang; undang diri sendiri ditolak.
  assert.equal((await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: lobby.id, to_uid: kawan.uid }, asing.auth)).status, 403);
  assert.equal((await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: lobby.id, to_uid: host.uid }, host.auth)).status, 400);

  // Accept: roster 2 member urut joined_at, invite habis, presence ikut.
  const accepted = await call(env, 'POST', '/v1/lobby/accept',
    { invite_id: inv.json.invite_id }, kawan.auth);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  assert.deepEqual(accepted.json.lobby.members.map((m) => m.nickname),
    ['Host', 'Kawan']);
  assert.equal(accepted.json.lobby.members[1].ready, false);
  assert.equal((await call(env, 'GET', '/v1/lobby/invites', null, kawan.auth))
    .json.invites.length, 0);
  friends = await call(env, 'GET', '/v1/friends', null, host.auth);
  assert.equal(friends.json.friends[0].presence.lobby_id, lobby.id);
  assert.equal(friends.json.friends[0].presence.online, true);

  // Ready member; bukan member ditolak.
  const ready = await call(env, 'POST', '/v1/lobby/ready',
    { lobby_id: lobby.id, ready: true }, kawan.auth);
  assert.equal(ready.json.lobby.members[1].ready, true);
  assert.equal((await call(env, 'POST', '/v1/lobby/ready',
    { lobby_id: lobby.id, ready: true }, asing.auth)).status, 403);

  // Duo penuh: invite orang ketiga lalu accept -> 409 lobby_full.
  const invAsing = await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: lobby.id, to_uid: asing.uid }, host.auth);
  assert.equal(invAsing.status, 200);
  const full = await call(env, 'POST', '/v1/lobby/accept',
    { invite_id: invAsing.json.invite_id }, asing.auth);
  assert.equal(full.status, 409);
  assert.equal(full.json.error, 'lobby_full');

  // Start hanya host; sesudah start invite pending batal + join ditolak.
  assert.equal((await call(env, 'POST', '/v1/lobby/start',
    { lobby_id: lobby.id }, kawan.auth)).status, 403);
  const started = await call(env, 'POST', '/v1/lobby/start',
    { lobby_id: lobby.id }, host.auth);
  assert.equal(started.status, 200, JSON.stringify(started.json));
  assert.equal(started.json.lobby.state, 'started');
  assert.ok(started.json.lobby.started_at > 0);
  assert.equal((await call(env, 'GET', '/v1/lobby/invites', null, asing.auth))
    .json.invites.length, 0);
  const joinLate = await call(env, 'POST', '/v1/lobby/join',
    { lobby_id: lobby.id }, asing.auth);
  assert.equal(joinLate.status, 403); // bukan teman host, tanpa invite
  friends = await call(env, 'GET', '/v1/friends', null, host.auth);
  assert.equal(friends.json.friends[0].presence.state, 'match');
});

test('join langsung teman, decline, leave host menutup, create menutup lama', async () => {
  const { env } = makeEnv();
  const host = await makeUser(env, 100000011, 'Host');
  const kawan = await makeUser(env, 100000012, 'Kawan');
  const ketiga = await makeUser(env, 100000013, 'Ketiga');
  await befriend(env, host, kawan);
  await befriend(env, host, ketiga);

  const created = await call(env, 'POST', '/v1/lobby/create',
    { game_mode: 'br', match_mode: 'ranked', group_mode: 'quad', map_ids: [] },
    host.auth);
  const lobby = created.json.lobby;
  assert.equal(lobby.game_mode, 'br');

  // Teman host join langsung tanpa invite; join ulang idempoten.
  const joined = await call(env, 'POST', '/v1/lobby/join',
    { lobby_id: lobby.id }, kawan.auth);
  assert.equal(joined.status, 200, JSON.stringify(joined.json));
  assert.equal(joined.json.lobby.members.length, 2);
  const rejoined = await call(env, 'POST', '/v1/lobby/join',
    { lobby_id: lobby.id }, kawan.auth);
  assert.equal(rejoined.json.lobby.members.length, 2);

  // Decline: invite hilang, accept sesudahnya ditolak.
  const inv = await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: lobby.id, to_uid: ketiga.uid }, host.auth);
  assert.equal((await call(env, 'POST', '/v1/lobby/decline',
    { invite_id: inv.json.invite_id }, ketiga.auth)).status, 200);
  assert.equal((await call(env, 'GET', '/v1/lobby/invites', null, ketiga.auth))
    .json.invites.length, 0);
  assert.equal((await call(env, 'POST', '/v1/lobby/accept',
    { invite_id: inv.json.invite_id }, ketiga.auth)).status, 409);
  // Invite orang lain tidak bisa di-accept/didecline (404 tanpa bocor).
  const inv2 = await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: lobby.id, to_uid: ketiga.uid }, host.auth);
  assert.equal((await call(env, 'POST', '/v1/lobby/accept',
    { invite_id: inv2.json.invite_id }, kawan.auth)).status, 404);

  // Member non-host leave: lobby tetap open.
  const left = await call(env, 'POST', '/v1/lobby/leave',
    { lobby_id: lobby.id }, kawan.auth);
  assert.deepEqual(left.json, { ok: true, closed: false });
  let state = await call(env, 'GET', '/v1/lobby/state?lobby_id=' + lobby.id,
    null, host.auth);
  assert.equal(state.json.lobby.state, 'open');
  assert.equal(state.json.lobby.members.length, 1);

  // Host leave: lobby closed, invite pending batal, presence bersih.
  const hostLeft = await call(env, 'POST', '/v1/lobby/leave',
    { lobby_id: lobby.id }, host.auth);
  assert.deepEqual(hostLeft.json, { ok: true, closed: true });
  assert.equal((await call(env, 'GET', '/v1/lobby/invites', null, ketiga.auth))
    .json.invites.length, 0);
  const joinClosed = await call(env, 'POST', '/v1/lobby/join',
    { lobby_id: lobby.id }, kawan.auth);
  assert.equal(joinClosed.status, 409);
  assert.equal(joinClosed.json.error, 'lobby_closed');
  const friends = await call(env, 'GET', '/v1/friends', null, kawan.auth);
  const hostFriend = friends.json.friends.find((f) => f.uid === host.uid);
  assert.equal(hostFriend.presence.lobby_id, null);
  assert.equal(hostFriend.presence.state, 'idle');

  // Create baru menutup lobby open lama milik host.
  const first = (await call(env, 'POST', '/v1/lobby/create', CREATE, host.auth))
    .json.lobby;
  const second = (await call(env, 'POST', '/v1/lobby/create', CREATE, host.auth))
    .json.lobby;
  assert.notEqual(first.id, second.id);
  state = await call(env, 'GET', '/v1/lobby/state?lobby_id=' + first.id,
    null, host.auth);
  assert.equal(state.json.lobby.state, 'closed');
  state = await call(env, 'GET', '/v1/lobby/state?lobby_id=' + second.id,
    null, host.auth);
  assert.equal(state.json.lobby.state, 'open');
});

test('invite kedaluwarsa, solo penuh, validasi, banned, lobby basi, blokir', async () => {
  const { env, db } = makeEnv();
  const host = await makeUser(env, 100000021, 'Host');
  const kawan = await makeUser(env, 100000022, 'Kawan');
  const ketiga = await makeUser(env, 100000023, 'Ketiga');
  await befriend(env, host, kawan);

  // Validasi create: map_ids maks 8 int, mode harus angka/nama pendek.
  assert.equal((await call(env, 'POST', '/v1/lobby/create',
    { ...CREATE, map_ids: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, host.auth)).status, 400);
  assert.equal((await call(env, 'POST', '/v1/lobby/create',
    { ...CREATE, map_ids: ['x'] }, host.auth)).status, 400);
  assert.equal((await call(env, 'POST', '/v1/lobby/create',
    { ...CREATE, game_mode: { x: 1 } }, host.auth)).status, 400);
  assert.equal((await call(env, 'POST', '/v1/lobby/create', CREATE)).status, 401);

  // Solo: kapasitas 1, accept invite langsung penuh.
  const solo = (await call(env, 'POST', '/v1/lobby/create',
    { game_mode: 1, match_mode: 1, group_mode: 'solo', map_ids: [5] },
    host.auth)).json.lobby;
  const invSolo = await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: solo.id, to_uid: kawan.uid }, host.auth);
  const full = await call(env, 'POST', '/v1/lobby/accept',
    { invite_id: invSolo.json.invite_id }, kawan.auth);
  assert.equal(full.status, 409);
  assert.equal(full.json.error, 'lobby_full');

  // Invite kedaluwarsa: daftar kosong, accept 410 invite_expired,
  // invite ulang sesudahnya membuat invite baru.
  const quad = (await call(env, 'POST', '/v1/lobby/create',
    { game_mode: 1, match_mode: 1, group_mode: 3, map_ids: [] }, host.auth))
    .json.lobby;
  assert.equal(quad.group_mode, 3);
  const inv = await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: quad.id, to_uid: kawan.uid }, host.auth);
  db.prepare('UPDATE lobby_invites SET expires_at = ? WHERE id = ?')
    .run(Date.now() - 1000, inv.json.invite_id);
  assert.equal((await call(env, 'GET', '/v1/lobby/invites', null, kawan.auth))
    .json.invites.length, 0);
  const expired = await call(env, 'POST', '/v1/lobby/accept',
    { invite_id: inv.json.invite_id }, kawan.auth);
  assert.equal(expired.status, 410);
  assert.equal(expired.json.error, 'invite_expired');
  const invAgain = await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: quad.id, to_uid: kawan.uid }, host.auth);
  assert.equal(invAgain.status, 200);
  assert.notEqual(invAgain.json.invite_id, inv.json.invite_id);

  // Target tidak ada 404; relasi blokir ditolak tanpa bocor siapa.
  assert.equal((await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: quad.id, to_uid: 100000099 }, host.auth)).status, 404);
  assert.equal((await call(env, 'POST', '/v1/chat/block',
    { target_uid: host.uid }, ketiga.auth)).status, 200);
  assert.equal((await call(env, 'POST', '/v1/lobby/invite',
    { lobby_id: quad.id, to_uid: ketiga.uid }, host.auth)).status, 403);

  // Lobby open diam >30 menit dianggap closed saat dibaca/dipakai.
  db.prepare('UPDATE lobbies SET updated_at = ? WHERE id = ?')
    .run(Date.now() - 31 * 60 * 1000, quad.id);
  const state = await call(env, 'GET', '/v1/lobby/state?lobby_id=' + quad.id,
    null, host.auth);
  assert.equal(state.json.lobby.state, 'closed');
  assert.equal((await call(env, 'POST', '/v1/lobby/join',
    { lobby_id: quad.id }, kawan.auth)).status, 409);
  assert.equal((await call(env, 'GET', '/v1/lobby/invites', null, kawan.auth))
    .json.invites.length, 0);

  // Banned: create ditolak 403 seperti profile/friends.
  db.prepare('INSERT INTO user_sanctions(uid, muted_until, banned_until, '
    + 'reason_category, source, created_at, updated_at) VALUES(?,?,?,?,?,?,?)')
    .run(host.uid, Date.now() + 60000, Date.now() + 60000, 'spam',
      'moderator', Date.now(), Date.now());
  const banned = await call(env, 'POST', '/v1/lobby/create', CREATE, host.auth);
  assert.equal(banned.status, 403);
  assert.equal(banned.json.error, 'banned');
});

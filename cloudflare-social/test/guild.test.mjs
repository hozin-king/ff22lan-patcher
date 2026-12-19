// Tes guild v2.49 + dashboard akun: D1 palsu SQLite, semua migrasi,
// auth tanda tangan Ed25519 asli (pola lobby.test.mjs).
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
  return { status: res.status, text, json: text ? JSON.parse(text) : null };
}

async function makeUser(env, uid, nickname) {
  const profileId = crypto.randomUUID();
  const pair = await crypto.subtle.generateKey(
    { name: 'Ed25519' }, true, ['sign', 'verify']);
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
    { uid, nickname, bio: 'bio ' + nickname, level: 30,
      ranking_points: 100, head_pic: 7, banner_id: 9 }, auth);
  assert.equal(up.status, 200, JSON.stringify(up.json));
  assert.equal(up.json.profile.guild, null);
  return { uid, nickname, auth, profileId, pair, spki };
}

test('buat guild: moderasi, anti-spoof, nama duplikat, list, profil/teman', async () => {
  const { env, db } = makeEnv();
  const leader = await makeUser(env, 100000301, 'Leader');
  const lain = await makeUser(env, 100000302, 'Lain');

  assert.equal((await call(env, 'GET', '/v1/guild')).status, 401);
  const kosong = await call(env, 'GET', '/v1/guild', null, leader.auth);
  assert.equal(kosong.json.guild, null);
  assert.deepEqual(kosong.json.members, []);

  // Validasi + moderasi blokir (porn) sebelum guild terbentuk.
  assert.equal((await call(env, 'POST', '/v1/guild/create',
    { name: 'ab', tag: 'AB' }, leader.auth)).status, 400);
  assert.equal((await call(env, 'POST', '/v1/guild/create',
    { name: 'Guild Bagus', tag: 'x!' }, leader.auth)).status, 400);
  const blocked = await call(env, 'POST', '/v1/guild/create',
    { name: 'bokep squad', tag: 'BK' }, leader.auth);
  assert.equal(blocked.status, 422);
  assert.equal(blocked.json.error, 'content_blocked');

  // uid di body diabaikan (anti-spoof): leader tetap pemilik sesi.
  const created = await call(env, 'POST', '/v1/guild/create',
    { name: 'Garuda Sakti', tag: 'grd', uid: lain.uid,
      description: 'halo anjing semua' }, leader.auth);
  assert.equal(created.status, 200, JSON.stringify(created.json));
  assert.equal(created.json.guild.name, 'Garuda Sakti');
  assert.equal(created.json.guild.tag, 'GRD');
  assert.equal(created.json.guild.description, 'halo *** semua');
  assert.equal(created.json.guild.leader_uid, leader.uid);
  assert.equal(created.json.guild.leader_nickname, 'Leader');
  assert.equal(created.json.guild.member_count, 1);
  assert.equal(created.json.guild.capacity, 50);
  assert.equal(created.json.guild.level, 1);
  assert.equal(created.json.role, 'leader');
  assert.equal(created.json.members[0].role, 'leader');
  const guildId = created.json.guild.id;

  // Satu akun satu guild + nama unik case-insensitive.
  const lagi = await call(env, 'POST', '/v1/guild/create',
    { name: 'Guild Kedua', tag: 'GK' }, leader.auth);
  assert.equal(lagi.status, 409);
  assert.equal(lagi.json.error, 'already_in_guild');
  const duplikat = await call(env, 'POST', '/v1/guild/create',
    { name: 'garuda sakti', tag: 'GS' }, lain.auth);
  assert.equal(duplikat.status, 409);
  assert.equal(duplikat.json.error, 'guild_name_taken');

  // List + pencarian nama/tag.
  const list = await call(env, 'GET', '/v1/guild/list?q=garuda', null, lain.auth);
  assert.equal(list.json.guilds.length, 1);
  assert.equal(list.json.guilds[0].id, guildId);
  assert.equal(list.json.guilds[0].joined, false);
  assert.equal((await call(env, 'GET', '/v1/guild/list?q=GRD', null, lain.auth))
    .json.guilds.length, 1);
  assert.equal((await call(env, 'GET', '/v1/guild/list?q=tidakada', null, lain.auth))
    .json.guilds.length, 0);

  // Guild ikut di profil publik + daftar teman.
  const prof = await call(env, 'GET', '/v1/profile/' + leader.uid, null, lain.auth);
  assert.deepEqual(prof.json.profile.guild,
    { id: guildId, name: 'Garuda Sakti', tag: 'GRD', role: 'leader' });
  await call(env, 'POST', '/v1/friends/request', { to_uid: lain.uid }, leader.auth);
  await call(env, 'POST', '/v1/friends/confirm', { from_uid: leader.uid }, lain.auth);
  const friends = await call(env, 'GET', '/v1/friends', null, lain.auth);
  assert.equal(friends.json.friends[0].guild.name, 'Garuda Sakti');

  // Pengumuman leader tersensor + masuk news; bukan anggota news kosong.
  const ann = await call(env, 'POST', '/v1/guild/announcement',
    { content: 'push rank anjing malam ini' }, leader.auth);
  assert.equal(ann.status, 200, JSON.stringify(ann.json));
  assert.equal(ann.json.announcement.content, 'push rank *** malam ini');
  const news = await call(env, 'GET', '/v1/guild/news', null, leader.auth);
  assert.ok(news.json.news.some((n) => n.kind === 'announcement'));
  assert.ok(news.json.news.some((n) => n.kind === 'system'));
  const newsLain = await call(env, 'GET', '/v1/guild/news', null, lain.auth);
  assert.deepEqual(newsLain.json.news, []);

  // Update guild oleh leader; bukan anggota ditolak; nama duplikat 409.
  const upd = await call(env, 'POST', '/v1/guild/update',
    { tag: 'grd2', description: 'deskripsi baru' }, leader.auth);
  assert.equal(upd.status, 200, JSON.stringify(upd.json));
  assert.equal(upd.json.guild.tag, 'GRD2');
  assert.equal(upd.json.guild.description, 'deskripsi baru');
  assert.equal((await call(env, 'POST', '/v1/guild/update',
    { description: 'x' }, lain.auth)).status, 403);

  // Nama kasar tersensor "***" tetap tersimpan; tag kasar ditolak.
  const kasar = await makeUser(env, 100000303, 'Kasar');
  assert.equal((await call(env, 'POST', '/v1/guild/create',
    { name: 'Guild Bersih', tag: 'ANJING' }, kasar.auth)).status, 400);
  const sensor = await call(env, 'POST', '/v1/guild/create',
    { name: 'anjing squad', tag: 'SQD' }, kasar.auth);
  assert.equal(sensor.status, 200, JSON.stringify(sensor.json));
  assert.equal(sensor.json.guild.name, '*** squad');
  assert.equal((await call(env, 'POST', '/v1/guild/update',
    { name: 'GARUDA SAKTI' }, kasar.auth)).status, 409);

  // Banned tidak bisa membuat guild.
  const bannedUser = await makeUser(env, 100000304, 'Terlarang');
  db.prepare('INSERT INTO user_sanctions(uid, muted_until, banned_until, '
    + 'reason_category, source, created_at, updated_at) VALUES(?,?,?,?,?,?,?)')
    .run(bannedUser.uid, Date.now() + 60000, Date.now() + 60000, 'spam',
      'moderator', Date.now(), Date.now());
  const banned = await call(env, 'POST', '/v1/guild/create',
    { name: 'Guild Terlarang', tag: 'TRL' }, bannedUser.auth);
  assert.equal(banned.status, 403);
  assert.equal(banned.json.error, 'banned');
});

test('migrasi uid: guild, keanggotaan, dan dashboard ikut pindah', async () => {
  const { env } = makeEnv();
  const leader = await makeUser(env, 100000331, 'PindahUID');
  const guildId = (await call(env, 'POST', '/v1/guild/create',
    { name: 'Guild Pindah', tag: 'PND' }, leader.auth)).json.guild.id;
  const NEW = 12345678;
  const ch = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: leader.profileId, uid: NEW,
      public_key: Buffer.from(leader.spki).toString('base64') });
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  const sig = await crypto.subtle.sign('Ed25519', leader.pair.privateKey,
    new TextEncoder().encode(ch.json.sign));
  const v = await call(env, 'POST', '/v1/auth/verify',
    { profile_id: leader.profileId, uid: NEW, nonce: ch.json.nonce,
      signature: Buffer.from(sig).toString('base64') });
  assert.equal(v.status, 200, JSON.stringify(v.json));
  const auth = { authorization: 'Bearer ' + v.json.token };
  const mine = await call(env, 'GET', '/v1/guild', null, auth);
  assert.equal(mine.json.guild.id, guildId);
  assert.equal(mine.json.guild.leader_uid, NEW);
  assert.equal(mine.json.members[0].uid, NEW);
  const stats = await call(env, 'GET', '/v1/public/stats');
  const account = stats.json.accounts.find((a) => a.uid === NEW);
  assert.equal(account.nickname, 'PindahUID');
  assert.equal(account.guild_name, 'Guild Pindah');
  assert.ok(!stats.json.accounts.some((a) => a.uid === leader.uid));
});

test('apply/invite, peran, kick/promote/demote, transfer, leave, bubar', async () => {
  const { env, db } = makeEnv();
  const leader = await makeUser(env, 100000311, 'Leader');
  const pemohon = await makeUser(env, 100000312, 'Pemohon');
  const ditolak = await makeUser(env, 100000313, 'Ditolak');
  const undangan = await makeUser(env, 100000314, 'Undangan');
  const keempat = await makeUser(env, 100000315, 'Keempat');
  const guildId = (await call(env, 'POST', '/v1/guild/create',
    { name: 'Squad Alpha', tag: 'ALP', description: '' }, leader.auth))
    .json.guild.id;

  // Apply idempoten; leader melihat aplikasi, pemohon tidak.
  const apply = await call(env, 'POST', '/v1/guild/apply',
    { guild_id: guildId, message: 'ikut dong' }, pemohon.auth);
  assert.equal(apply.status, 200, JSON.stringify(apply.json));
  const applyLagi = await call(env, 'POST', '/v1/guild/apply',
    { guild_id: guildId, message: 'ikut dong' }, pemohon.auth);
  assert.equal(applyLagi.json.application_id, apply.json.application_id);
  assert.equal((await call(env, 'POST', '/v1/guild/apply',
    { guild_id: 999999 }, pemohon.auth)).status, 404);
  let mine = await call(env, 'GET', '/v1/guild', null, leader.auth);
  assert.equal(mine.json.applications.length, 1);
  assert.equal(mine.json.applications[0].nickname, 'Pemohon');
  const minePemohon = await call(env, 'GET', '/v1/guild', null, pemohon.auth);
  assert.equal(minePemohon.json.my_applications.length, 1);

  // Decline aplikasi lain, lalu accept pemohon.
  const applyDitolak = await call(env, 'POST', '/v1/guild/apply',
    { guild_id: guildId }, ditolak.auth);
  assert.equal((await call(env, 'POST', '/v1/guild/application/decline',
    { application_id: applyDitolak.json.application_id }, leader.auth)).status, 200);
  const accepted = await call(env, 'POST', '/v1/guild/application/accept',
    { application_id: apply.json.application_id }, leader.auth);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  assert.equal(accepted.json.members.length, 2);
  assert.equal(accepted.json.guild.exp, 10);
  // Sudah anggota: tidak bisa apply/buat guild lain.
  assert.equal((await call(env, 'POST', '/v1/guild/apply',
    { guild_id: guildId }, pemohon.auth)).status, 409);
  assert.equal((await call(env, 'POST', '/v1/guild/create',
    { name: 'Guild Lain', tag: 'GL' }, pemohon.auth)).status, 409);

  // Member biasa tidak bisa invite/kick/promote/announcement/accept.
  const applyKeempat = await call(env, 'POST', '/v1/guild/apply',
    { guild_id: guildId }, keempat.auth);
  for (const [path, body] of [
    ['/v1/guild/invite', { to_uid: undangan.uid }],
    ['/v1/guild/kick', { target_uid: leader.uid }],
    ['/v1/guild/promote', { target_uid: pemohon.uid }],
    ['/v1/guild/announcement', { content: 'halo' }],
    ['/v1/guild/application/accept',
      { application_id: applyKeempat.json.application_id }],
    ['/v1/guild/transfer-leader', { target_uid: pemohon.uid }],
    ['/v1/guild/disband', {}]
  ]) {
    const res = await call(env, 'POST', path, body, pemohon.auth);
    assert.equal(res.status, 403, path + ' ' + JSON.stringify(res.json));
  }
  assert.equal((await call(env, 'POST', '/v1/guild/application/decline',
    { application_id: applyKeempat.json.application_id }, leader.auth)).status, 200);

  // Invite: decline lalu invite ulang dan accept.
  const invite = await call(env, 'POST', '/v1/guild/invite',
    { to_uid: undangan.uid }, leader.auth);
  assert.equal(invite.status, 200, JSON.stringify(invite.json));
  let invites = await call(env, 'GET', '/v1/guild/invites', null, undangan.auth);
  assert.equal(invites.json.invites.length, 1);
  assert.equal(invites.json.invites[0].guild_name, 'Squad Alpha');
  assert.equal(invites.json.invites[0].from_nickname, 'Leader');
  assert.equal((await call(env, 'POST', '/v1/guild/invite/decline',
    { invite_id: invite.json.invite_id }, undangan.auth)).status, 200);
  assert.equal((await call(env, 'POST', '/v1/guild/invite/accept',
    { invite_id: invite.json.invite_id }, undangan.auth)).status, 409);
  const invite2 = await call(env, 'POST', '/v1/guild/invite',
    { to_uid: undangan.uid }, leader.auth);
  const joined = await call(env, 'POST', '/v1/guild/invite/accept',
    { invite_id: invite2.json.invite_id }, undangan.auth);
  assert.equal(joined.status, 200, JSON.stringify(joined.json));
  assert.equal(joined.json.members.length, 3);
  // Invite ke yang sudah punya guild ditolak; invite kedaluwarsa 410.
  assert.equal((await call(env, 'POST', '/v1/guild/invite',
    { to_uid: pemohon.uid }, leader.auth)).status, 409);
  const inviteExp = await call(env, 'POST', '/v1/guild/invite',
    { to_uid: keempat.uid }, leader.auth);
  db.prepare('UPDATE guild_invites SET expires_at = ? WHERE id = ?')
    .run(Date.now() - 1000, inviteExp.json.invite_id);
  assert.equal((await call(env, 'GET', '/v1/guild/invites', null, keempat.auth))
    .json.invites.length, 0);
  const expired = await call(env, 'POST', '/v1/guild/invite/accept',
    { invite_id: inviteExp.json.invite_id }, keempat.auth);
  assert.equal(expired.status, 410);
  assert.equal(expired.json.error, 'invite_expired');

  // Promote: leader -> pemohon officer; officer -> undangan officer.
  assert.equal((await call(env, 'POST', '/v1/guild/promote',
    { target_uid: pemohon.uid }, leader.auth)).status, 200);
  assert.equal((await call(env, 'POST', '/v1/guild/promote',
    { target_uid: undangan.uid }, pemohon.auth)).status, 200);
  // Officer tidak bisa demote/kick officer lain; leader bisa demote.
  assert.equal((await call(env, 'POST', '/v1/guild/demote',
    { target_uid: undangan.uid }, pemohon.auth)).status, 403);
  assert.equal((await call(env, 'POST', '/v1/guild/kick',
    { target_uid: undangan.uid }, pemohon.auth)).status, 403);
  assert.equal((await call(env, 'POST', '/v1/guild/kick',
    { target_uid: leader.uid }, pemohon.auth)).status, 403);
  assert.equal((await call(env, 'POST', '/v1/guild/demote',
    { target_uid: undangan.uid }, leader.auth)).status, 200);
  // Officer kick member biasa boleh; yang dikick bisa gabung lagi + leave.
  assert.equal((await call(env, 'POST', '/v1/guild/kick',
    { target_uid: undangan.uid }, pemohon.auth)).status, 200);
  assert.equal((await call(env, 'GET', '/v1/guild', null, undangan.auth))
    .json.guild, null);
  const invite3 = await call(env, 'POST', '/v1/guild/invite',
    { to_uid: undangan.uid }, pemohon.auth); // officer boleh invite
  assert.equal(invite3.status, 200, JSON.stringify(invite3.json));
  assert.equal((await call(env, 'POST', '/v1/guild/invite/accept',
    { invite_id: invite3.json.invite_id }, undangan.auth)).status, 200);
  const left = await call(env, 'POST', '/v1/guild/leave', {}, undangan.auth);
  assert.deepEqual(left.json, { ok: true, left: true, disbanded: false });

  // Leader tidak bisa leave sebelum transfer; transfer ke officer.
  const leaderLeave = await call(env, 'POST', '/v1/guild/leave', {}, leader.auth);
  assert.equal(leaderLeave.status, 409);
  assert.equal(leaderLeave.json.error, 'leader_must_transfer');
  const transfer = await call(env, 'POST', '/v1/guild/transfer-leader',
    { target_uid: pemohon.uid }, leader.auth);
  assert.equal(transfer.status, 200, JSON.stringify(transfer.json));
  assert.equal(transfer.json.guild.leader_uid, pemohon.uid);
  assert.equal(transfer.json.role, 'officer');
  mine = await call(env, 'GET', '/v1/guild', null, pemohon.auth);
  assert.equal(mine.json.role, 'leader');
  assert.equal(mine.json.members[0].uid, pemohon.uid);
  // Leader baru juga terikat aturan yang sama; leader lama boleh leave.
  assert.equal((await call(env, 'POST', '/v1/guild/leave', {}, pemohon.auth))
    .status, 409);
  assert.equal((await call(env, 'POST', '/v1/guild/leave', {}, leader.auth))
    .status, 200);
  // Sendirian: leave leader membubarkan guild.
  const bubar = await call(env, 'POST', '/v1/guild/leave', {}, pemohon.auth);
  assert.deepEqual(bubar.json, { ok: true, left: true, disbanded: true });
  assert.equal((await call(env, 'GET', '/v1/guild/list', null, pemohon.auth))
    .json.guilds.length, 0);
});

test('kapasitas 50 + dashboard akun berisi nama/ID/guild/online', async () => {
  const { env, db } = makeEnv();
  const leader = await makeUser(env, 100000321, 'KetuaGuild');
  const anggota = await makeUser(env, 100000322, 'AnggotaSatu');
  const luar = await makeUser(env, 100000323, 'TanpaGuild');
  const guildId = (await call(env, 'POST', '/v1/guild/create',
    { name: 'Guild Dashboard', tag: 'DSH', description: '' }, leader.auth))
    .json.guild.id;
  const apply = await call(env, 'POST', '/v1/guild/apply',
    { guild_id: guildId }, anggota.auth);
  assert.equal((await call(env, 'POST', '/v1/guild/application/accept',
    { application_id: apply.json.application_id }, leader.auth)).status, 200);

  // Online: anggota heartbeat presence; luar sesi lama + tanpa presence.
  await call(env, 'POST', '/v1/presence', { state: 'idle' }, anggota.auth);
  db.prepare('UPDATE sessions SET last_seen_at = ? WHERE uid = ?')
    .run(Date.now() - 10 * 60 * 1000, luar.uid);

  const stats = await call(env, 'GET', '/v1/public/stats');
  assert.equal(stats.status, 200, stats.text);
  assert.equal(stats.json.accounts_total, 3);
  assert.equal(stats.json.accounts.length, 3);
  const byUid = new Map(stats.json.accounts.map((a) => [a.uid, a]));
  assert.deepEqual(byUid.get(leader.uid), {
    nickname: 'KetuaGuild', uid: leader.uid,
    guild: { name: 'Guild Dashboard', tag: 'DSH' },
    guild_name: 'Guild Dashboard', guild_tag: 'DSH', online: true,
    replay_count: 0, maps_downloaded: 0, backsound_owned: 0
  });
  assert.equal(byUid.get(anggota.uid).guild_name, 'Guild Dashboard');
  assert.equal(byUid.get(anggota.uid).online, true);
  assert.deepEqual(byUid.get(luar.uid), {
    nickname: 'TanpaGuild', uid: luar.uid, guild: null,
    guild_name: null, guild_tag: null, online: false,
    replay_count: 0, maps_downloaded: 0, backsound_owned: 0
  });
  for (const secret of ['bio KetuaGuild', 'profile_id', 'public_key']) {
    assert.ok(!stats.text.includes(secret), 'bocor: ' + secret);
  }

  // Penuhi sampai 50: apply/invite/accept berikutnya guild_full.
  const insertFake = db.prepare(
    "INSERT INTO guild_members(guild_id, uid, role, joined_at, contribution) "
    + "VALUES(?,?,'member',?,0)");
  for (let i = 0; i < 48; i++) {
    insertFake.run(guildId, 200000000 + i, Date.now());
  }
  const fullApply = await call(env, 'POST', '/v1/guild/apply',
    { guild_id: guildId }, luar.auth);
  assert.equal(fullApply.status, 409);
  assert.equal(fullApply.json.error, 'guild_full');
  assert.equal((await call(env, 'POST', '/v1/guild/invite',
    { to_uid: luar.uid }, leader.auth)).status, 409);
  // Longgarkan satu kursi -> apply bisa; penuhi lagi -> accept penuh
  // dan aplikasi tetap pending; longgarkan -> accept berhasil.
  db.prepare('DELETE FROM guild_members WHERE uid = ?').run(200000000);
  const applyLuar = await call(env, 'POST', '/v1/guild/apply',
    { guild_id: guildId }, luar.auth);
  assert.equal(applyLuar.status, 200, JSON.stringify(applyLuar.json));
  insertFake.run(guildId, 200000000, Date.now());
  const fullAccept = await call(env, 'POST', '/v1/guild/application/accept',
    { application_id: applyLuar.json.application_id }, leader.auth);
  assert.equal(fullAccept.status, 409);
  assert.equal(fullAccept.json.error, 'guild_full');
  db.prepare('DELETE FROM guild_members WHERE uid = ?').run(200000000);
  assert.equal((await call(env, 'POST', '/v1/guild/application/accept',
    { application_id: applyLuar.json.application_id }, leader.auth)).status, 200);
  const mine = await call(env, 'GET', '/v1/guild', null, luar.auth);
  assert.equal(mine.json.guild.name, 'Guild Dashboard');
  assert.equal(mine.json.role, 'member');
});

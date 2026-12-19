// Tes moderasi chat: sensor persis "***", blokir porn/ancaman/spam,
// link/nomor HP disensor, report/block/mute, log tanpa isi sensitif.
// D1 palsu = SQLite Node, semua migrasi diterapkan berurutan.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { moderateText } from '../src/moderation.js';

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
    _db: db,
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
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function authUser(env, uid, nickname) {
  const profileId = crypto.randomUUID();
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const publicKey = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64');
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
  return { uid, auth };
}

async function syncHeaders(raw) {
  const ts = String(Date.now());
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
  const bodyHash = Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))).toString('hex');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SYNC_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key,
    new TextEncoder().encode(`${ts}.${nonce}.${bodyHash}`));
  return { 'x-ff22-sync': `${ts}.${nonce}.${Buffer.from(mac).toString('hex')}` };
}

test('unit: sensor persis *** untuk kata kotor/bully/link/nomor HP', () => {
  assert.equal(moderateText('dasar anjing!').text, 'dasar ***!');
  assert.equal(moderateText('anj1ng b4ngs4t').text, '*** ***');       // leet
  assert.equal(moderateText('a.n.j.i.n.g').text, '***');               // pemisah
  assert.equal(moderateText('anjiiingnya').text, '***');               // berulang+akhiran
  assert.equal(moderateText('goblok tolol banget').text, '*** *** banget');
  assert.equal(moderateText('cek https://jahat.example.com/x.').text, 'cek ***.');
  assert.equal(moderateText('ke wa.me/6281234567890').text, 'ke ***');
  assert.equal(moderateText('situs jahat dot com').text, 'situs ***');
  assert.equal(moderateText('jahat[.]xyz').text, '***');
  assert.equal(moderateText('hubungi +62 812-3456-7890 ya').text, 'hubungi *** ya');
  assert.equal(moderateText('nomor 081234567890').text, 'nomor ***');
  assert.equal(moderateText('(0812) 3456 7890').text, '***');
  assert.equal(moderateText('email saya@contoh.com').text, 'email ***');
  // Porn/ancaman/flood diblokir, bukan cuma disensor.
  assert.equal(moderateText('bokep gratis').blocked, true);
  assert.equal(moderateText('open bo kak').blockCategory, 'porn');
  assert.equal(moderateText('mati aja lu').blocked, true);
  assert.equal(moderateText('spam '.repeat(9).trim()).blockCategory, 'spam');
  // Kata polos tidak ikut tersensor.
  const innocent = 'masuk kelas, tahu bulat, babinsa, detail, cuma, versi 2.40.0, uid 100000001';
  assert.equal(moderateText(innocent).text, innocent);
  assert.equal(moderateText('halo semua apa kabar').censored, false);
});

test('chat: sensor tersimpan ***, porn ditolak, log tanpa isi sensitif', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000101, 'Alpha');
  const b = await authUser(env, 100000102, 'Beta');

  const sent = await call(env, 'POST', '/v1/chat/global',
    { content: 'dasar anjing, cek wa.me/6281234567890 atau 081234567890' }, a.auth);
  assert.equal(sent.status, 200);
  assert.equal(sent.json.content, 'dasar ***, cek *** atau ***');
  assert.equal(sent.json.moderated, true);
  assert.deepEqual(sent.json.categories, ['link', 'phone', 'profanity']);

  const dm = await call(env, 'POST', '/v1/chat/dm',
    { to_uid: b.uid, content: 'goblok' }, a.auth);
  assert.equal(dm.json.content, '***');

  const porn = await call(env, 'POST', '/v1/chat/global',
    { content: 'bokep gratis kak' }, a.auth);
  assert.equal(porn.status, 422);
  assert.equal(porn.json.error, 'content_blocked');
  assert.equal(porn.json.category, 'porn');

  const global = await call(env, 'GET', '/v1/chat/global', null, b.auth);
  assert.equal(global.json.messages.length, 1); // porn tidak tersimpan
  assert.equal(global.json.messages[0].content, 'dasar ***, cek *** atau ***');
  assert.match(global.json.messages[0].moderation_categories, /profanity:1/);

  // Profil ikut moderasi.
  const prof = await call(env, 'POST', '/v1/profile',
    { uid: a.uid, nickname: 'anjing', bio: 'halo 081234567890' }, a.auth);
  assert.equal(prof.json.profile.nickname, '***');
  assert.equal(prof.json.profile.bio, 'halo ***');
  assert.equal((await call(env, 'POST', '/v1/profile',
    { uid: a.uid, nickname: 'Alpha', bio: 'bokep' }, a.auth)).status, 422);

  // Log ringkas: tidak ada kolom isi, tidak ada kata/nomor/link asli.
  const cols = env._db.prepare('PRAGMA table_info(moderation_log)').all().map((c) => c.name);
  assert.ok(!cols.includes('content') && !cols.includes('note'));
  const logs = env._db.prepare('SELECT * FROM moderation_log').all();
  assert.ok(logs.some((l) => l.action === 'censored' && /profanity:1/.test(l.detail)));
  assert.ok(logs.some((l) => l.action === 'content_blocked' && l.category === 'porn'));
  const logText = JSON.stringify(logs);
  for (const secret of ['anjing', 'bokep', '081234567890', 'wa.me', 'goblok']) {
    assert.ok(!logText.includes(secret), 'log bocor: ' + secret);
  }
});

test('spam: duplikat ditolak, burst rate limit, flood diblokir', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000111, 'Alpha');
  const b = await authUser(env, 100000112, 'Beta');
  const c = await authUser(env, 100000113, 'Gamma');

  assert.equal((await call(env, 'POST', '/v1/chat/global', { content: 'halo semua' }, a.auth)).status, 200);
  assert.equal((await call(env, 'POST', '/v1/chat/global', { content: 'halo semua' }, a.auth)).status, 200);
  const dup = await call(env, 'POST', '/v1/chat/global', { content: 'halo semua' }, a.auth);
  assert.equal(dup.status, 429);
  assert.equal(dup.json.error, 'spam_duplicate');

  for (let i = 0; i < 8; i++) {
    assert.equal((await call(env, 'POST', '/v1/chat/global',
      { content: 'pesan nomor ' + i }, b.auth)).status, 200);
  }
  assert.equal((await call(env, 'POST', '/v1/chat/global',
    { content: 'pesan nomor 9' }, b.auth)).status, 429);

  const flood = await call(env, 'POST', '/v1/chat/global',
    { content: 'spam '.repeat(9).trim() }, c.auth);
  assert.equal(flood.status, 422);
  assert.equal(flood.json.category, 'spam');
});

test('report + antrean moderator HMAC + mute sistem', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000121, 'Alpha');
  const b = await authUser(env, 100000122, 'Beta');
  const c = await authUser(env, 100000123, 'Gamma');

  const sent = await call(env, 'POST', '/v1/chat/global',
    { content: 'pesan kasar goblok' }, a.auth);
  const rep = await call(env, 'POST', '/v1/chat/report',
    { message_id: sent.json.id, reason: 'bullying', note: 'dia bilang anjing ke 081234567890' }, b.auth);
  assert.equal(rep.status, 200);
  assert.equal(rep.json.status, 'pending');
  const again = await call(env, 'POST', '/v1/chat/report',
    { message_id: sent.json.id, reason: 'bullying' }, b.auth);
  assert.equal(again.json.duplicate, true);
  assert.equal(again.json.id, rep.json.id);
  assert.equal((await call(env, 'POST', '/v1/chat/report',
    { message_id: sent.json.id, reason: 'ngawur' }, b.auth)).status, 400);
  // DM orang lain tidak bisa dilaporkan.
  const dm = await call(env, 'POST', '/v1/chat/dm', { to_uid: c.uid, content: 'rahasia' }, a.auth);
  assert.equal((await call(env, 'POST', '/v1/chat/report',
    { message_id: dm.json.id, reason: 'spam' }, b.auth)).status, 404);

  assert.equal((await call(env, 'GET', '/v1/moderation/reports')).status, 403);
  const queue = await call(env, 'GET', '/v1/moderation/reports', null, await syncHeaders(''));
  assert.equal(queue.status, 200);
  assert.equal(queue.json.reports.length, 1);
  assert.equal(queue.json.reports[0].note_censored, 'dia bilang *** ke ***');
  assert.equal(queue.json.reports[0].message_censored, 'pesan kasar ***');

  const muteRaw = JSON.stringify({ action: 'mute', report_id: rep.json.id,
    duration_minutes: 60, category: 'bullying' });
  assert.equal((await call(env, 'POST', '/v1/moderation/action', muteRaw)).status, 403);
  const mute = await call(env, 'POST', '/v1/moderation/action', muteRaw, await syncHeaders(muteRaw));
  assert.equal(mute.status, 200);
  assert.ok(mute.json.muted_until > Date.now());

  const blockedSend = await call(env, 'POST', '/v1/chat/global', { content: 'halo lagi' }, a.auth);
  assert.equal(blockedSend.status, 403);
  assert.equal(blockedSend.json.error, 'muted');
  const status = await call(env, 'GET', '/v1/chat/moderation', null, a.auth);
  assert.equal(status.json.muted, true);
  assert.equal(status.json.reason_category, 'bullying');
  const own = await call(env, 'GET', '/v1/chat/reports', null, b.auth);
  assert.equal(own.json.reports[0].status, 'resolved');

  const unmuteRaw = JSON.stringify({ action: 'unmute', target_uid: a.uid });
  assert.equal((await call(env, 'POST', '/v1/moderation/action',
    unmuteRaw, await syncHeaders(unmuteRaw))).status, 200);
  assert.equal((await call(env, 'POST', '/v1/chat/global',
    { content: 'sudah bebas' }, a.auth)).status, 200);
});

test('block dan mute pribadi menyembunyikan/menolak sesuai arah', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000131, 'Alpha');
  const b = await authUser(env, 100000132, 'Beta');

  await call(env, 'POST', '/v1/chat/global', { content: 'halo dari alpha' }, a.auth);
  assert.equal((await call(env, 'POST', '/v1/chat/mute',
    { target_uid: a.uid, duration_minutes: 60 }, b.auth)).status, 200);
  let global = await call(env, 'GET', '/v1/chat/global', null, b.auth);
  assert.equal(global.json.messages.length, 0);
  assert.equal((await call(env, 'GET', '/v1/chat/mutes', null, b.auth)).json.mutes.length, 1);
  // Mute pribadi tidak menolak kiriman, hanya menyembunyikan dari pemute.
  assert.equal((await call(env, 'POST', '/v1/chat/dm',
    { to_uid: b.uid, content: 'dm rahasia' }, a.auth)).status, 200);
  assert.equal((await call(env, 'GET', '/v1/chat/dm?peer=' + a.uid, null, b.auth))
    .json.messages.length, 0);
  assert.equal((await call(env, 'POST', '/v1/chat/unmute',
    { target_uid: a.uid }, b.auth)).status, 200);
  global = await call(env, 'GET', '/v1/chat/global', null, b.auth);
  assert.equal(global.json.messages.length, 1);
  assert.equal((await call(env, 'GET', '/v1/chat/dm?peer=' + a.uid, null, b.auth))
    .json.messages.length, 1);

  // Mute kedaluwarsa tidak lagi menyembunyikan.
  await call(env, 'POST', '/v1/chat/mute', { target_uid: a.uid, duration_minutes: 60 }, b.auth);
  env._db.prepare('UPDATE personal_mutes SET expires_at = 1').run();
  assert.equal((await call(env, 'GET', '/v1/chat/mutes', null, b.auth)).json.mutes.length, 0);
  assert.equal((await call(env, 'GET', '/v1/chat/global', null, b.auth)).json.messages.length, 1);

  // Block: DM dua arah ditolak, global saling sembunyi, teman ditolak.
  assert.equal((await call(env, 'POST', '/v1/chat/block', { target_uid: a.uid }, b.auth)).status, 200);
  assert.equal((await call(env, 'GET', '/v1/chat/blocks', null, b.auth)).json.blocks.length, 1);
  assert.equal((await call(env, 'POST', '/v1/chat/dm',
    { to_uid: b.uid, content: 'masih bisa?' }, a.auth)).status, 403);
  assert.equal((await call(env, 'POST', '/v1/chat/dm',
    { to_uid: a.uid, content: 'balas' }, b.auth)).status, 403);
  await call(env, 'POST', '/v1/chat/global', { content: 'lagi dari alpha' }, a.auth);
  assert.equal((await call(env, 'GET', '/v1/chat/global', null, b.auth)).json.messages.length, 0);
  assert.equal((await call(env, 'POST', '/v1/friends/request', { to_uid: b.uid }, a.auth)).status, 403);
  assert.equal((await call(env, 'POST', '/v1/chat/unblock', { target_uid: a.uid }, b.auth)).status, 200);
  assert.equal((await call(env, 'GET', '/v1/chat/global', null, b.auth)).json.messages.length, 2);
  assert.equal((await call(env, 'POST', '/v1/chat/dm',
    { to_uid: b.uid, content: 'sudah dibuka' }, a.auth)).status, 200);
  // Validasi target.
  assert.equal((await call(env, 'POST', '/v1/chat/block', { target_uid: b.uid }, b.auth)).status, 400);
  assert.equal((await call(env, 'POST', '/v1/chat/block', { target_uid: 100000199 }, b.auth)).status, 404);
});

test('pelanggaran diblokir berulang memicu mute sistem otomatis', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000141, 'Alpha');
  let last;
  for (let i = 0; i < 5; i++) {
    last = await call(env, 'POST', '/v1/chat/global', { content: 'bokep ' + i }, a.auth);
    assert.equal(last.status, 422);
  }
  assert.ok(last.json.muted_until > Date.now());
  const normal = await call(env, 'POST', '/v1/chat/global', { content: 'halo normal' }, a.auth);
  assert.equal(normal.status, 403);
  assert.equal(normal.json.error, 'muted');
  const logs = env._db.prepare('SELECT * FROM moderation_log').all();
  assert.equal(logs.filter((l) => l.action === 'content_blocked').length, 5);
  assert.equal(logs.filter((l) => l.action === 'auto_mute').length, 1);
  assert.ok(!JSON.stringify(logs).includes('bokep'));
});

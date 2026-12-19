// Tes report otomatis: pesan langsung disembunyikan, antrean
// prioritas berskor risiko, auto mute/ban sementara bila bukti
// kuat, anti report palsu/massal, log ringkas tanpa isi sensitif.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { computeReportRisk, reporterWeight, reporterRestricted }
  from '../src/report-risk.js';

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
    body: body == null ? undefined
      : (typeof body === 'string' ? body : JSON.stringify(body))
  });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function authUser(env, uid, nickname) {
  const profileId = crypto.randomUUID();
  const pair = await crypto.subtle.generateKey(
    { name: 'Ed25519' }, true, ['sign', 'verify']);
  const publicKey = Buffer.from(
    await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64');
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
  await call(env, 'POST', '/v1/profile', { uid, nickname, bio: 'bio' }, auth);
  return { uid, auth };
}

async function syncHeaders(raw) {
  const ts = String(Date.now());
  const nonce = Buffer.from(
    crypto.getRandomValues(new Uint8Array(16))).toString('hex');
  const bodyHash = Buffer.from(await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(raw))).toString('hex');
  const key = await crypto.subtle.importKey('raw',
    new TextEncoder().encode(SYNC_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key,
    new TextEncoder().encode(`${ts}.${nonce}.${bodyHash}`));
  return { 'x-ff22-sync': `${ts}.${nonce}.${Buffer.from(mac).toString('hex')}` };
}

async function modAction(env, body) {
  const raw = JSON.stringify(body);
  return call(env, 'POST', '/v1/moderation/action', raw, await syncHeaders(raw));
}

test('unit: skor risiko dari kategori, pelapor unik, koroborasi, riwayat', () => {
  const one = [{ weight: 0.9, createdAt: 1000 }];
  const low = computeReportRisk({ reasons: ['other'], reporters: one });
  const high = computeReportRisk({
    reasons: ['bullying'], reporters: one,
    messageCategories: { bullying: 1 } });
  assert.ok(high.score > low.score + 40);
  assert.equal(high.priority, 'high');
  assert.equal(high.autoAction, 'none'); // satu report tidak membungkam

  const three = [0, 1, 2].map((i) => ({ weight: 0.9, createdAt: 1000 + i }));
  const mute = computeReportRisk({
    reasons: ['bullying', 'bullying', 'bullying'], reporters: three,
    messageCategories: { bullying: 1 } });
  assert.equal(mute.autoAction, 'ban'); // skor sangat tinggi + koroborasi
  const two = computeReportRisk({
    reasons: ['bullying', 'bullying'], reporters: three.slice(0, 2),
    messageCategories: { bullying: 1 } });
  assert.equal(two.autoAction, 'mute');
  assert.equal(two.durationMinutes, 60);

  // Riwayat target menaikkan skor; kategori berat di atas ringan.
  const hist = computeReportRisk({
    reasons: ['spam'], reporters: one,
    targetHistory: { blocked: 3, resolvedReports: 2, sanctions: 1 } });
  assert.ok(hist.score > computeReportRisk(
    { reasons: ['spam'], reporters: one }).score);

  // Report massal serentak tanpa koroborasi didiskon, tidak auto sanksi.
  const mass = computeReportRisk({
    reasons: Array(8).fill('other'),
    reporters: Array.from({ length: 8 },
      (_, i) => ({ weight: 0.63, createdAt: 5000 + i })) });
  assert.equal(mass.coordinated, true);
  assert.equal(mass.autoAction, 'none');
  assert.ok(mass.score < 35, 'skor massal: ' + mass.score);

  // Bobot pelapor: sering palsu runtuh, sering terbukti naik.
  assert.ok(reporterWeight({ resolved: 0, dismissed: 6 }) <= 0.1);
  assert.ok(reporterWeight({ resolved: 8, dismissed: 0 })
    > reporterWeight({ resolved: 0, dismissed: 0 }));
  assert.equal(reporterRestricted({ resolved: 1, dismissed: 6 }), true);
  assert.equal(reporterRestricted({ resolved: 6, dismissed: 1 }), false);
  assert.ok(!/anjing|0812|http/.test(mute.detail)); // detail hanya kode
});

test('report: pesan langsung disembunyikan, antrean urut prioritas', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000201, 'Alpha');
  const b = await authUser(env, 100000202, 'Beta');
  const c = await authUser(env, 100000203, 'Gamma');

  const clean = await call(env, 'POST', '/v1/chat/global',
    { content: 'halo biasa saja' }, a.auth);
  const lowRep = await call(env, 'POST', '/v1/chat/report',
    { message_id: clean.json.id, reason: 'other' }, b.auth);
  assert.equal(lowRep.json.message_hidden, true);
  assert.equal(lowRep.json.priority, 'low');
  assert.equal(lowRep.json.risk_score, undefined); // skor tidak dibocorkan

  const kasar = await call(env, 'POST', '/v1/chat/global',
    { content: 'dasar goblok' }, a.auth);
  assert.equal(kasar.json.content, 'dasar ***');
  const highRep = await call(env, 'POST', '/v1/chat/report', {
    message_id: kasar.json.id, reason: 'bullying',
    note: 'dia bilang anjing, hubungi 081234567890'
  }, c.auth);
  assert.equal(highRep.json.message_hidden, true);
  assert.equal(highRep.json.priority, 'high');

  // Hilang dari daftar semua orang, termasuk penulisnya.
  for (const u of [a, b, c]) {
    const global = await call(env, 'GET', '/v1/chat/global', null, u.auth);
    assert.equal(global.json.messages.length, 0);
  }
  // Satu report belum cukup untuk mute otomatis.
  assert.equal((await call(env, 'POST', '/v1/chat/global',
    { content: 'masih bisa bicara' }, a.auth)).status, 200);

  // Antrean moderator: risiko tertinggi dulu walau masuk belakangan,
  // isi hanya versi tersensor "***".
  const queue = await call(env, 'GET', '/v1/moderation/reports',
    null, await syncHeaders(''));
  assert.equal(queue.json.reports.length, 2);
  assert.equal(queue.json.reports[0].id, highRep.json.id);
  assert.equal(queue.json.reports[0].priority, 'high');
  assert.ok(queue.json.reports[0].risk_score
    > queue.json.reports[1].risk_score);
  assert.equal(queue.json.reports[0].unique_reporters, 1);
  assert.equal(queue.json.reports[0].auto_action, 'hide');
  assert.ok(queue.json.reports[0].hidden_at > 0);
  assert.equal(queue.json.reports[0].message_censored, 'dasar ***');
  assert.equal(queue.json.reports[0].note_censored,
    'dia bilang ***, hubungi ***');

  const logs = env._db.prepare('SELECT * FROM moderation_log').all();
  assert.ok(logs.some((l) => l.action === 'message_hidden'
    && /risk:\d+,reporters:1/.test(l.detail)));
  const logText = JSON.stringify(logs);
  for (const secret of ['goblok', 'anjing', '081234567890']) {
    assert.ok(!logText.includes(secret), 'log bocor: ' + secret);
  }
});

test('auto mute: dua pelapor unik + koroborasi sensor', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000211, 'Alpha');
  const b = await authUser(env, 100000212, 'Beta');
  const c = await authUser(env, 100000213, 'Gamma');

  const sent = await call(env, 'POST', '/v1/chat/global',
    { content: 'goblok tolol' }, a.auth);
  await call(env, 'POST', '/v1/chat/report',
    { message_id: sent.json.id, reason: 'bullying' }, b.auth);
  assert.equal((await call(env, 'GET', '/v1/chat/moderation', null, a.auth))
    .json.muted, false);
  const second = await call(env, 'POST', '/v1/chat/report',
    { message_id: sent.json.id, reason: 'bullying' }, c.auth);
  assert.equal(second.json.message_hidden, true);

  const status = await call(env, 'GET', '/v1/chat/moderation', null, a.auth);
  assert.equal(status.json.muted, true);
  assert.equal(status.json.banned, false);
  assert.ok(status.json.muted_until > Date.now());
  assert.ok(status.json.muted_until <= Date.now() + 61 * 60 * 1000);
  const blocked = await call(env, 'POST', '/v1/chat/global',
    { content: 'halo' }, a.auth);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.error, 'muted');

  const logs = env._db.prepare(
    "SELECT * FROM moderation_log WHERE action = 'auto_mute'").all();
  assert.equal(logs.length, 1);
  assert.match(logs[0].detail, /reporters:2/);
  assert.ok(!JSON.stringify(logs).includes('goblok'));
});

test('auto ban sementara: bukti kuat + riwayat, unban moderator', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000221, 'Alpha');
  const reporters = [];
  for (let i = 0; i < 3; i++) {
    reporters.push(await authUser(env, 100000222 + i, 'Rep' + i));
  }
  // Riwayat target: pelanggaran diblokir + report lama terbukti.
  for (let i = 0; i < 3; i++) {
    env._db.prepare(
      'INSERT INTO moderation_log(actor_uid, action, category, created_at) '
      + "VALUES(?, 'content_blocked', 'porn', ?)").run(a.uid, Date.now());
  }
  for (let i = 0; i < 2; i++) {
    env._db.prepare(
      'INSERT INTO chat_reports(reporter_uid, target_uid, reason, status, created_at) '
      + "VALUES(?, ?, 'bullying', 'resolved', ?)")
      .run(100000290 + i, a.uid, Date.now());
  }

  const sent = await call(env, 'POST', '/v1/chat/global',
    { content: 'dasar goblok' }, a.auth);
  for (const r of reporters) {
    await call(env, 'POST', '/v1/chat/report',
      { message_id: sent.json.id, reason: 'bullying' }, r.auth);
  }
  const status = await call(env, 'GET', '/v1/chat/moderation', null, a.auth);
  assert.equal(status.json.banned, true);
  assert.ok(status.json.banned_until > Date.now() + 23 * 60 * 60 * 1000);
  assert.equal((await call(env, 'POST', '/v1/chat/global',
    { content: 'halo' }, a.auth)).json.error, 'banned');
  assert.equal((await call(env, 'POST', '/v1/profile',
    { uid: a.uid, nickname: 'Baru' }, a.auth)).status, 403);
  assert.equal((await call(env, 'POST', '/v1/friends/request',
    { to_uid: reporters[0].uid }, a.auth)).status, 403);
  // Tetap bisa membaca dan melihat status (jalur banding).
  assert.equal((await call(env, 'GET', '/v1/chat/global', null, a.auth))
    .status, 200);

  const queue = await call(env, 'GET', '/v1/moderation/reports',
    null, await syncHeaders(''));
  assert.equal(queue.json.reports[0].priority, 'critical');
  assert.equal(queue.json.reports[0].auto_action, 'ban');
  assert.equal(queue.json.reports[0].unique_reporters, 3);

  assert.equal((await modAction(env,
    { action: 'unban', target_uid: a.uid })).status, 200);
  assert.equal((await call(env, 'POST', '/v1/chat/global',
    { content: 'sudah bebas' }, a.auth)).status, 200);
  // Pesan yang dilaporkan tetap tersembunyi sesudah unban.
  const global = await call(env, 'GET', '/v1/chat/global', null, reporters[0].auth);
  assert.ok(!global.json.messages.some((m) => m.id === sent.json.id));
});

test('anti palsu/massal: pelapor sering palsu dan serbuan tidak membungkam', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000231, 'Alpha');
  const palsu = await authUser(env, 100000232, 'Palsu');
  const jujur = await authUser(env, 100000233, 'Jujur');
  // Pelapor terbukti sering palsu: 6 report lama ditolak moderator.
  for (let i = 0; i < 6; i++) {
    env._db.prepare(
      'INSERT INTO chat_reports(reporter_uid, target_uid, reason, status, created_at) '
      + "VALUES(?, ?, 'other', 'dismissed', ?)")
      .run(palsu.uid, 100000299, Date.now());
  }

  const sent = await call(env, 'POST', '/v1/chat/global',
    { content: 'halo semua yang baik' }, a.auth);
  const rep = await call(env, 'POST', '/v1/chat/report',
    { message_id: sent.json.id, reason: 'other' }, palsu.auth);
  assert.equal(rep.json.message_hidden, false); // sendirian tidak menyembunyikan
  assert.equal(rep.json.priority, 'low');
  let global = await call(env, 'GET', '/v1/chat/global', null, jujur.auth);
  assert.equal(global.json.messages.length, 1);
  // Pelapor kredibel berikutnya tetap langsung menyembunyikan.
  const rep2 = await call(env, 'POST', '/v1/chat/report',
    { message_id: sent.json.id, reason: 'other' }, jujur.auth);
  assert.equal(rep2.json.message_hidden, true);
  global = await call(env, 'GET', '/v1/chat/global', null, jujur.auth);
  assert.equal(global.json.messages.length, 0);

  // Serbuan report massal ke pesan bersih: tersembunyi untuk ditinjau,
  // tetapi TIDAK auto mute/ban dan prioritas tetap rendah.
  const clean = await call(env, 'POST', '/v1/chat/global',
    { content: 'main yuk nanti malam' }, a.auth);
  for (let i = 0; i < 6; i++) {
    const r = await authUser(env, 100000240 + i, 'Serbu' + i);
    await call(env, 'POST', '/v1/chat/report',
      { message_id: clean.json.id, reason: 'other' }, r.auth);
  }
  const status = await call(env, 'GET', '/v1/chat/moderation', null, a.auth);
  assert.equal(status.json.muted, false);
  assert.equal(status.json.banned, false);
  assert.equal((await call(env, 'POST', '/v1/chat/global',
    { content: 'aku masih bisa bicara' }, a.auth)).status, 200);
  const queue = await call(env, 'GET', '/v1/moderation/reports',
    null, await syncHeaders(''));
  const mass = queue.json.reports.filter((r) => r.message_id === clean.json.id);
  assert.equal(mass.length, 6);
  assert.equal(mass[0].unique_reporters, 6);
  assert.ok(mass[0].risk_score < 35, 'skor massal: ' + mass[0].risk_score);
  assert.equal(mass[0].auto_action, 'hide');

  // Report target tanpa pesan idempoten per alasan (anti tumpuk).
  const t1 = await call(env, 'POST', '/v1/chat/report',
    { target_uid: a.uid, reason: 'spam' }, jujur.auth);
  const t2 = await call(env, 'POST', '/v1/chat/report',
    { target_uid: a.uid, reason: 'spam' }, jujur.auth);
  assert.equal(t2.json.duplicate, true);
  assert.equal(t2.json.id, t1.json.id);
});

test('dismiss terakhir/restore memulihkan pesan; DM dilaporkan ikut sembunyi', async () => {
  const env = makeEnv();
  const a = await authUser(env, 100000251, 'Alpha');
  const b = await authUser(env, 100000252, 'Beta');
  const c = await authUser(env, 100000253, 'Gamma');

  const sent = await call(env, 'POST', '/v1/chat/global',
    { content: 'anjing' }, a.auth);
  const r1 = await call(env, 'POST', '/v1/chat/report',
    { message_id: sent.json.id, reason: 'profanity' }, b.auth);
  const r2 = await call(env, 'POST', '/v1/chat/report',
    { message_id: sent.json.id, reason: 'profanity' }, c.auth);
  assert.equal((await call(env, 'GET', '/v1/chat/global', null, b.auth))
    .json.messages.length, 0);

  // Dismiss satu dari dua: masih ada report pending, tetap sembunyi.
  const d1 = await modAction(env, { action: 'dismiss', report_id: r1.json.id });
  assert.equal(d1.json.restored, undefined);
  assert.equal((await call(env, 'GET', '/v1/chat/global', null, b.auth))
    .json.messages.length, 0);
  // Dismiss terakhir: pesan pulih (tetap versi tersensor "***").
  const d2 = await modAction(env, { action: 'dismiss', report_id: r2.json.id });
  assert.equal(d2.json.restored, true);
  const global = await call(env, 'GET', '/v1/chat/global', null, b.auth);
  assert.equal(global.json.messages.length, 1);
  assert.equal(global.json.messages[0].content, '***');

  // DM yang dilaporkan hilang dari kedua sisi; restore memulihkannya
  // dan menutup report pending sebagai dismissed.
  const dm = await call(env, 'POST', '/v1/chat/dm',
    { to_uid: b.uid, content: 'goblok' }, a.auth);
  const rd = await call(env, 'POST', '/v1/chat/report',
    { message_id: dm.json.id, reason: 'bullying' }, b.auth);
  assert.equal(rd.json.message_hidden, true);
  assert.equal((await call(env, 'GET', '/v1/chat/dm?peer=' + b.uid, null, a.auth))
    .json.messages.length, 0);
  assert.equal((await call(env, 'GET', '/v1/chat/dm?peer=' + a.uid, null, b.auth))
    .json.messages.length, 0);
  const restore = await modAction(env,
    { action: 'restore', report_id: rd.json.id });
  assert.equal(restore.json.restored, true);
  assert.equal((await call(env, 'GET', '/v1/chat/dm?peer=' + a.uid, null, b.auth))
    .json.messages.length, 1);
  const own = await call(env, 'GET', '/v1/chat/reports', null, b.auth);
  assert.equal(own.json.reports[0].status, 'dismissed');
});

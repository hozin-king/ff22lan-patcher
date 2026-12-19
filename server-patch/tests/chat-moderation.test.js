'use strict';

/**
 * Tes moderasi chat LAN (berkas IDENTIK di server-patch &
 * server-minimal-gm; modul yang diuji juga identik byte-per-byte).
 * Jalankan langsung dari pohon overlay, tanpa rakit server:
 *   node tests/chat-moderation.test.js
 *
 * Cakupan: sensor persis "***" porn/kata kotor/ejekan/bully/link/no HP
 * (termasuk leet, huruf berulang, pemisah), blokir porn-link/berlebihan,
 * spam rate-limit + duplikat, strike -> mute berjenjang, report
 * (dedupe + auto-mute 3 pelapor), block/mute pribadi per penerima,
 * perintah /block /mute /report, dan log/keputusan tanpa isi asli.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-chat-mod-test-'));
process.env.FF22_CHAT_MOD_FILE = path.join(tmpDir, 'chat-moderation.json');
delete process.env.FF22_CHAT_MOD;

const mod = require('../src/tcp/_chatModeration');
const T0 = 1700000000000;
let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  passed += 1;
  console.log('PASS ' + msg);
}

// --- sensor persis *** -------------------------------------------------------
mod.resetForTests();
const censorCases = [
  ['halo kawan, mabar yuk', 'halo kawan, mabar yuk'],
  ['dasar anjing', 'dasar ***'],
  ['bangsattt lu', '*** lu'],
  ['4nj1ng lu', '*** lu'],
  ['anjiiing', '***'],
  ['a.n.j.i.n.g', '***'],
  ['a n j i n g kamu', '*** kamu'],
  ['goblok tolol', '*** ***'],
  ['bokep', '***'],
  ['ngentot', '***'],
  ['bunuh diri aja', '*** aja'],
  ['kamu tidak berguna', 'kamu ***'],
  ['cek https://contoh.com/abc ya', 'cek *** ya'],
  ['buka www.situs.xyz', 'buka ***'],
  ['ke situs dot com', 'ke ***'],
  ['wa aku 0812-3456-7890 ya', 'wa aku *** ya'],
  ['hubungi +62 812 3456 7890', 'hubungi ***'],
  ['emailku budi@mail.com', 'emailku ***'],
  ['masukkan dulu, santai aja', 'masukkan dulu, santai aja'],
  ['uidku 10000001 level 30', 'uidku 10000001 level 30'],
  ['IP host 192.168.1.5 port 10200', 'IP host 192.168.1.5 port 10200'],
  ['rekrut squad kurang 2', 'rekrut squad kurang 2']
];
for (const [input, expected] of censorCases) {
  const r = mod.censorText(input);
  ok(r.text === expected, `sensor ${JSON.stringify(input)} -> ${JSON.stringify(r.text)}`);
  ok(!/\*{4,}/.test(r.text), 'sensor tidak lebih dari ***');
}
ok(mod.censorText('cek pornhub.com').categories.includes('porn')
  && mod.censorText('cek pornhub.com').categories.includes('link'),
  'link porn berkategori porn+link');
ok(mod.censorText('halo 081234567890').categories.includes('phone'), 'kategori phone');
ok(mod.censorText('halo contoh.com').categories.includes('link'), 'kategori link');

// --- keputusan per pesan: censor vs block ------------------------------------
mod.resetForTests();
let d = mod.moderateMessage({ uid: 11, content: 'halo semua', now: T0 });
ok(d.action === 'allow' && d.content === 'halo semua', 'pesan bersih lolos utuh');
d = mod.moderateMessage({ uid: 11, content: 'dasar anjing', now: T0 + 1000 });
ok(d.action === 'censor' && d.content === 'dasar ***' && d.strikes === 1,
  'kata kotor disensor *** + strike 1');
d = mod.moderateMessage({ uid: 12, content: 'wa 081234567890', now: T0 });
ok(d.action === 'censor' && d.content === 'wa ***' && d.strikes === 0,
  'no HP disensor tanpa strike');
d = mod.moderateMessage({ uid: 13, content: 'bokep di pornhub.com', now: T0 });
ok(d.action === 'block' && d.reason === 'porn-link' && d.content === '',
  'porn+link diblokir utuh');
d = mod.moderateMessage({ uid: 14, content: 'anjing bangsat goblok', now: T0 });
ok(d.action === 'block' && d.reason === 'excessive', 'didominasi kata terlarang diblokir');

// --- strike -> mute berjenjang -------------------------------------------------
mod.resetForTests();
mod.moderateMessage({ uid: 21, content: 'anjing', now: T0 });
mod.moderateMessage({ uid: 21, content: 'bangsat', now: T0 + 1000 });
d = mod.moderateMessage({ uid: 21, content: 'goblok', now: T0 + 2000 });
ok(d.muteUntil === T0 + 2000 + 5 * 60 * 1000, '3 strike -> mute 5 menit');
d = mod.moderateMessage({ uid: 21, content: 'halo bersih', now: T0 + 3000 });
ok(d.action === 'block' && d.reason === 'muted' && d.retryAfterMs > 0,
  'selama mute pesan bersih pun diblokir');
d = mod.moderateMessage({ uid: 21, content: 'halo lagi', now: T0 + 2000 + 5 * 60 * 1000 + 1 });
ok(d.action === 'allow', 'mute berakhir, chat jalan lagi');

// --- spam: rate limit + duplikat ----------------------------------------------
mod.resetForTests();
let blockedAt = 0;
for (let i = 0; i < 12; i++) {
  d = mod.moderateMessage({ uid: 31, content: 'pesan ' + i, now: T0 + i * 100 });
  if (d.action === 'block' && !blockedAt) blockedAt = i;
}
ok(blockedAt === 8, `rate limit memblokir pesan ke-9 dalam 10 dtk (di ${blockedAt})`);
mod.resetForTests();
mod.moderateMessage({ uid: 32, content: 'gas gas', now: T0 });
mod.moderateMessage({ uid: 32, content: 'gas gas', now: T0 + 5000 });
d = mod.moderateMessage({ uid: 32, content: 'gas gas', now: T0 + 10000 });
ok(d.action === 'block' && d.reason === 'spam-duplicate', 'duplikat ke-3 diblokir');
d = mod.moderateMessage({ uid: 33, content: 'rekrut squad', isRecruit: true, now: T0 });
mod.moderateMessage({ uid: 33, content: 'rekrut squad', isRecruit: true, now: T0 + 5000 });
d = mod.moderateMessage({ uid: 33, content: 'rekrut squad', isRecruit: true, now: T0 + 10000 });
ok(d.action === 'allow', 'posting rekrut sama tidak kena aturan duplikat');

// --- report: antrean prioritas, skor risiko, tindakan otomatis segera --------
mod.resetForTests();
let r = mod.report(41, 99, 1, 'dasar anjing', T0);
ok(r.accepted && r.reports === 1 && r.risk === 43 && r.priority === 'medium'
  && r.action === 'strike' && r.messageHidden,
  'report berbukti: skor risiko 43, prioritas medium, strike, pesan disembunyikan');
ok(mod.isMessageHidden(99, 'dasar anjing', T0)
  && mod.isMessageHidden(99, 'dasar ***', T0)
  && !mod.isMessageHidden(99, 'halo kawan', T0),
  'pesan terlapor tersembunyi (bentuk asli & tersensor ***)');
r = mod.report(41, 99, 1, 'lagi', T0 + 1000);
ok(!r.accepted && r.duplicate && r.reports === 1, 'report duplikat pelapor sama ditolak');
mod.report(42, 99, 1, 'anjing', T0 + 2000);
r = mod.report(43, 99, 1, 'anjing', T0 + 3000);
ok(r.reports === 3 && r.autoMuted && mod.isMuted(99, T0 + 3000),
  '3 pelapor berbeda berbukti -> auto-mute target');
ok(mod.isHidden(41, 99, 5, T0 + 3000), 'riwayat target auto-mute disembunyikan dari pelapor');
const queue = mod.pendingReports();
ok(queue.length === 3 && queue[0].risk >= queue[1].risk && queue[1].risk >= queue[2].risk
  && !JSON.stringify(queue).includes('anjing'),
  'antrean prioritas terurut risiko, tanpa isi pesan');
ok(!JSON.stringify(mod.stats(T0)).includes('anjing'), 'statistik tanpa isi laporan');

// Bukti kuat satu pelapor -> mute segera; sangat kuat berulang -> ban chat.
mod.resetForTests();
r = mod.report(41, 98, 1, 'bokep di pornhub.com', T0);
ok(r.risk >= 70 && r.priority === 'high' && r.action === 'mute' && r.autoMuted
  && mod.isMuted(98, T0), 'porn+link satu report -> auto-mute segera');
mod.resetForTests();
mod.report(41, 97, 1, 'bokep pornhub.com anjing', T0);
mod.report(42, 97, 1, 'bokep pornhub.com anjing', T0 + 1000);
r = mod.report(43, 97, 1, 'bokep pornhub.com anjing', T0 + 2000);
ok(r.risk >= 85 && r.priority === 'critical' && r.chatBanned
  && mod.chatBannedUntil(97, T0 + 2000) > T0 + 2000,
  'bukti sangat kuat + banyak pelapor -> ban chat sementara');
let bd = mod.moderateMessage({ uid: 97, content: 'halo bersih', now: T0 + 3000 });
ok(bd.action === 'block' && bd.reason === 'chat-banned',
  'selama ban chat, pesan bersih pun diblokir');

// Anti report palsu: laporan bersih sedikit orang tidak membungkam target.
mod.resetForTests();
r = mod.report(41, 96, 1, 'halo kawan', T0);
ok(r.accepted && r.risk < 40 && r.action === 'hide-message' && !mod.isMuted(96, T0),
  'satu report tanpa bukti: antrean low, tanpa mute');
mod.report(42, 96, 1, 'halo kawan', T0 + 1000);
r = mod.report(43, 96, 1, 'halo kawan', T0 + 2000);
ok(!r.autoMuted && !mod.isMuted(96, T0 + 2000),
  '3 report bersih tidak memicu mute (anti report palsu/brigading)');
mod.resetForTests();
for (let i = 0; i < 5; i++) mod.report(41, 90 + i, 1, 'halo', T0 + i * 1000);
r = mod.report(41, 95, 1, 'bokep pornhub.com', T0 + 10000);
ok(r.risk < 70 && !r.autoMuted,
  'pelapor sering tanpa bukti: bobot turun, tidak bisa mute sendirian');
mod.resetForTests();
for (let i = 0; i < 10; i++) mod.report(41, 80 + i, 1, 'anjing', T0 + i * 1000);
r = mod.report(41, 70, 1, 'anjing', T0 + 20000);
ok(!r.accepted && r.rateLimited, 'banjir report dibatasi per pelapor');

// --- block / mute pribadi / perintah ----------------------------------------------
mod.resetForTests();
ok(mod.handleCommand(51, 'halo biasa', T0) === null, 'bukan perintah -> null');
let cmd = mod.handleCommand(51, '/block 52', T0);
ok(cmd.handled && cmd.ok && mod.isBlocked(51, 52), '/block bekerja');
ok(mod.isHidden(51, 52, 5) && mod.isHidden(51, 52, 2) && mod.isHidden(51, 52, 0),
  'block menyembunyikan dunia+DM+grup dari pemblokir');
ok(!mod.isHidden(52, 51, 5) && !mod.isHidden(52, 52, 5),
  'block tidak menyembunyikan arah sebaliknya / pesan sendiri');
cmd = mod.handleCommand(51, '/unblock 52', T0);
ok(cmd.ok && !mod.isHidden(51, 52, 5), '/unblock membuka lagi');
cmd = mod.handleCommand(51, '/mute 53', T0);
ok(cmd.ok && mod.isHidden(51, 53, 5) && !mod.isHidden(51, 53, 2),
  '/mute pribadi menyembunyikan dunia, DM tetap lewat');
cmd = mod.handleCommand(51, '/unmute 53', T0);
ok(cmd.ok && !mod.isHidden(51, 53, 5), '/unmute membuka lagi');
cmd = mod.handleCommand(51, '/report 54 dia spam', T0);
ok(cmd.handled && cmd.ok && cmd.reports === 1, '/report tercatat');
cmd = mod.handleCommand(51, '/block 51', T0);
ok(cmd.action === 'invalid', 'block diri sendiri tidak valid');

// --- mute global manual + matikan total ---------------------------------------------
mod.resetForTests();
mod.muteUser(61, 60000, T0);
ok(mod.isMuted(61, T0 + 1000) && !mod.isMuted(61, T0 + 61000), 'muteUser berjangka');
d = mod.moderateMessage({ uid: 62, content: 'anjing', now: T0, env: { FF22_CHAT_MOD: '0' } });
ok(d.action === 'allow' && d.content === 'anjing', 'FF22_CHAT_MOD=0 mematikan moderasi');

console.log(`chat-moderation.test.js: ALL PASS (${passed} assertions)`);

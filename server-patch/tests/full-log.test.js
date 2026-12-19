'use strict';

/**
 * Tes full log overlay (mandiri, tanpa pohon server / dependensi):
 *
 *   node tests/full-log.test.js
 *
 * Memeriksa format baris (timestamp seq elapsed level component event),
 * redaksi token/secret/password/nonce/signature/private/JWT (objek, string,
 * Bearer, query URL), rotasi berkas, path samping LOG_FILE, jembatan
 * console -> logger, dan requestLogger dengan req/res tiruan.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-full-log-test-'));
const logFile = path.join(tmpDir, 'main.log');
process.env.LOG_FILE = logFile;
delete process.env.FF22_FULL_LOG_FILE;
process.env.FF22_HEARTBEAT_MS = '50';

const fullLog = require('../src/fullLog');
const logger = require('../src/logger');
const applyRequestLogger = require('../src/middleware/requestLogger');

// Path: tanpa FF22_FULL_LOG_FILE, berkas penuh di samping LOG_FILE.
const fullPath = path.join(tmpDir, 'ff22-full.log');
assert.strictEqual(fullLog.filePath, fullPath, 'full log di samping LOG_FILE');
assert.strictEqual(
  fullLog.resolveFullLogFile({ FF22_FULL_LOG_FILE: '/x/y.log', LOG_FILE: '/a/b.log' }),
  '/x/y.log',
  'FF22_FULL_LOG_FILE menang'
);
assert.strictEqual(fullLog.resolveFullLogFile({}), null, 'tanpa env: tanpa berkas');

// Format + seq + elapsed.
const line1 = fullLog.info('http', 'http.finish', { method: 'POST', status: 200 });
const line2 = logger.info('[router] current request endpoint=MajorLogin');
const re = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2} #(\d{6}) \+\d{7}ms (INFO |WARN |ERROR|DEBUG) \[([^\]]{12})\] (\S+)( .*)?$/;
const m1 = re.exec(line1);
const m2 = re.exec(line2);
assert(m1, `format baris 1: ${line1}`);
assert(m2, `format baris 2: ${line2}`);
assert.strictEqual(m1[3].trim(), 'http');
assert.strictEqual(m1[4], 'http.finish');
assert(line1.includes('method=POST') && line1.includes('status=200'));
assert.strictEqual(m2[3].trim(), 'router', 'awalan [komponen] diurai');
assert.strictEqual(Number(m2[1]), Number(m1[1]) + 1, 'seq naik satu-satu');

// Redaksi objek bersarang + string + JWT + Bearer + query.
const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart';
fullLog.info('test', 'redaction.check', {
  login_token: 'tok-abc',
  nested: { password: 'pw-abc', nonce: 'n-abc', signature: 'sig-abc', privateKey: 'pk-abc', ok: 'tampil' },
  note: `Bearer tok-xyz jwt=${jwt} url=/x?access_token=q-abc&ok=1 secret: s-abc`
});
console.log('[connect] console ikut tercatat token=console-abc'); // jembatan console
logger.error('[test] gagal', new Error(`boom password=err-abc ${jwt}`));

const written = fs.readFileSync(fullPath, 'utf8');
for (const secret of ['tok-abc', 'pw-abc', 'n-abc', 'sig-abc', 'pk-abc', 'tok-xyz', 'q-abc', 's-abc', 'console-abc', 'err-abc', jwt]) {
  assert(!written.includes(secret), `rahasia bocor ke full log: ${secret}`);
}
assert(written.includes('<redacted>'), 'penanda redaksi ada');
assert(written.includes('tampil'), 'field aman tetap tampil');
assert(written.includes('[console     ]'), 'console tersambung ke logger');
assert(fs.readFileSync(logFile, 'utf8').includes('current request'), 'LOG_FILE ikut tertulis');

// requestLogger: req/res tiruan, body terdekode teredaksi.
let middleware;
applyRequestLogger({ use: (fn) => { middleware = fn; } });
function fakeHttp(endpointName, url, statusCode, decoded) {
  const req = {
    method: 'POST', originalUrl: url,
    headers: { 'user-agent': 'test' },
    socket: { remoteAddress: '127.0.0.1' },
    endpointName, reqTypeName: 'Req',
    decodedRequest: decoded, decodedResponse: { uid: 10000001 }
  };
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.writableFinished = true;
  middleware(req, res, () => {});
  res.emit('finish');
}
// Sukses rutin non-login: satu baris ringkasan, tanpa http.start/finish
// dan tanpa isi req/res (noise dipotong).
const finishBefore = fs.readFileSync(fullPath, 'utf8').split('http.finish').length;
fakeHttp('GetActivityDesc', '/GetActivityDesc?token=url-abc', 200,
  { open_id: 'guest-rutin', login_token: 'req-abc' });
let afterHttp = fs.readFileSync(fullPath, 'utf8');
assert(!afterHttp.includes('http.start'), 'http.start mati tanpa FF22_HTTP_DEBUG');
assert.strictEqual(afterHttp.split('http.finish').length, finishBefore,
  'sukses rutin tanpa http.finish baru');
assert(!afterHttp.includes('guest-rutin'), 'isi req rutin tidak dicatat');
assert(afterHttp.includes('/GetActivityDesc'), 'baris ringkasan HTTP tetap ada');
// Login penting + error: rincian http.finish tetap, tetap teredaksi.
fakeHttp('MajorLogin', '/MajorLogin?token=url-abc', 200,
  { open_id: 'guest1', login_token: 'req-abc' });
fakeHttp('GetActivityDesc', '/GetActivityDesc', 500,
  { open_id: 'guest-error', password: 'res-abc' });
afterHttp = fs.readFileSync(fullPath, 'utf8');
assert(afterHttp.includes('http.finish'), 'login/error tetap http.finish');
assert(afterHttp.includes('guest1') && afterHttp.includes('guest-error'),
  'rincian login + error tetap tercatat');
assert(afterHttp.includes('10000001'));
for (const secret of ['url-abc', 'req-abc', 'res-abc']) {
  assert(!afterHttp.includes(secret), `rahasia HTTP bocor: ${secret}`);
}

// _start: heartbeat + peristiwa proses (server sungguhan di port acak).
const { startServer } = require('../src/servers/_start');
const server = startServer((rq, rs) => rs.end('ok'), 0, 'test-server');

setTimeout(() => {
  const all = fs.readFileSync(fullPath, 'utf8');
  assert(all.includes('process.start'), 'process.start tercatat');
  assert(all.includes('process.heartbeat'), 'heartbeat tercatat');
  assert(all.includes('server.listening'), 'server.listening tercatat');
  assert(/rssMB=/.test(all) && /uptimeSec=/.test(all), 'field memori/uptime ada');

  // Rotasi: batas kecil memutar berkas lama ke .1/.2 dan membuang sisanya.
  const rotPath = path.join(tmpDir, 'rot.log');
  fullLog.configure({ file: rotPath, maxBytes: 400, maxFiles: 2 });
  for (let i = 0; i < 30; i += 1) fullLog.info('test', 'rotation.fill', { i, pad: 'x'.repeat(40) });
  assert(fs.existsSync(rotPath) && fs.existsSync(`${rotPath}.1`), 'rotasi .1 ada');
  assert(fs.statSync(rotPath).size <= 400 + 200, 'berkas aktif tetap kecil');
  assert(!fs.existsSync(`${rotPath}.3`), 'rotasi dibatasi maxFiles');

  server.close(() => {
    process.stdout.write('full-log.test.js: OK\n');
  });
}, 180);

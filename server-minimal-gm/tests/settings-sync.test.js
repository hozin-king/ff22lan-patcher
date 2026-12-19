// Tes Settings Sync: rakit pohon server asli + overlay di tmp,
// proses anak per "perangkat" (data dir + state akun sendiri,
// uid sama) melawan fake cloud kontrak /v1/settings/* + auth
// Ed25519. Upload di perangkat A -> Download di B pulih persis;
// ubah di A -> B ambil versi baru; offline Download dari lokal.
// Jalankan: node server-minimal-gm/tests/settings-sync.test.js
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const http = require('http'), crypto = require('crypto');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const ORIG = path.join(os.homedir(), 'workspace/ff22lan-analysis/server-unpacked');
const OVERLAY = path.join(ROOT, 'server-minimal-gm/src');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };

const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-settings-'));
fs.cpSync(ORIG, tree, { recursive: true,
  filter: (s) => !s.includes('node_modules') && !s.endsWith('.bak') });
fs.symlinkSync(path.join(ORIG, 'node_modules'), path.join(tree, 'node_modules'), 'dir');
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walk(path.join(dir, e.name), r);
    else {
      const dest = path.join(tree, 'src', r);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(OVERLAY, r), dest);
    }
  }
})(OVERLAY, '');

// --- fake cloud ---------------------------------------------------------------
const cloud = { challenges: new Map(), sessions: new Map(), settings: new Map() };
const cloudServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch (_) { body = {}; }
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (status, obj) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const p = url.pathname;
    if (p === '/v1/auth/challenge') {
      const nonce = crypto.randomBytes(32).toString('hex');
      cloud.challenges.set(nonce, { ...body, used: false });
      return send(200, { ok: true, nonce, expires_in_ms: 300000,
        sign: 'ff22-social-v1\n' + nonce + '\n' + body.profile_id + '\n' + body.uid });
    }
    if (p === '/v1/auth/verify') {
      const ch = cloud.challenges.get(body.nonce);
      if (!ch || ch.used) return send(403, { ok: false });
      let verified = false;
      try {
        const key = crypto.createPublicKey({
          key: Buffer.from(ch.public_key, 'base64'), format: 'der', type: 'spki' });
        verified = crypto.verify(null, Buffer.from(
          'ff22-social-v1\n' + body.nonce + '\n' + body.profile_id + '\n' + body.uid,
          'utf8'), key, Buffer.from(body.signature || '', 'base64'));
      } catch (_) { verified = false; }
      if (!verified) return send(403, { ok: false });
      ch.used = true;
      const token = crypto.randomBytes(32).toString('hex');
      cloud.sessions.set(token, { uid: body.uid });
      return send(200, { ok: true, token, expires_in_ms: 3600000 });
    }
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const session = auth && cloud.sessions.get(auth[1]);
    if (!session) return send(401, { ok: false });
    if (p === '/v1/profile') return send(200, { ok: true });
    if (p === '/v1/settings/upload' && req.method === 'POST') {
      cloud.settings.set(session.uid, body.settings);
      return send(200, { ok: true });
    }
    if (p === '/v1/settings/download' && req.method === 'GET') {
      const s = cloud.settings.get(session.uid) || null;
      return send(200, { ok: true, settings: s });
    }
    return send(404, { ok: false });
  });
});

// --- driver anak ---------------------------------------------------------------
const driverPath = path.join(tree, 'settings-driver.js');
fs.writeFileSync(driverPath, `
'use strict';
const readline = require('readline');
const account = JSON.parse(process.argv[2]);
const eps = new Map(require('./src/handlers/ZSettingsSync').endpoints
  .map((e) => [e.endpoint, e.handler]));
const ctx = { account, logger: { info() {}, warn() {} }, savePlayer() {} };
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let out;
  try {
    const cmd = JSON.parse(line);
    if (cmd.op === 'upload') {
      out = await eps.get('QueryOrUploadSettingsInfo')({
        settings: cmd.data_b64 ? Buffer.from(cmd.data_b64, 'base64') : Buffer.alloc(0),
        version: cmd.version || '', transfer_status: 0
      }, ctx);
    } else if (cmd.op === 'download') {
      const r = await eps.get('QueryOrDownloadSettingsInfo')(
        { version: cmd.version || '', transfer_status: 0 }, ctx);
      out = { transfer_status: r.transfer_status, version: r.version,
        is_compressed: r.is_compressed,
        data_b64: r.settings ? Buffer.from(r.settings).toString('base64') : '' };
    } else if (cmd.op === 'proto') {
      const { lookup } = require('./src/protocol/protos');
      const T = lookup('CSPlayerSettingsRes');
      const msg = { settings: Buffer.from(cmd.data_b64, 'base64'),
        version: 'vX', transfer_status: 3, is_compressed: false };
      const back = T.toObject(T.decode(T.encode(T.fromObject(msg)).finish()),
        { bytes: Buffer });
      out = { data_b64: Buffer.from(back.settings).toString('base64'),
        version: back.version, transfer_status: back.transfer_status };
    } else if (cmd.op === 'state') {
      out = { settings_sync: account.settings_sync || null };
    }
  } catch (e) { out = { error: String(e && e.message || e) }; }
  process.stdout.write('@@SET@@' + JSON.stringify(out || {}) + '\\n');
});
`);
function startChild(dataDir, cloudUrl) {
  fs.mkdirSync(dataDir, { recursive: true });
  const account = { uid: 1001, nickname: 'Kas', level: 40, region: 'ID', clan: { id: 0 } };
  const child = spawn(process.execPath, [driverPath, JSON.stringify(account)],
    { cwd: tree, env: { ...process.env, FF22_DATA_DIR: dataDir,
        FF22_SOCIAL_CLOUD_URL: cloudUrl, FF22_SOCIAL_CLOUD_TIMEOUT_MS: '2000' },
      stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const waiters = [];
  child.stdout.on('data', (d) => {
    buf += d;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      const at = line.indexOf('@@SET@@');
      if (at === -1) continue;
      const w = waiters.shift();
      if (w) w(JSON.parse(line.slice(at + 7)));
    }
  });
  child.call = (cmd) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), 15000);
    waiters.push((v) => { clearTimeout(timer); resolve(v); });
    child.stdin.write(JSON.stringify(cmd) + '\n');
  });
  return child;
}

(async () => {
  await new Promise((r) => cloudServer.listen(0, '127.0.0.1', r));
  const port = cloudServer.address().port;
  const cloudUrl = `http://127.0.0.1:${port}`;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-settings-data-'));
  const A = startChild(path.join(base, 'a'), cloudUrl);
  const B = startChild(path.join(base, 'b'), cloudUrl);
  const payload1 = Buffer.from(JSON.stringify(
    { sensitivity: 87, hud: 'custom-3', fire_button: 62 })).toString('base64');
  const payload2 = Buffer.from(JSON.stringify(
    { sensitivity: 120, hud: 'custom-5', fire_button: 70 })).toString('base64');
  try {
    // Check sebelum ada simpanan: NOTFOUNDBYACCOUNT.
    let r = await B.call({ op: 'download', version: 'v1' });
    ok(r.transfer_status === 1 && !r.data_b64,
      `download kosong status=1 (${r.transfer_status})`);
    // Upload dari A.
    r = await A.call({ op: 'upload', data_b64: payload1, version: 'v1' });
    ok(r.transfer_status === 3, `upload A status=3 (${r.transfer_status})`);
    ok(cloud.settings.get(1001)
      && cloud.settings.get(1001).data_b64 === payload1,
      'cloud menyimpan settings uid dari sesi');
    // Download di B (state akun kosong): pulih persis.
    r = await B.call({ op: 'download', version: '' });
    ok(r.data_b64 === payload1 && r.version === 'v1'
      && r.transfer_status === 2,
      `download B pulih persis version=${r.version} status=${r.transfer_status}`);
    const stateB = await B.call({ op: 'state' });
    ok(stateB.settings_sync && stateB.settings_sync.data_b64 === payload1,
      'state akun B terisi hasil download');
    // Check versi sama: FOUNDSAMEVERSION.
    r = await B.call({ op: 'upload', data_b64: '', version: 'v1' });
    ok(r.transfer_status === 3, `check upload versi sama status=3 (${r.transfer_status})`);
    // Ubah di A, B ambil versi baru.
    await A.call({ op: 'upload', data_b64: payload2, version: 'v2' });
    r = await B.call({ op: 'download', version: 'v1' });
    ok(r.data_b64 === payload2 && r.version === 'v2'
      && r.transfer_status === 2,
      `download B versi baru pulih version=${r.version}`);
    // Proto roundtrip CSPlayerSettingsRes.
    r = await B.call({ op: 'proto', data_b64: payload2 });
    ok(r.data_b64 === payload2 && r.transfer_status === 3,
      'proto CSPlayerSettingsRes roundtrip bytes utuh');
    A.kill(); B.kill();

    // Offline: download dari simpanan lokal proses baru.
    await new Promise((res) => cloudServer.close(res));
    const B2 = startChild(path.join(base, 'b'), cloudUrl);
    // State akun proses baru kosong; simpanan lokal ada di akun,
    // bukan file — jadi offline di sini menguji antrean upload:
    r = await B2.call({ op: 'upload', data_b64: payload1, version: 'v3' });
    ok(r.transfer_status === 3, 'offline upload diterima lokal+antre');
    r = await B2.call({ op: 'download', version: 'v3' });
    ok(r.data_b64 === payload1 && r.transfer_status === 3,
      'offline download dari simpanan lokal akun');
    B2.kill();
    // Cloud hidup lagi: antrean terkirim saat operasi berikutnya.
    await new Promise((res) => cloudServer.listen(port, '127.0.0.1', res));
    const B3 = startChild(path.join(base, 'b'), cloudUrl);
    await B3.call({ op: 'download', version: '' });
    ok(cloud.settings.get(1001).version === 'v3'
      && cloud.settings.get(1001).data_b64 === payload1,
      'antrean offline terkirim ke cloud');
    B3.kill();
  } finally {
    try { A.kill(); } catch (_) {}
    try { B.kill(); } catch (_) {}
    cloudServer.close();
  }
  console.log(fail ? `GAGAL ${fail}` : 'SEMUA LULUS');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });

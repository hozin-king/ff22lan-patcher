// Simulasi offline v2.34: pohon server LAMA (berkas basi ala v2.31)
// ditimpa overlay, diverifikasi hash, state/profil utuh, handler
// splash/activity/login-desc jawab lokal cepat tanpa URL internet,
// kode lama terhapus, BR Ranked antre lokal. Jalankan:
//   node server-minimal-gm/tests/offline-sim.test.js
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os');
const ROOT = path.join(__dirname, '..', '..');
const ORIG = path.join(os.homedir(), 'workspace/ff22lan-analysis/server-unpacked');
const OVERLAY = path.join(ROOT, 'server-minimal-gm/src');
const DEST = ['src/events/index.js','src/routes/eventsWeb.js','src/tcp/matchmaker.js',
  'src/tcp/handlers/MatchmakingStart.js','src/handlers/LoginGetSplash.js',
  'src/handlers/LoginGetDesc.js','src/handlers/GetActivityDesc.js','src/utils/address.js','src/utils/eventLog.js','src/handlers/GetAgoraToken.js','src/utils/socialCloud.js'];
let fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// 1) Rakit pohon lama: salin server asli (tanpa node_modules), tanam
//    berkas overlay BASI + state/profil penanda.
const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-old-tree-'));
fs.cpSync(ORIG, tree, { recursive: true, filter: (s) => !s.includes('node_modules') && !s.endsWith('.bak') });
fs.symlinkSync(path.join(ORIG, 'node_modules'), path.join(tree, 'node_modules'), 'dir');
for (const rel of DEST) fs.writeFileSync(path.join(tree, rel), '// BASI v2.31 jangan dipakai\n');
fs.mkdirSync(path.join(tree, 'data'), { recursive: true });
fs.writeFileSync(path.join(tree, 'data/state-penanda.txt'), 'profil-utuh');
const versionBefore = sha(fs.readFileSync(path.join(tree, 'src/routes/version.js')));

// 2) Terapkan overlay persis pola GmOverlay: tulis atomik + verifikasi hash + log.
const marker = ['version=2.37.0'];
for (const rel of DEST) {
  const wanted = fs.readFileSync(path.join(OVERLAY, rel.replace(/^src\//, '')));
  const dest = path.join(tree, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest + '.gm-tmp', wanted); fs.renameSync(dest + '.gm-tmp', dest);
  const onDisk = fs.readFileSync(dest);
  ok(sha(onDisk) === sha(wanted), `overlay menimpa pohon lama terverifikasi: ${rel} sha256=${sha(wanted).slice(0,12)}…`);
  marker.push(`${rel}=${wanted.length}|${sha(wanted)}`);
}
fs.writeFileSync(path.join(tree, '.ff22minimal-gm-overlay.txt'), marker.join('\n') + '\n');
ok(fs.readFileSync(path.join(tree, 'data/state-penanda.txt'), 'utf8') === 'profil-utuh', 'state/profil utuh');
ok(sha(fs.readFileSync(path.join(tree, 'src/routes/version.js'))) === versionBefore, 'version.js asli tidak diganggu (download online utuh)');

// 3) Handler offline: tanpa URL eksternal, cepat.
process.env.FF22_LAN = '1'; process.env.FF22_EMBEDDED = '1';
process.env.DB_FILE = path.join(tree, 'data/test.db'); process.env.FF22_DATA_DIR = path.join(tree, 'data'); process.env.MATCH_PUBLIC_HOST = '127.0.0.1';
const ctx = { account: { uid: 12345, nickname: 'Kas' }, logger: { info() {}, warn() {}, error() {} },
  req: { headers: { host: '127.0.0.1:3002' }, socket: { localAddress: '127.0.0.1' } } };
const ext = (o) => JSON.stringify(o).match(/https?:\/\/(?!127\.0\.0\.1|192\.168\.)[^\s"']+/g) || [];
(async () => {
  for (const name of ['LoginGetSplash', 'LoginGetDesc', 'GetActivityDesc']) {
    const h = require(path.join(tree, 'src/handlers', name + '.js'));
    const t0 = Date.now(); const res = await h.handler({}, ctx); const ms = Date.now() - t0;
    const bad = ext(res);
    ok(bad.length === 0, `${name} tanpa URL internet (${ms}ms)${bad.length ? ' sisa: ' + bad.slice(0,3) : ''}`);
    ok(ms < 1000, `${name} jawab cepat lokal ${ms}ms < 1000ms`);
  }
  const { getLocalIp } = require(path.join(tree, 'src/utils/address.js'));
  const t0 = Date.now(); const ip = await getLocalIp();
  ok(Date.now() - t0 < 1000 && !!ip, `getLocalIp anti-hang: ${ip} dalam ${Date.now()-t0}ms`);

  // 4) Kode lama terhapus dari overlay events + portal + splash.
  const ev = fs.readFileSync(path.join(tree, 'src/events/index.js'), 'utf8');
  const web = fs.readFileSync(path.join(tree, 'src/routes/eventsWeb.js'), 'utf8');
  const splash = fs.readFileSync(path.join(tree, 'src/handlers/LoginGetSplash.js'), 'utf8');
  ok(!/GMMAXALL|gmmaxall|GM Max/.test(ev + web + splash), 'handler/portal/label kode lama terhapus');
  ok(web.includes("'/unlock-all'") && web.includes("'/redeem'"), 'portal redeem lain tetap');

  // 5) BR Ranked: keputusan antre lokal + alamat per-klien.
  const mmSrc = fs.readFileSync(path.join(tree, 'src/tcp/matchmaker.js'), 'utf8');
  ok(mmSrc.includes('advertiseHost') && mmSrc.includes('entryAddr'), 'matchmaker alamat matchserver per-klien (host 127/guest LAN)');
  const startSrc = fs.readFileSync(path.join(tree, 'src/tcp/handlers/MatchmakingStart.js'), 'utf8');
  ok(startSrc.includes('ctx.localAddress'), 'MatchmakingStart meneruskan localAddress socket');
  // 6) Log kejadian: file lokal, ringkas, sensor token, mic allowlist.
  const elog = require(path.join(tree, 'src/utils/eventLog.js'));
  ok(elog.logEvent('mic', 'on', { uid: 1, token: 'rahasia-xyz' }), 'log mic on diterima');
  ok(!elog.logEvent('mic', 'rekam-suara', {}), 'log mic di luar allowlist ditolak');
  ok(elog.logEvent('network', 'offline', { jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJhIjoxfQ.signaturepart' }), 'log network diterima');
  await elog.flush();
  const raw = fs.readFileSync(path.join(tree, 'data/event-log.jsonl'), 'utf8');
  ok(!raw.includes('rahasia-xyz') && !raw.includes('eyJhbGci'), 'token/JWT disensor di file log');
  const s = elog.summary(500);
  ok(s.total >= 4 && s.counts['login:splash'] >= 1 && s.counts['mic:on'] === 1,
     `ringkas log: total=${s.total} counts=${JSON.stringify(s.counts)}`);
  const webSrc = fs.readFileSync(path.join(tree, 'src/routes/eventsWeb.js'), 'utf8');
  ok(webSrc.includes("'/event-log'") && webSrc.includes('isLocalReq'), 'halaman /events/event-log lokal saja');

  console.log(fail ? `\n${fail} GAGAL` : '\nSEMUA LULUS (simulasi offline lokal, belum bukti perangkat)');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });

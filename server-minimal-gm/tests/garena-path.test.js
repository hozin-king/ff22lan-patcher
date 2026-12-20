// Jalur internet Garena: probe CDN asli tidak memblokir match dan
// membedakan online/offline; alamat match tetap host lokal.
// Jalankan: node server-minimal-gm/tests/garena-path.test.js
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const ROOT = path.join(__dirname, '..', '..');
const ORIG = path.join(os.homedir(), 'workspace/ff22lan-analysis/server-unpacked');
const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-garena-'));
fs.cpSync(ORIG, tree, { recursive: true, filter: (s) => !s.includes('node_modules') && !s.endsWith('.bak') });
fs.symlinkSync(path.join(ORIG, 'node_modules'), path.join(tree, 'node_modules'), 'dir');
fs.cpSync(path.join(ROOT, 'server-minimal-gm/src'), path.join(tree, 'src'),
  { recursive: true });
process.env.FF22_LAN = '1';
process.env.DB_FILE = path.join(tree, 'data/test.db');
process.env.FF22_DATA_DIR = path.join(tree, 'data');
process.env.MATCH_PUBLIC_HOST = '127.0.0.1';
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
(async () => {
  const mm = require(path.join(tree, 'src/tcp/matchmaker.js'));
  ok(mm.GARENA_CDN_URL === 'https://dl.cdn.freefiremobile.com/live/ABHotUpdates/',
    'CDN bawaan = CDN asli Garena');
  const srv = http.createServer((req, res) => { res.writeHead(403); res.end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  ok(await mm.probeGarenaCdn(`http://127.0.0.1:${port}/live/ABHotUpdates/`) === true,
    'CDN menjawab (403 pun) = online');
  srv.close();
  ok(await mm.probeGarenaCdn(`http://127.0.0.1:${port}/live/ABHotUpdates/`) === false,
    'CDN tidak terjangkau = offline, tidak throw');
  ok(mm.staticAddr().startsWith('127.0.0.1:'),
    'alamat match tetap host lokal: ' + mm.staticAddr());
  console.log(fail ? 'GARENA-PATH TEST FAIL' : 'GARENA-PATH TEST ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

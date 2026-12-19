// Tes runtime BR Ranked host lokal + voice open mic/relay LAN.
// Rakit pohon server asli + overlay varian ini di tmp; proses anak
// per mode internet (FF22_INTERNET=online|offline):
//  - MatchmakingStart BR Ranked (game_mode 1, match_mode 2) antre
//    cepat + log mode online/offline-host-lokal, tidak menunggu
//    internet, host server bawaan lokal/LAN (bukan match publik).
//  - GetAgoraToken (CSGetAgoraTokenReq channel_name ->
//    CSGetAgoraTokenRes token) menerbitkan token scope tim,
//    open mic + speaker default aktif, encode proto asli.
//  - Relay LAN: frame suara A diteruskan ke rekan tim B,
//    tidak ke musuh/luar tim C; mic mute A membuang frame,
//    speaker mute B tidak menerima; token rusak ditolak.
// Batas jujur: relay terbukti tingkat frame server; klien 1.70
// jalur suaranya Agora SDK, suara perangkat butuh token Agora
// operator (FF22_AGORA_TOKEN) atau klien pengirim frame relay.
// Jalankan: node tests/ranked-voice.test.js
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');
const VARIANT = path.basename(path.join(__dirname, '..'));
const ORIG = path.join(os.homedir(), 'workspace/ff22lan-analysis/server-unpacked');
const OVERLAY = path.join(__dirname, '..', 'src');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };

const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-rankedvoice-'));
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

const driverPath = path.join(tree, 'rankedvoice-driver.js');
fs.writeFileSync(driverPath, `
'use strict';
const sc = require('./src/utils/socialCloud');
const mmStart = require('./src/tcp/handlers/MatchmakingStart').handler;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function agoraHandler() {
  try {
    const m = require('./src/handlers/GetAgoraToken');
    if (m && m.handler && m.reqType === 'CSGetAgoraTokenReq') return m;
  } catch (_) {}
  const eps = require('./src/handlers/ProfileSocial').endpoints || [];
  return eps.find((e) => e.endpoint === 'GetAgoraToken');
}
(async () => {
  const out = {};
  // --- BR Ranked antrean ---
  const logs = [];
  const ctx = { account: { uid: 1001, nickname: 'Kas', selected_items: {} },
    localAddress: '127.0.0.1',
    logger: { info: (m) => logs.push(String(m)), warn() {}, error() {} } };
  const t0 = Date.now();
  const res = await mmStart({ game_mode: 1, match_mode: 2,
    map_ids: [1], available_maps: [1] }, ctx);
  out.ranked = { ms: Date.now() - t0, avg_wait: res.avg_wait_time_sec,
    match_mode: res.match_mode, logs,
    internet: sc.internetState() };
  // --- token voice + handler GetAgoraToken ---
  const team = [1001, 1002];
  const a = await sc.issueVoiceToken({ uid: 1001 }, 'tim-kas', { teamUids: team });
  const b = await sc.issueVoiceToken({ uid: 1002 }, 'tim-kas', { teamUids: team });
  const c = await sc.issueVoiceToken({ uid: 2001 }, 'tim-musuh',
    { teamUids: [2001, 2002] });
  out.voice = { mode: a.mode, mic: a.mic, speaker: a.speaker,
    team: a.team, relayPort: a.relayPort,
    verify: !!sc.verifyVoiceToken(a.token),
    tamper: !!sc.verifyVoiceToken(a.token.slice(0, -2) + 'xx') };
  const h = agoraHandler();
  const hres = await h.handler({ channel_name: 'tim-kas' },
    { account: { uid: 1001, nickname: 'Kas' },
      logger: { info() {}, warn() {} } });
  const { lookup } = require('./src/protocol/protos');
  const T = lookup('CSGetAgoraTokenRes');
  const bytes = T.encode(T.fromObject(hres)).finish();
  const back = T.toObject(T.decode(bytes), { defaults: true });
  out.handler = { reqType: h.reqType, resType: h.resType,
    tokenLen: (hres.token || '').length,
    protoTokenLen: (back.token || '').length };
  // --- relay frame suara scope tim ---
  // Sandbox tes melarang kirim UDP (EPERM terbukti), jadi frame
  // dijalankan lewat relayVoiceFrame asli dengan socket penangkap
  // kiriman per peer; bind UDP relay sendiri tetap dinyalakan
  // issueVoiceToken (di host/LAN asli UDP adalah jalur match).
  const inbox = new Map(); // port -> [buf]
  const fakeSock = { send(buf, port) {
    if (!inbox.has(port)) inbox.set(port, []);
    inbox.get(port).push(buf);
  } };
  const peerPort = { A: 5001, B: 5002, C: 5003 };
  const deliver = (who, token, payload) => sc.relayVoiceFrame(
    sc.encodeVoiceFrame(token, payload),
    { address: '127.0.0.1', port: peerPort[who] }, fakeSock);
  deliver('B', b.token, ''); deliver('C', c.token, ''); deliver('A', a.token, '');
  deliver('A', a.token, 'halo-tim');
  const gotB = () => inbox.get(peerPort.B) || [];
  const gotC = () => inbox.get(peerPort.C) || [];
  out.relay1 = {
    b: gotB().map((buf) => ({ from: buf.readUInt32BE(4),
      audio: buf.slice(8).toString() })),
    c: gotC().length };
  // mic mute A: frame dibuang
  sc.setMicMuted({ uid: 1001 }, true);
  deliver('A', a.token, 'mute-tidak-terdengar');
  out.relayMicMute = { b: gotB().length };
  // speaker mute B: tidak menerima
  sc.setMicMuted({ uid: 1001 }, false);
  sc.setSpeakerMuted({ uid: 1002 }, true);
  deliver('A', a.token, 'speaker-mute');
  out.relaySpeakerMute = { b: gotB().length };
  // buka lagi: diterima
  sc.setSpeakerMuted({ uid: 1002 }, false);
  deliver('A', a.token, 'lagi');
  out.relay2 = { b: gotB().length,
    last: gotB().length ? gotB()[gotB().length - 1].slice(8).toString() : '',
    c: gotC().length };
  sc.stopVoiceRelay();
  process.stdout.write('@@RV@@' + JSON.stringify(out) + '\\n');
  process.exit(0);
})().catch((e) => { console.error('DRIVER ERROR', e); process.exit(1); });
`);
function runChild(internet, voicePort) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-rv-data-'));
  const env = { ...process.env, FF22_DATA_DIR: dataDir,
    FF22_EMBEDDED: '1', DB_FILE: path.join(dataDir, 'test.db'),
    FF22_INTERNET: internet, FF22_VOICE_UDP_PORT: String(voicePort),
    FF22_SOCIAL_CLOUD_URL: 'off' };
  delete env.FF22_AGORA_TOKEN; delete env.DATABASE_URL; delete env.DB_URL;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [driverPath],
      { cwd: tree, env, stdio: ['ignore', 'pipe', 'inherit'] });
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error('timeout')); }, 30000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      const line = buf.split('\n').find((l) => l.startsWith('@@RV@@'));
      if (!line) return reject(new Error('driver gagal code=' + code + ' out=' + buf.slice(-500)));
      resolve(JSON.parse(line.slice(6)));
    });
  });
}
(async () => {
  for (const [internet, port] of [['online', 21021], ['offline', 21022]]) {
    const r = await runChild(internet, port);
    ok(r.ranked.match_mode === 2 && r.ranked.avg_wait > 0 && r.ranked.ms < 5000,
      `${internet}: BR Ranked antre cepat ${r.ranked.ms}ms avg_wait=${r.ranked.avg_wait}`);
    ok(r.ranked.logs.some((l) => l.includes(`mode=${internet}-host-lokal`)
        && l.includes('tidak menunggu internet')),
      `${internet}: log mode ranked host lokal (${r.ranked.logs.find((l) => l.includes('br-ranked')) || 'tidak ada'})`);
    ok(r.voice.mode === 'relay-lan' && r.voice.mic === true
      && r.voice.speaker === true && r.voice.verify && !r.voice.tamper,
      `${internet}: token voice scope tim open mic+speaker default, tanda tangan sah`);
    ok(r.handler.reqType === 'CSGetAgoraTokenReq'
      && r.handler.resType === 'CSGetAgoraTokenRes'
      && r.handler.tokenLen > 10 && r.handler.protoTokenLen === r.handler.tokenLen,
      `${internet}: GetAgoraToken tipe proto asli + token ter-encode (${r.handler.tokenLen} char)`);
    ok(r.relay1.b.length === 1 && r.relay1.b[0].from === 1001
      && r.relay1.b[0].audio === 'halo-tim' && r.relay1.c === 0,
      `${internet}: frame suara diteruskan ke rekan tim, tidak ke musuh`);
    ok(r.relayMicMute.b === 1, `${internet}: mic mute membuang frame`);
    ok(r.relaySpeakerMute.b === 1, `${internet}: speaker mute tidak menerima`);
    ok(r.relay2.b === 2 && r.relay2.last === 'lagi' && r.relay2.c === 0,
      `${internet}: mute dibuka suara jalan lagi, musuh tetap tidak dapat`);
  }
  console.log(fail ? `GAGAL ${fail} ${VARIANT}` : `SEMUA LULUS ${VARIANT}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });

// Tes runtime sinkron cloud replay/map/backsound (kontrak
// /v1/replay/*, /v1/maps*, /v1/backsound* + sesi Ed25519 existing):
// rakit pohon server asli + overlay varian ini di tmp, fake cloud
// di proses induk, proses anak per "perangkat" (data dir + state
// akun sendiri, uid sama).
//  A login -> match selesai (AccountMatchStats) upload metadata,
//    laporan map terunduh + backsound dimiliki/terpilih tersinkron.
//  A offline -> upload replay/map/backsound antre (jelas, tidak
//    memblokir), login online berikutnya antrean terkirim.
//  B (akun sama, perangkat lain, state kosong) login -> map pulih
//    untuk pilihan room, backsound ter-grant + terpilih pulih,
//    riwayat cloud tergabung tampil + encode proto asli.
// Jalankan: node tests/cloud-sync-replay-maps-backsound.test.js
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const http = require('http'), crypto = require('crypto');
const { spawn } = require('child_process');
const VARIANT = path.basename(path.join(__dirname, '..'));
const ORIG = path.join(os.homedir(), 'workspace/ff22lan-analysis/server-unpacked');
const OVERLAY = path.join(__dirname, '..', 'src');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };

const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-cloudsync-'));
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

// --- fake cloud kontrak tetap ---------------------------------------------------
const cloud = { challenges: new Map(), sessions: new Map(),
  replays: new Map(), maps: new Map(), backsound: new Map() };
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
    const uid = session.uid;
    if (p === '/v1/profile') return send(200, { ok: true });
    if (p === '/v1/replay/upload' && req.method === 'POST') {
      if (!cloud.replays.has(uid)) cloud.replays.set(uid, new Map());
      cloud.replays.get(uid).set(Number(body.match_id), body.metadata);
      return send(200, { ok: true });
    }
    if (p === '/v1/replay/list' && req.method === 'GET') {
      const m = cloud.replays.get(uid) || new Map();
      return send(200, { ok: true, replays: [...m.entries()]
        .map(([match_id, metadata]) => ({ match_id, metadata })) });
    }
    if (p === '/v1/maps/sync' && req.method === 'POST') {
      const cur = cloud.maps.get(uid) || new Map();
      for (const it of body.maps || []) cur.set(Number(it.map_id), !!it.downloaded);
      cloud.maps.set(uid, cur);
      return send(200, { ok: true });
    }
    if (p === '/v1/maps' && req.method === 'GET') {
      const cur = cloud.maps.get(uid) || new Map();
      return send(200, { ok: true, maps: [...cur.entries()]
        .map(([map_id, downloaded]) => ({ map_id, downloaded })) });
    }
    if (p === '/v1/backsound/sync' && req.method === 'POST') {
      cloud.backsound.set(uid,
        { items: body.items || [], selected_id: body.selected_id || 0 });
      return send(200, { ok: true });
    }
    if (p === '/v1/backsound' && req.method === 'GET') {
      const s = cloud.backsound.get(uid) || { items: [], selected_id: 0 };
      return send(200, { ok: true, items: s.items, selected_id: s.selected_id });
    }
    return send(404, { ok: false });
  });
});

// --- driver anak ------------------------------------------------------------------
const driverPath = path.join(tree, 'cloudsync-driver.js');
fs.writeFileSync(driverPath, `
'use strict';
const readline = require('readline');
const account = JSON.parse(process.argv[2]);
const sc = require('./src/utils/socialCloud');
const roommaps = require('./src/tcp/_roommaps');
const histEps = new Map(require('./src/handlers/ZMatchHistory').endpoints
  .map((e) => [e.endpoint, e.handler]));
const ctx = { account, logger: { info() {}, warn() {} }, savePlayer() {} };
function state() {
  const bs = sc.backsoundStateOf(account);
  return {
    available_maps: account.ff22_available_maps || [],
    room_choices: roommaps.roomBrMapChoices(account),
    backsound_items: bs.items, backsound_selected: bs.selected_id,
    shows: (account.selected_items && account.selected_items.shows) || []
  };
}
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let out;
  try {
    const cmd = JSON.parse(line);
    if (cmd.op === 'login') {
      const t0 = Date.now();
      const r = await sc.syncAccountExtras(account);
      await sc.whenIdle();
      out = { ms: Date.now() - t0, maps: r && r.maps,
        replays: r && r.replays ? r.replays.length : null, state: state() };
    } else if (cmd.op === 'match') {
      const accounts = require('./src/db/accounts');
      const nowSec = Math.floor(Date.now() / 1000);
      accounts.db.prepare(
        'INSERT INTO match_results (match_id,account_id,coins,kills,deaths,win,rank_points,xp,income_json,stats_json,settled_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(String(cmd.match_id), account.uid, 50, cmd.kills, cmd.deaths,
          cmd.win ? 1 : 0, 12, 100,
          JSON.stringify({ exp: 100, coins: 50, rank_points: 12 }),
          JSON.stringify({ account_id: account.uid, kills: cmd.kills,
            deaths: cmd.deaths, damage: 800, is_survive: !!cmd.win,
            rank: cmd.win ? 1 : 2, game_mode: 1, match_mode: 2,
            map_id: cmd.map_id, survival_time: 600 }),
          nowSec);
      const detail = await histEps.get('AccountMatchStats')(
        { match_id: cmd.match_id }, ctx);
      await sc.whenIdle();
      out = { kills: detail.stats && detail.stats.kills, state: state() };
    } else if (cmd.op === 'maps') {
      roommaps.rememberDownloaded(account, cmd.ids);
      await sc.whenIdle();
      out = { state: state() };
    } else if (cmd.op === 'mapsDirect') {
      out = await sc.syncDownloadedMaps(account, cmd.ids);
      if (cmd.apply) sc.applyDownloadedMaps(account, cmd.ids);
      out.state = state();
    } else if (cmd.op === 'backsound') {
      account.backpack = account.backpack || { items: [] };
      for (const id of cmd.items) {
        if (!account.backpack.items.some((i) => Number(i.id) === id)) {
          account.backpack.items.push({ id, cnt: 1 });
        }
      }
      account.ff22_backsound_selected = cmd.selected;
      account.selected_items = account.selected_items || {};
      account.selected_items.shows = [cmd.selected];
      if (cmd.direct) out = await sc.syncBacksound(account);
      else { sc.syncBacksoundSoon(account); await sc.whenIdle(); out = {}; }
      out.state = state();
    } else if (cmd.op === 'uploadReplay') {
      out = await sc.uploadReplayMetadata(account, cmd.metadata);
    } else if (cmd.op === 'history') {
      const res = await histEps.get('GetMatchStatsHistory')(
        { account_id: account.uid }, ctx);
      await sc.whenIdle();
      const { lookup } = require('./src/protocol/protos');
      const T = lookup('CSGetMatchStatsListRes');
      const bytes = T.encode(T.fromObject(res)).finish();
      out = { encoded: bytes.length,
        list: res.match_stats_list.map((i) => ({ match_id: i.match_id,
          map_id: i.stats.map_id, kills: i.stats.kills,
          deaths: i.stats.deaths, win: i.stats.is_survive })) };
    } else if (cmd.op === 'state') {
      out = { state: state() };
    }
  } catch (e) { out = { error: String(e && e.stack || e) }; }
  process.stdout.write('@@CS@@' + JSON.stringify(out || {}) + '\\n');
});
`);
function startChild(dataDir, cloudUrl, account) {
  fs.mkdirSync(dataDir, { recursive: true });
  const env = { ...process.env, FF22_DATA_DIR: dataDir,
    FF22_EMBEDDED: '1', DB_FILE: path.join(dataDir, 'test.db'),
    FF22_SOCIAL_CLOUD_URL: cloudUrl, FF22_SOCIAL_CLOUD_TIMEOUT_MS: '2000' };
  delete env.FF22_SOCIAL_CLOUD_TOKEN;
  delete env.DATABASE_URL; delete env.DB_URL;
  const child = spawn(process.execPath, [driverPath, JSON.stringify(account)],
    { cwd: tree, env, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const waiters = [];
  child.stdout.on('data', (d) => {
    buf += d;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      const at = line.indexOf('@@CS@@');
      if (at === -1) continue;
      const w = waiters.shift();
      if (w) w(JSON.parse(line.slice(at + 6)));
    }
  });
  child.call = (cmd) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout ' + cmd.op)), 20000);
    waiters.push((v) => { clearTimeout(timer); resolve(v); });
    child.stdin.write(JSON.stringify(cmd) + '\n');
  });
  return child;
}
const UID = 10000001;
const baseAccount = () => ({ uid: UID, nickname: 'Kas', level: 40,
  selected_items: {}, backpack: { items: [] } });

(async () => {
  await new Promise((r) => cloudServer.listen(0, '127.0.0.1', r));
  const cloudUrl = `http://127.0.0.1:${cloudServer.address().port}`;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-cloudsync-data-'));
  const dirA = path.join(base, 'a'), dirB = path.join(base, 'b');
  const kids = [];
  try {
    // --- perangkat A online ---
    const A = startChild(dirA, cloudUrl, baseAccount()); kids.push(A);
    let r = await A.call({ op: 'login' });
    ok(!r.error && r.replays === 0, `A login cloud kosong (${JSON.stringify(r).slice(0, 120)})`);
    r = await A.call({ op: 'match', match_id: 7001, map_id: 5, kills: 5, deaths: 2, win: true });
    const meta7001 = cloud.replays.get(UID) && cloud.replays.get(UID).get(7001);
    ok(meta7001 && meta7001.map_id === 5 && meta7001.kills === 5
      && meta7001.deaths === 2 && meta7001.win === true
      && meta7001.game_mode === 1 && meta7001.end_time > 0,
      `match selesai -> metadata replay 7001 di cloud (${JSON.stringify(meta7001 && { map: meta7001.map_id, k: meta7001.kills })})`);
    r = await A.call({ op: 'maps', ids: [1, 3, 21] });
    ok(cloud.maps.get(UID) && cloud.maps.get(UID).get(21) === true
      && cloud.maps.get(UID).get(3) === true,
      'laporan map terunduh tersinkron ke cloud');
    r = await A.call({ op: 'backsound',
      items: [913000001, 913000002, 913000003], selected: 913000002 });
    ok(cloud.backsound.get(UID)
      && cloud.backsound.get(UID).items.length === 3
      && cloud.backsound.get(UID).selected_id === 913000002,
      'backsound dimiliki+terpilih tersinkron ke cloud');
    A.kill();

    // --- A offline: antre jelas, tidak blokir ---
    const A2 = startChild(dirA, 'http://127.0.0.1:9', baseAccount()); kids.push(A2);
    r = await A2.call({ op: 'uploadReplay', metadata: {
      match_id: 8002, game_mode: 1, match_mode: 2, map_id: 21,
      win: false, rank: 4, kills: 3, deaths: 1, damage: 450,
      end_time: Math.floor(Date.now() / 1000) + 60, source: 'test' } });
    ok(r.queued === true && r.offline === true,
      `offline upload replay antre (${JSON.stringify(r)})`);
    r = await A2.call({ op: 'mapsDirect', ids: [1, 3, 14, 21], apply: true });
    ok(r.queued === true, 'offline sinkron map antre');
    r = await A2.call({ op: 'backsound', direct: true,
      items: [913000001, 913000002, 913000003], selected: 913000003 });
    ok(r.queued === true, 'offline sinkron backsound antre');
    const queueFile = path.join(dirA, 'cloud-sync-queue.json');
    const queue = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    ok(queue.length === 3, `antrean berkas 3 item (${queue.map((q) => q.kind).join(',')})`);
    r = await A2.call({ op: 'login' });
    ok(!r.error && r.ms < 10000 && r.replays === null,
      `offline login tidak blokir, replay=null (${r.ms}ms)`);
    A2.kill();

    // --- A online lagi: antrean terkirim saat login ---
    const A3 = startChild(dirA, cloudUrl, baseAccount()); kids.push(A3);
    r = await A3.call({ op: 'login' });
    ok(cloud.replays.get(UID).has(8002)
      && cloud.maps.get(UID).get(14) === true
      && cloud.backsound.get(UID).selected_id === 913000003,
      'antrean offline terkirim saat login (replay+map14+backsound terpilih)');
    ok(JSON.parse(fs.readFileSync(queueFile, 'utf8')).length === 0,
      'antrean kosong sesudah terkirim');
    A3.kill();

    // --- perangkat B: akun sama, state kosong, pulih dari cloud ---
    const B = startChild(dirB, cloudUrl, baseAccount()); kids.push(B);
    r = await B.call({ op: 'login' });
    ok(JSON.stringify(r.state.available_maps) === JSON.stringify([1, 3, 14, 21]),
      `B map pulih dari cloud (${r.state.available_maps})`);
    ok(r.state.room_choices.includes(14) && r.state.room_choices.includes(21),
      `B pilihan room dari map cloud (${r.state.room_choices})`);
    ok(r.state.backsound_items.length === 3
      && r.state.backsound_selected === 913000003
      && r.state.shows.includes(913000003),
      `B backsound ter-grant+terpilih pulih (${r.state.backsound_items} sel=${r.state.backsound_selected})`);
    r = await B.call({ op: 'history' });
    ok(r.encoded > 0 && r.list.length === 2
      && r.list[0].match_id === 8002 && r.list[1].match_id === 7001
      && r.list[1].map_id === 5 && r.list[1].kills === 5 && r.list[1].win === true,
      `B riwayat cloud tergabung + encode proto (${JSON.stringify(r.list)})`);
    B.kill();

    // --- B offline proses baru: riwayat lokal kosong valid, tidak hang ---
    const B2 = startChild(dirB, 'http://127.0.0.1:9', baseAccount()); kids.push(B2);
    r = await B2.call({ op: 'login' });
    ok(!r.error && r.replays === null, 'B offline login gagal jelas, tidak blokir');
    r = await B2.call({ op: 'history' });
    ok(Array.isArray(r.list) && r.list.length === 0 && r.encoded >= 0,
      'B offline riwayat lokal kosong valid');
    B2.kill();
  } finally {
    for (const k of kids) { try { k.kill(); } catch (_) {} }
    cloudServer.close();
  }
  console.log(fail ? `GAGAL ${fail} ${VARIANT}` : `SEMUA LULUS ${VARIANT}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });

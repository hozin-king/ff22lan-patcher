// Tes lobby jarak jauh via social cloud + redeem BACKSOUNDALL.
// Rakit pohon server asli + overlay Minimal+GM di tmp, jalankan DUA
// proses server terpisah (host & tamu, DB/data sendiri-sendiri)
// melawan fake cloud HTTP lokal yang menerapkan kontrak
// auth+lobby+presence secukupnya dengan verifikasi tanda tangan
// Ed25519 beneran. Modul overlay benar-benar dimuat runtime di
// kedua proses. Jalankan:
//   node server-minimal-gm/tests/social-lobby-backsound.test.js
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const http = require('http'), crypto = require('crypto');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const ORIG = path.join(os.homedir(), 'workspace/ff22lan-analysis/server-unpacked');
const OVERLAY = path.join(ROOT, 'server-minimal-gm/src');
const MIRROR = path.join(ROOT, 'app-src/assets/patch/ff22patch-minimal-gm');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeoutMs = 9000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error('timeout: ' + label);
    await sleep(100);
  }
}

// --- rakit pohon asli + overlay ---------------------------------------------
const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-social-lobby-'));
fs.cpSync(ORIG, tree, { recursive: true,
  filter: (s) => !s.includes('node_modules') && !s.endsWith('.bak') });
fs.symlinkSync(path.join(ORIG, 'node_modules'), path.join(tree, 'node_modules'), 'dir');
const overlayFiles = [];
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walk(path.join(dir, e.name), r);
    else overlayFiles.push(r);
  }
})(OVERLAY, '');
for (const rel of overlayFiles) {
  const dest = path.join(tree, 'src', rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(OVERLAY, rel), dest);
}
ok(overlayFiles.length === 43, `overlay 43 berkas (${overlayFiles.length})`); // 35 + guild (2) + settingsSync (2) + replay/room-maps (4)
ok(overlayFiles.every((rel) => fs.readFileSync(path.join(OVERLAY, rel))
  .equals(fs.readFileSync(path.join(MIRROR, rel)))),
  'semua berkas overlay identik dengan cermin assets');

// --- fake cloud ---------------------------------------------------------------
const cloud = {
  profiles: new Map(), challenges: new Map(), sessions: new Map(),
  presence: new Map(), lobbies: new Map(), invites: new Map(),
  seq: 0, verifyCount: new Map(), profilePosts: new Map(),
  presencePosts: new Map()
};
function memberOf(uid, ready) {
  const p = cloud.profiles.get(uid) || {};
  const pres = cloud.presence.get(uid);
  return {
    uid, nickname: p.nickname || 'Player', level: p.level || 1,
    head_pic: p.head_pic || 0, banner_id: p.banner_id || 0,
    ready: !!ready,
    online: !!(pres && (pres.state === 'online' || pres.state === 'lobby')),
    joined_at: Date.now()
  };
}
function lobbyView(lobby) {
  return { ...lobby, members: lobby.members.map((m) => ({
    ...m, online: memberOf(m.uid, m.ready).online })) };
}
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
    if (p === '/v1/auth/challenge' && req.method === 'POST') {
      const { profile_id, uid, public_key } = body;
      if (!/^[0-9a-f-]{36}$/i.test(profile_id || '')
          || !Number.isSafeInteger(uid)
          || Buffer.from(public_key || '', 'base64').length !== 44) {
        return send(400, { ok: false, error: 'invalid' });
      }
      const existing = cloud.profiles.get(uid);
      if (existing && (existing.profile_id !== profile_id
          || existing.public_key !== public_key)) {
        return send(403, { ok: false, error: 'profile_key_mismatch' });
      }
      const nonce = crypto.randomBytes(32).toString('hex');
      cloud.challenges.set(nonce, { profile_id, uid, public_key, used: false });
      return send(200, { ok: true, nonce, expires_in_ms: 300000,
        sign: 'ff22-social-v1\n' + nonce + '\n' + profile_id + '\n' + uid });
    }
    if (p === '/v1/auth/verify' && req.method === 'POST') {
      const ch = cloud.challenges.get(body.nonce);
      if (!ch || ch.used || ch.profile_id !== body.profile_id
          || ch.uid !== body.uid) {
        return send(403, { ok: false, error: 'challenge_invalid' });
      }
      let verified = false;
      try {
        const key = crypto.createPublicKey({
          key: Buffer.from(ch.public_key, 'base64'),
          format: 'der', type: 'spki' });
        verified = crypto.verify(null, Buffer.from(
          'ff22-social-v1\n' + body.nonce + '\n' + body.profile_id
          + '\n' + body.uid, 'utf8'), key,
          Buffer.from(body.signature || '', 'base64'));
      } catch (_) { verified = false; }
      if (!verified) return send(403, { ok: false, error: 'signature_invalid' });
      ch.used = true;
      if (!cloud.profiles.has(body.uid)) {
        cloud.profiles.set(body.uid, {
          uid: body.uid, profile_id: body.profile_id,
          public_key: ch.public_key, nickname: 'Player', level: 1,
          head_pic: 0, banner_id: 0, ranking_points: 0, bio: '' });
      }
      const token = crypto.randomBytes(32).toString('hex');
      cloud.sessions.set(token, { uid: body.uid, expires: Date.now() + 3600000 });
      cloud.verifyCount.set(body.uid,
        (cloud.verifyCount.get(body.uid) || 0) + 1);
      return send(200, { ok: true, token, expires_in_ms: 3600000 });
    }
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const session = auth && cloud.sessions.get(auth[1]);
    if (!session || session.expires < Date.now()) {
      return send(401, { ok: false, error: 'session_required' });
    }
    const uid = session.uid;
    if (p === '/v1/profile' && req.method === 'POST') {
      if (body.uid !== uid) return send(403, { ok: false, error: 'uid_mismatch' });
      Object.assign(cloud.profiles.get(uid), {
        nickname: body.nickname, bio: body.bio, level: body.level,
        ranking_points: body.ranking_points, head_pic: body.head_pic,
        banner_id: body.banner_id });
      cloud.profilePosts.set(uid, (cloud.profilePosts.get(uid) || 0) + 1);
      return send(200, { ok: true, profile: { uid } });
    }
    if (p === '/v1/presence' && req.method === 'POST') {
      cloud.presence.set(uid, {
        state: body.state, lobby_id: body.lobby_id != null ? body.lobby_id : null,
        last_seen_at: Date.now() });
      cloud.presencePosts.set(uid, (cloud.presencePosts.get(uid) || 0) + 1);
      return send(200, { ok: true });
    }
    if (p === '/v1/friends' && req.method === 'GET') {
      const friends = [...cloud.profiles.values()]
        .filter((f) => f.uid !== uid)
        .map((f) => {
          const pres = cloud.presence.get(f.uid) || {};
          return { uid: f.uid, nickname: f.nickname, level: f.level,
            head_pic: f.head_pic, banner_id: f.banner_id,
            presence: {
              online: pres.state === 'online' || pres.state === 'lobby',
              state: pres.state || 'offline',
              lobby_id: pres.lobby_id != null ? pres.lobby_id : null,
              last_seen_at: pres.last_seen_at || 0 } };
        });
      return send(200, { ok: true, friends, requests: [] });
    }
    if (p === '/v1/lobby/create' && req.method === 'POST') {
      const id = 'lobby-' + (++cloud.seq);
      const lobby = {
        id, host_uid: uid, game_mode: body.game_mode,
        match_mode: body.match_mode, group_mode: body.group_mode,
        map_ids: body.map_ids, state: 'open', started_at: null,
        members: [memberOf(uid, true)] };
      cloud.lobbies.set(id, lobby);
      return send(200, { ok: true, lobby: lobbyView(lobby) });
    }
    if (p === '/v1/lobby/invite' && req.method === 'POST') {
      const lobby = cloud.lobbies.get(body.lobby_id);
      if (!lobby || lobby.state !== 'open') {
        return send(404, { ok: false, error: 'lobby_not_found' });
      }
      if (!cloud.profiles.has(body.to_uid)) {
        return send(404, { ok: false, error: 'not_found' });
      }
      const id = 'invite-' + (++cloud.seq);
      cloud.invites.set(id, {
        id, lobby_id: lobby.id, from_uid: uid, to_uid: body.to_uid,
        expires_at: Date.now() + 300000 });
      return send(200, { ok: true });
    }
    if (p === '/v1/lobby/invites' && req.method === 'GET') {
      const invites = [...cloud.invites.values()]
        .filter((i) => i.to_uid === uid && i.expires_at > Date.now())
        .map((i) => {
          const lobby = cloud.lobbies.get(i.lobby_id) || {};
          const from = cloud.profiles.get(i.from_uid) || {};
          return { id: i.id, lobby_id: i.lobby_id, from_uid: i.from_uid,
            from_nickname: from.nickname || 'Player',
            game_mode: lobby.game_mode, match_mode: lobby.match_mode,
            group_mode: lobby.group_mode, map_ids: lobby.map_ids,
            expires_at: i.expires_at };
        });
      return send(200, { ok: true, invites });
    }
    if (p === '/v1/lobby/accept' && req.method === 'POST') {
      const invite = cloud.invites.get(body.invite_id);
      if (!invite || invite.to_uid !== uid) {
        return send(404, { ok: false, error: 'invite_not_found' });
      }
      const lobby = cloud.lobbies.get(invite.lobby_id);
      if (!lobby || lobby.state !== 'open') {
        return send(404, { ok: false, error: 'lobby_not_found' });
      }
      cloud.invites.delete(invite.id);
      if (!lobby.members.some((m) => m.uid === uid)) {
        lobby.members.push(memberOf(uid, false));
      }
      return send(200, { ok: true, lobby: lobbyView(lobby) });
    }
    if (p === '/v1/lobby/decline' && req.method === 'POST') {
      const invite = cloud.invites.get(body.invite_id);
      if (invite && invite.to_uid === uid) cloud.invites.delete(invite.id);
      return send(200, { ok: true });
    }
    if (p === '/v1/lobby/join' && req.method === 'POST') {
      const lobby = cloud.lobbies.get(body.lobby_id);
      if (!lobby || lobby.state !== 'open') {
        return send(404, { ok: false, error: 'lobby_not_found' });
      }
      if (!lobby.members.some((m) => m.uid === uid)) {
        lobby.members.push(memberOf(uid, false));
      }
      return send(200, { ok: true, lobby: lobbyView(lobby) });
    }
    if (p === '/v1/lobby/leave' && req.method === 'POST') {
      const lobby = cloud.lobbies.get(body.lobby_id);
      if (!lobby) return send(404, { ok: false, error: 'lobby_not_found' });
      lobby.members = lobby.members.filter((m) => m.uid !== uid);
      if (lobby.host_uid === uid) lobby.state = 'closed';
      return send(200, { ok: true, lobby: lobbyView(lobby) });
    }
    if (p === '/v1/lobby/ready' && req.method === 'POST') {
      const lobby = cloud.lobbies.get(body.lobby_id);
      if (!lobby) return send(404, { ok: false, error: 'lobby_not_found' });
      const m = lobby.members.find((x) => x.uid === uid);
      if (m) m.ready = !!body.ready;
      return send(200, { ok: true, lobby: lobbyView(lobby) });
    }
    if (p === '/v1/lobby/start' && req.method === 'POST') {
      const lobby = cloud.lobbies.get(body.lobby_id);
      if (!lobby) return send(404, { ok: false, error: 'lobby_not_found' });
      lobby.state = 'started';
      lobby.started_at = Date.now();
      return send(200, { ok: true, lobby: lobbyView(lobby) });
    }
    if (p === '/v1/lobby/state' && req.method === 'GET') {
      const lobby = cloud.lobbies.get(url.searchParams.get('lobby_id'));
      if (!lobby) return send(404, { ok: false, error: 'lobby_not_found' });
      return send(200, { ok: true, lobby: lobbyView(lobby) });
    }
    return send(404, { ok: false, error: 'not_found' });
  });
});

// --- driver satu proses server -----------------------------------------------
const DRIVER = [
  "'use strict';",
  "console.log = console.info = console.warn = console.error =",
  "  (...a) => process.stderr.write(a.join(' ') + '\\n');",
  "const uid = Number(process.argv[2]);",
  "const nickname = process.argv[3];",
  "const player = require('./src/db/player');",
  "let account = player.getById(uid)",
  "  || player.createFromLogin({ open_id: 'test:' + uid, nickname }, uid);",
  "account.nickname = nickname; account.level = 12;",
  "account.ranking_points = 1500; player.save(account);",
  "const { getBus } = require('./src/bus/instance');",
  "const { Bus } = require('./src/bus');",
  "const { lookup } = require('./src/protocol/protos');",
  "const groups = require('./src/tcp/groups');",
  "const groupOps = require('./src/tcp/handlers/GroupOps');",
  "require('./src/tcp/gateway'); // muat runtime, bukan sekadar grep",
  "const socialCloud = require('./src/utils/socialCloud');",
  "require('./src/events');",
  "const eventsWeb = require('./src/routes/eventsWeb');",
  "const { EGroup } = require('./src/tcp/protocol');",
  "const bySub = Object.fromEntries(groupOps.map((h) => [h.subcmd, h.handler]));",
  "const logs = [];",
  "const bus = getBus();",
  "const PUSH_TYPES = { 3: 'tcp.GroupInviteNtf', 6: 'tcp.GroupInfo',",
  "  8: 'tcp.GroupLeaveNtf', 10: 'tcp.GroupStartNtf', 16: 'tcp.GroupInfo' };",
  "bus.subscribePS('gw.push', (env) => {",
  "  const m = Bus.payload(env, 'GatewayPush');",
  "  let obj = null;",
  "  const type = PUSH_TYPES[m.cmd];",
  "  if (type && m.content && m.content.length) {",
  "    const T = lookup(type);",
  "    obj = T.toObject(T.decode(Buffer.from(m.content)),",
  "      { longs: Number, enums: Number, defaults: true });",
  "  }",
  "  process.stdout.write(JSON.stringify({ push: {",
  "    target: Number(m.target_account_id), protocol: m.protocol,",
  "    cmd: m.cmd, obj } }) + '\\n');",
  "});",
  "function ctx() {",
  "  return { account, logger: {",
  "    info: (m) => logs.push(String(m)),",
  "    warn: (m) => logs.push(String(m)),",
  "    error: (m) => logs.push(String(m)) },",
  "    reqData: Buffer.alloc(0) };",
  "}",
  "let httpPort = null;",
  "async function redeemHttp(args) {",
  "  if (!httpPort) {",
  "    const express = require('express');",
  "    const app = express();",
  "    app.use('/events', eventsWeb);",
  "    httpPort = await new Promise((resolve) => {",
  "      const srv = app.listen(0, '127.0.0.1',",
  "        () => resolve(srv.address().port));",
  "    });",
  "  }",
  "  const res = await fetch('http://127.0.0.1:' + httpPort + args.path, {",
  "    method: 'POST', headers: { 'content-type': 'application/json' },",
  "    body: JSON.stringify({ player: String(uid), code: args.code }) });",
  "  return { status: res.status, body: await res.json().catch(() => null) };",
  "}",
  "async function run(cmd, args) {",
  "  if (cmd === 'auth') {",
  "    await bus.setPresence(uid, 45);",
  "    socialCloud.onGatewayAuth(account);",
  "    return { ok: true };",
  "  }",
  "  if (cmd === 'disconnect') {",
  "    socialCloud.onGatewayDisconnect(account);",
  "    await bus.clearPresence(uid);",
  "    return { ok: true };",
  "  }",
  "  if (cmd === 'create') {",
  "    const c = ctx();",
  "    const res = await bySub[EGroup.CREATE]({ game_mode: 1, match_mode: 1,",
  "      group_mode: 3, map_ids: [1], available_maps: [1] }, c);",
  "    return { ret: c.ret || 0, group_id: res && res.group_id };",
  "  }",
  "  if (cmd === 'invite') {",
  "    const c = ctx();",
  "    await bySub[EGroup.INVITE]({ invitee_id: args.to }, c);",
  "    return { ret: c.ret || 0 };",
  "  }",
  "  if (cmd === 'accept') {",
  "    const c = ctx();",
  "    await bySub[EGroup.ACCEPT]({ group_id: args.host,",
  "      inviter_account_id: args.host, available_maps: [1] }, c);",
  "    return { ret: c.ret || 0 };",
  "  }",
  "  if (cmd === 'refuse') {",
  "    const c = ctx();",
  "    await bySub[EGroup.REFUSE]({ group_id: args.host }, c);",
  "    return { ret: c.ret || 0 };",
  "  }",
  "  if (cmd === 'join') {",
  "    const c = ctx();",
  "    await bySub[EGroup.JOIN]({ participant_id: args.participant,",
  "      partic_group_id: args.participant, available_maps: [1] }, c);",
  "    return { ret: c.ret || 0 };",
  "  }",
  "  if (cmd === 'ready') {",
  "    const c = ctx();",
  "    await bySub[EGroup.READY]({ group_id: args.group_id,",
  "      ready: !!args.ready }, c);",
  "    return { ret: c.ret || 0 };",
  "  }",
  "  if (cmd === 'start') {",
  "    const c = ctx();",
  "    await bySub[EGroup.START]({ group_id: args.group_id }, c);",
  "    return { ret: c.ret || 0 };",
  "  }",
  "  if (cmd === 'leave') {",
  "    const c = ctx();",
  "    await bySub[EGroup.LEAVE]({}, c);",
  "    return { ret: c.ret || 0 };",
  "  }",
  "  if (cmd === 'group') {",
  "    const g = await groups.getByAccount(uid);",
  "    if (!g) return null;",
  "    return { id: g.id, cloud_lobby_id: g.cloud_lobby_id || null,",
  "      members: (g.members || []).map((m) => ({",
  "        uid: Number(m.account_id), ready: !!m.ready,",
  "        remote: !!m.remote, nickname: m.nickname })) };",
  "  }",
  "  if (cmd === 'queue') {",
  "    const all = await bus.hgetall('mmqueue');",
  "    return Object.keys(all || {}).map(Number);",
  "  }",
  "  if (cmd === 'active') return socialCloud.getActiveLobby(uid);",
  "  if (cmd === 'pending')",
  "    return !!socialCloud.getPendingInvite(uid, args.host);",
  "  if (cmd === 'logs') return logs.slice();",
  "  if (cmd === 'redeemHttp') return redeemHttp(args);",
  "  if (cmd === 'backpack') {",
  "    const acc = player.getById(uid);",
  "    const items = (acc.backpack && acc.backpack.items) || [];",
  "    const bs = items.filter((i) => i.id >= 913000000 && i.id <= 913999999);",
  "    return { backsounds: bs.length,",
  "      unique: new Set(bs.map((i) => i.id)).size,",
  "      mails: (acc.mails || []).filter(",
  "        (m) => m.dedupe_key === 'backsound_all_' + uid).length };",
  "  }",
  "  if (cmd === 'quit') { setTimeout(() => process.exit(0), 50); return {}; }",
  "  throw new Error('cmd tidak dikenal: ' + cmd);",
  "}",
  "let chain = Promise.resolve();",
  "let buf = '';",
  "process.stdin.on('data', (chunk) => {",
  "  buf += chunk;",
  "  let idx;",
  "  while ((idx = buf.indexOf('\\n')) >= 0) {",
  "    const line = buf.slice(0, idx); buf = buf.slice(idx + 1);",
  "    if (!line.trim()) continue;",
  "    const msg = JSON.parse(line);",
  "    chain = chain.then(async () => {",
  "      try {",
  "        const result = await run(msg.cmd, msg.args || {});",
  "        process.stdout.write(JSON.stringify(",
  "          { id: msg.id, ok: true, result }) + '\\n');",
  "      } catch (e) {",
  "        process.stdout.write(JSON.stringify(",
  "          { id: msg.id, ok: false, error: String(e && e.stack || e) }) + '\\n');",
  "      }",
  "    });",
  "  }",
  "});",
  "process.stdout.write(JSON.stringify({ ready: true, uid }) + '\\n');"
].join('\n');
fs.writeFileSync(path.join(tree, 'driver.js'), DRIVER);

class Child {
  constructor(uid, nickname, cloudUrl) {
    this.uid = uid;
    this.pushes = [];
    this.pending = new Map();
    this.seq = 0;
    this.stderr = '';
    const dataDir = path.join(tree, 'data-' + uid);
    fs.mkdirSync(dataDir, { recursive: true });
    this.dataDir = dataDir;
    const env = { ...process.env,
      FF22_LAN: '1', FF22_EMBEDDED: '1',
      DB_FILE: path.join(dataDir, 'lan.db'),
      FF22_DATA_DIR: dataDir,
      FF22_SOCIAL_CLOUD_URL: cloudUrl,
      FF22_SOCIAL_PRESENCE_MS: '300',
      FF22_SOCIAL_INVITE_POLL_MS: '200',
      FF22_SOCIAL_LOBBY_POLL_MS: '250',
      FF22_SOCIAL_CLOUD_TIMEOUT_MS: '2000' };
    delete env.FF22_SOCIAL_CLOUD_TOKEN;
    delete env.FF22_DUMMY;
    delete env.FF22_AUTO_REDEEM;
    this.proc = spawn(process.execPath,
      [path.join(tree, 'driver.js'), String(uid), nickname],
      { cwd: tree, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.readyPromise = new Promise((resolve) => { this._ready = resolve; });
    let buf = '';
    this.proc.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (_) { continue; }
        if (msg.ready) this._ready();
        else if (msg.push) this.pushes.push(msg.push);
        else if (msg.id != null && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.ok) resolve(msg.result);
          else reject(new Error(msg.error));
        }
      }
    });
    this.proc.stderr.on('data', (c) => { this.stderr += c; });
  }
  cmd(cmd, args = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ id, cmd, args }) + '\n');
    });
  }
  async stop() {
    try { await Promise.race([this.cmd('quit'), sleep(1000)]); } catch (_) {}
    try { this.proc.kill('SIGKILL'); } catch (_) {}
  }
}

const HOST = 100000001, GUEST = 100000002;
let host, guest;
(async () => {
  await new Promise((r) => cloudServer.listen(0, '127.0.0.1', r));
  const cloudUrl = 'http://127.0.0.1:' + cloudServer.address().port;
  host = new Child(HOST, 'HostKas', cloudUrl);
  guest = new Child(GUEST, 'GuestKawan', cloudUrl);
  await Promise.all([host.readyPromise, guest.readyPromise]);
  ok(true, 'dua proses server memuat overlay runtime (gateway/GroupOps/socialCloud/events)');

  await host.cmd('auth');
  await guest.cmd('auth');
  await waitFor(() => cloud.profiles.get(HOST)
    && cloud.profiles.get(HOST).nickname === 'HostKas'
    && cloud.profiles.get(GUEST)
    && cloud.profiles.get(GUEST).nickname === 'GuestKawan',
    'profil cloud terkirim');
  ok(true, 'auth Ed25519 + profil terkirim untuk dua akun');
  await waitFor(() => {
    const a = cloud.presence.get(HOST), b = cloud.presence.get(GUEST);
    return a && b && a.state === 'online' && b.state === 'online';
  }, 'presence online');
  ok(true, 'presence heartbeat online dua akun');
  for (const child of [host, guest]) {
    const file = path.join(child.dataDir, 'social-cloud-identity.json');
    const mode = fs.statSync(file).mode & 0o777;
    ok(mode === 0o600, `identitas uid=${child.uid} mode 0600 (${mode.toString(8)})`);
  }

  const created = await host.cmd('create');
  ok(created.ret === 0 && created.group_id === HOST, 'host CREATE lokal sukses');
  await waitFor(async () => {
    const active = await host.cmd('active');
    return active && active.lobby_id && cloud.lobbies.has(active.lobby_id);
  }, 'lobby cloud host dibuat');
  ok(true, 'CREATE mencerminkan lobby ke cloud (lobby_id tersimpan)');

  const badInvite = await host.cmd('invite', { to: 100000099 });
  ok(badInvite.ret !== 0, 'invite uid tak dikenal cloud ditolak jujur (ret!=0)');

  const invited = await host.cmd('invite', { to: GUEST });
  ok(invited.ret === 0,
    'invite ke uid remote (tidak online lokal) sukses via cloud');
  const invitePush = await waitFor(() => guest.pushes.find(
    (p) => p.cmd === 3 && p.target === GUEST), 'INVITE_NTF tamu');
  ok(invitePush.obj.group_id === HOST
    && invitePush.obj.inviter_info.account_id === HOST
    && invitePush.obj.inviter_info.nickname === 'HostKas'
    && invitePush.obj.secret_code === '',
    'poller tamu push INVITE_NTF (group_id=host, inviter dari profil invite)');
  ok(await guest.cmd('pending', { host: HOST }),
    'pending invite tersimpan untuk pemetaan accept');

  const accepted = await guest.cmd('accept', { host: HOST });
  ok(accepted.ret === 0, 'tamu ACCEPT undangan cloud sukses');
  const guestGroup = await guest.cmd('group');
  ok(guestGroup && guestGroup.id === HOST && guestGroup.members.length === 2
    && guestGroup.members.some((m) => m.uid === HOST && m.remote)
    && guestGroup.members.some((m) => m.uid === GUEST && !m.remote),
    'roster cermin tamu: 2 anggota, host remote=true');
  ok(guest.pushes.some((p) => p.cmd === 6 && p.target === GUEST),
    'tamu menerima JOIN_NTF sesudah accept');
  const hostGroup = await waitFor(async () => {
    const g = await host.cmd('group');
    return g && g.members.length === 2 ? g : null;
  }, 'roster cermin host');
  ok(hostGroup.members.some((m) => m.uid === GUEST && m.remote && !m.ready)
    && hostGroup.members.some((m) => m.uid === HOST && !m.remote),
    'roster cermin host: tamu remote=true belum ready');

  // Token kedaluwarsa/dicabut di cloud -> 401 -> auth ulang otomatis.
  for (const [token, s] of [...cloud.sessions.entries()]) {
    if (s.uid === GUEST) cloud.sessions.delete(token);
  }
  const verifyBefore = cloud.verifyCount.get(GUEST) || 0;
  await waitFor(() => (cloud.verifyCount.get(GUEST) || 0) > verifyBefore,
    'auth ulang tamu sesudah 401');
  ok(true, '401 memicu auth ulang otomatis (tanda tangan baru terverifikasi)');

  const ready = await guest.cmd('ready', { group_id: HOST, ready: true });
  ok(ready.ret === 0, 'tamu READY lokal sukses');
  await waitFor(async () => {
    const g = await host.cmd('group');
    const m = g && g.members.find((x) => x.uid === GUEST);
    return m && m.ready;
  }, 'ready cermin host');
  ok(true, 'ready tamu tercermin ke roster host via poll');
  ok(host.pushes.some((p) => p.cmd === 16 && p.target === HOST),
    'host menerima READY_NTF dari perubahan roster cloud');

  const started = await host.cmd('start', { group_id: HOST });
  ok(started.ret === 0, 'host START sukses');
  const queue = await host.cmd('queue');
  ok(queue.includes(HOST) && !queue.includes(GUEST),
    `enqueueParty hanya lokal (queue=[${queue.join(',')}], remote disaring)`);
  ok((await guest.cmd('queue')).length === 0,
    'antrean tamu kosong (tidak ikut match host)');
  await waitFor(() => [...cloud.lobbies.values()]
    .some((l) => l.state === 'started'), 'lobby cloud started');
  ok(true, 'START tercermin ke cloud (state started)');
  const hostLogs = await host.cmd('logs');
  ok(hostLogs.some((l) => l.includes('remote-dilewati=1')),
    'log ringkas remote dilewati saat start');

  // --- BACKSOUNDALL lewat HTTP portal asli (router eventsWeb) ---
  const redeem = await host.cmd('redeemHttp',
    { path: '/events/redeem', code: 'BACKSOUNDALL' });
  ok(redeem.status === 200 && redeem.body.ok
    && redeem.body.event === 'backsound_all'
    && redeem.body.backsoundUnlocked === 6
    && redeem.body.backsoundGranted === 6
    && redeem.body.alreadyRedeemed === false,
    'POST /events/redeem BACKSOUNDALL -> 6 lagu dikenal klien granted');
  let bp = await host.cmd('backpack');
  ok(bp.backsounds === 6 && bp.unique === 6 && bp.mails === 1,
    'backpack host: 6 backsound unik dikenal klien + 1 mail sistem');
  const redeemAgain = await host.cmd('redeemHttp',
    { path: '/events/redeem', code: 'BACKSOUNDALL' });
  ok(redeemAgain.status === 200 && redeemAgain.body.backsoundGranted === 0
    && redeemAgain.body.alreadyRedeemed === true,
    'redeem ulang idempoten (granted=0)');
  bp = await host.cmd('backpack');
  ok(bp.backsounds === 6 && bp.unique === 6 && bp.mails === 1,
    'backpack tetap 6 tanpa duplikat/mail ganda');

  const redeemUnlock = await guest.cmd('redeemHttp',
    { path: '/events/unlock-all', code: 'BACKSOUNDALL' });
  ok(redeemUnlock.status === 200 && redeemUnlock.body.ok
    && redeemUnlock.body.backsoundGranted === 6,
    'POST /events/unlock-all BACKSOUNDALL -> 6 lagu dikenal klien granted');
  const guestBp = await guest.cmd('backpack');
  ok(guestBp.backsounds === 6 && guestBp.unique === 6,
    'backpack tamu: 6 backsound unik dikenal klien');

  const wrong = await host.cmd('redeemHttp',
    { path: '/events/redeem', code: 'BUKANBACKSOUND' });
  ok(wrong.status === 400 && !wrong.body.ok, 'kode salah ditolak 400');
  const gmmax = await host.cmd('redeemHttp',
    { path: '/events/redeem', code: 'GMMAXALL' });
  ok(gmmax.status === 400 && !gmmax.body.ok, 'GMMAXALL tetap mati (400)');
  bp = await host.cmd('backpack');
  ok(bp.backsounds === 6, 'kode salah/GMMAXALL tanpa perubahan backpack');

  const left = await host.cmd('leave');
  ok(left.ret === 0, 'host LEAVE sukses');
  await waitFor(() => [...cloud.lobbies.values()]
    .every((l) => l.state === 'closed'), 'lobby cloud tutup');
  ok(true, 'leave host menutup lobby cloud');
  await waitFor(async () => (await guest.cmd('group')) === null,
    'cermin tamu bersih');
  ok(true, 'lobby closed -> cermin tamu dibersihkan');
  ok(guest.pushes.some((p) => p.cmd === 8 && p.target === GUEST
    && p.obj && p.obj.leaver_id === HOST),
    'tamu menerima LEAVE_NTF host saat lobby tutup');
  ok((await host.cmd('group')) === null, 'grup lokal host bubar sesudah leave');

  // Lobby kedua: refuse undangan, lalu join lewat presence teman.
  await host.cmd('create');
  await waitFor(async () => {
    const active = await host.cmd('active');
    const pres = cloud.presence.get(HOST);
    return active && pres && pres.lobby_id === active.lobby_id;
  }, 'presence host membawa lobby_id');
  ok(true, 'presence host mengumumkan lobby_id aktif');
  await host.cmd('invite', { to: GUEST });
  await waitFor(async () => guest.cmd('pending', { host: HOST }),
    'pending undangan kedua');
  const refused = await guest.cmd('refuse', { host: HOST });
  ok(refused.ret === 0, 'tamu REFUSE sukses');
  await waitFor(() => cloud.invites.size === 0, 'undangan terdecline di cloud');
  ok(!(await guest.cmd('pending', { host: HOST }))
    && (await guest.cmd('group')) === null,
    'refuse -> cloud decline, pending bersih, tanpa grup cermin');
  const joined = await guest.cmd('join', { participant: HOST });
  ok(joined.ret === 0, 'tamu JOIN participant jarak jauh via presence sukses');
  const joinGroup = await guest.cmd('group');
  ok(joinGroup && joinGroup.members.length === 2
    && joinGroup.members.some((m) => m.uid === HOST && m.remote),
    'roster cermin sesudah join: host remote=true');
  await waitFor(async () => {
    const g = await host.cmd('group');
    return g && g.members.length === 2
      && g.members.some((m) => m.uid === GUEST && m.remote);
  }, 'roster host melihat tamu join');
  ok(true, 'roster host melihat tamu remote sesudah join cloud');
  await guest.cmd('leave');
  await waitFor(async () => {
    const g = await host.cmd('group');
    return g && g.members.length === 1;
  }, 'roster host sesudah tamu leave');
  await waitFor(() => host.pushes.some((p) => p.cmd === 8
    && p.target === HOST && p.obj && p.obj.leaver_id === GUEST),
    'LEAVE_NTF host');
  ok(true, 'host menerima LEAVE_NTF saat tamu keluar roster cloud');
  await host.cmd('leave');
  await waitFor(() => [...cloud.lobbies.values()]
    .every((l) => l.state === 'closed'), 'lobby kedua tutup');

  await guest.cmd('disconnect');
  await waitFor(() => {
    const pres = cloud.presence.get(GUEST);
    return pres && pres.state === 'idle';
  }, 'presence idle tamu');
  ok(true, 'disconnect -> presence idle');
  await host.cmd('disconnect');

  console.log(fail ? `\n${fail} GAGAL` : '\nSEMUA LULUS');
  await host.stop();
  await guest.stop();
  cloudServer.close();
  if (!fail) fs.rmSync(tree, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch(async (e) => {
  console.error('GAGAL:', e && e.stack || e);
  if (host) console.error('--- stderr host ---\n' + host.stderr.slice(-3000));
  if (guest) console.error('--- stderr guest ---\n' + guest.stderr.slice(-3000));
  if (host) await host.stop();
  if (guest) await guest.stop();
  cloudServer.close();
  process.exit(1);
});

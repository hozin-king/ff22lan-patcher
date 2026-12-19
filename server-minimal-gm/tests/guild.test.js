// Tes guild lokal+cloud: rakit pohon server asli + overlay
// Minimal+GM di tmp, jalankan proses server terpisah per akun
// (data dir sendiri-sendiri) melawan fake cloud HTTP lokal yang
// menerapkan kontrak /v1/guild/* + auth Ed25519 beneran.
// Handler klien (ZGuildSocial) + perintah chat /guild benar-benar
// dijalankan di proses anak; fase offline memakai cache lokal.
// Jalankan: node server-minimal-gm/tests/guild.test.js
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const http = require('http'), crypto = require('crypto');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const ORIG = path.join(os.homedir(), 'workspace/ff22lan-analysis/server-unpacked');
const OVERLAY = path.join(ROOT, 'server-minimal-gm/src');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };

// --- rakit pohon asli + overlay ---------------------------------------------
const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-guild-'));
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
ok(overlayFiles.includes('utils/guild.js')
  && overlayFiles.includes('handlers/ZGuildSocial.js'),
  `overlay memuat guild (${overlayFiles.length} berkas)`);
const handlerFiles = fs.readdirSync(path.join(tree, 'src/handlers'))
  .filter((f) => f.endsWith('.js') && !f.startsWith('_')).sort();
ok(handlerFiles.indexOf('ZGuildSocial.js') > handlerFiles.indexOf('QuitClan.js')
  && handlerFiles.indexOf('ZGuildSocial.js') > handlerFiles.indexOf('RemoveClanMember.js')
  && handlerFiles.indexOf('ZGuildSocial.js') > handlerFiles.indexOf('ModifyClanInfo.js'),
  'ZGuildSocial dimuat sesudah handler clan bawaan (menang registrasi)');

// --- fake cloud: auth + kontrak /v1/guild/* ----------------------------------
const cloud = {
  profiles: new Map(), challenges: new Map(), sessions: new Map(),
  guilds: new Map(), invites: new Map(), seq: 0
};
function guildView(g) {
  return {
    id: g.id, name: g.name, tag: g.tag, description: g.description,
    announcement: g.announcement, leader_uid: g.leader_uid,
    created_at: g.created_at, level: 1, capacity: 50,
    members: g.members.map((m) => ({
      uid: m.uid, role: m.role, joined_at: m.joined_at,
      nickname: (cloud.profiles.get(m.uid) || {}).nickname || 'Player',
      level: (cloud.profiles.get(m.uid) || {}).level || 1
    })),
    applicants: g.applicants.map((uid) => ({
      uid, nickname: (cloud.profiles.get(uid) || {}).nickname || 'Player',
      level: (cloud.profiles.get(uid) || {}).level || 1
    }))
  };
}
function myGuild(uid) {
  for (const g of cloud.guilds.values()) {
    if (g.members.some((m) => m.uid === uid)) return g;
  }
  return null;
}
function roleIn(g, uid) {
  const m = g && g.members.find((x) => x.uid === uid);
  return m ? m.role : null;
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
      const nonce = crypto.randomBytes(32).toString('hex');
      cloud.challenges.set(nonce, { profile_id, uid, public_key, used: false });
      return send(200, { ok: true, nonce, expires_in_ms: 300000,
        sign: 'ff22-social-v1\n' + nonce + '\n' + profile_id + '\n' + uid });
    }
    if (p === '/v1/auth/verify' && req.method === 'POST') {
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
      if (!cloud.profiles.has(body.uid)) {
        cloud.profiles.set(body.uid, { uid: body.uid, nickname: 'Player', level: 1 });
      }
      const token = crypto.randomBytes(32).toString('hex');
      cloud.sessions.set(token, { uid: body.uid, expires: Date.now() + 3600000 });
      return send(200, { ok: true, token, expires_in_ms: 3600000 });
    }
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const session = auth && cloud.sessions.get(auth[1]);
    if (!session) return send(401, { ok: false, error: 'session_required' });
    const uid = session.uid;
    if (p === '/v1/profile' && req.method === 'POST') {
      Object.assign(cloud.profiles.get(uid), {
        nickname: body.nickname, level: body.level });
      return send(200, { ok: true });
    }
    // --- kontrak guild ---
    if (p === '/v1/guild' && req.method === 'GET') {
      const g = myGuild(uid);
      return send(200, { ok: true, guild: g ? guildView(g) : null });
    }
    if (p === '/v1/guild/create' && req.method === 'POST') {
      if (myGuild(uid)) return send(409, { ok: false, error: 'already_in_guild' });
      if (!body.name) return send(400, { ok: false, error: 'name_required' });
      const g = {
        id: 1700000000 + (++cloud.seq), name: body.name, tag: body.tag || '',
        description: body.description || '', announcement: '',
        leader_uid: uid, created_at: Math.floor(Date.now() / 1000),
        members: [{ uid, role: 'leader', joined_at: Math.floor(Date.now() / 1000) }],
        applicants: []
      };
      cloud.guilds.set(g.id, g);
      return send(200, { ok: true, guild: guildView(g) });
    }
    if (p === '/v1/guild/list' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const guilds = [...cloud.guilds.values()]
        .filter((g) => !q || g.name.toLowerCase().includes(q))
        .map(guildView);
      return send(200, { ok: true, guilds });
    }
    if (p === '/v1/guild/apply' && req.method === 'POST') {
      const g = cloud.guilds.get(Number(body.guild_id));
      if (!g) return send(404, { ok: false, error: 'guild_not_found' });
      if (myGuild(uid)) return send(409, { ok: false, error: 'already_in_guild' });
      if (!g.applicants.includes(uid)) g.applicants.push(uid);
      return send(200, { ok: true });
    }
    if (p === '/v1/guild/invite' && req.method === 'POST') {
      const g = myGuild(uid);
      if (!g || !['leader', 'officer'].includes(roleIn(g, uid))) {
        return send(403, { ok: false, error: 'forbidden' });
      }
      const id = 'ginvite-' + (++cloud.seq);
      cloud.invites.set(id, { id, guild_id: g.id, from_uid: uid, to_uid: Number(body.uid) });
      return send(200, { ok: true, invite_id: id });
    }
    if (p === '/v1/guild/invites' && req.method === 'GET') {
      const invites = [...cloud.invites.values()]
        .filter((i) => i.to_uid === uid)
        .map((i) => ({
          id: i.id, guild_id: i.guild_id, from_uid: i.from_uid,
          guild_name: (cloud.guilds.get(i.guild_id) || {}).name || ''
        }));
      return send(200, { ok: true, invites });
    }
    if ((p === '/v1/guild/invite/accept' || p === '/v1/guild/invite/decline')
        && req.method === 'POST') {
      const inv = cloud.invites.get(body.invite_id);
      if (!inv || inv.to_uid !== uid) return send(404, { ok: false, error: 'invite_not_found' });
      cloud.invites.delete(inv.id);
      if (p.endsWith('decline')) return send(200, { ok: true });
      const g = cloud.guilds.get(inv.guild_id);
      if (!g) return send(404, { ok: false, error: 'guild_not_found' });
      if (myGuild(uid)) return send(409, { ok: false, error: 'already_in_guild' });
      g.members.push({ uid, role: 'member', joined_at: Math.floor(Date.now() / 1000) });
      g.applicants = g.applicants.filter((a) => a !== uid);
      return send(200, { ok: true, guild: guildView(g) });
    }
    if (p === '/v1/guild/leave' && req.method === 'POST') {
      const g = myGuild(uid);
      if (!g) return send(404, { ok: false, error: 'not_in_guild' });
      g.members = g.members.filter((m) => m.uid !== uid);
      return send(200, { ok: true });
    }
    if (p === '/v1/guild/kick' && req.method === 'POST') {
      const g = myGuild(uid);
      if (!g || !['leader', 'officer'].includes(roleIn(g, uid))) {
        return send(403, { ok: false, error: 'forbidden' });
      }
      g.members = g.members.filter((m) => m.uid !== Number(body.uid));
      return send(200, { ok: true });
    }
    if ((p === '/v1/guild/promote' || p === '/v1/guild/demote')
        && req.method === 'POST') {
      const g = myGuild(uid);
      if (!g || roleIn(g, uid) !== 'leader') return send(403, { ok: false, error: 'forbidden' });
      const m = g.members.find((x) => x.uid === Number(body.uid));
      if (!m) return send(404, { ok: false, error: 'not_member' });
      m.role = p.endsWith('promote') ? 'officer' : 'member';
      return send(200, { ok: true });
    }
    if (p === '/v1/guild/announcement' && req.method === 'POST') {
      const g = myGuild(uid);
      if (!g || !['leader', 'officer'].includes(roleIn(g, uid))) {
        return send(403, { ok: false, error: 'forbidden' });
      }
      g.announcement = String(body.text || '');
      return send(200, { ok: true });
    }
    return send(404, { ok: false, error: 'not_found' });
  });
});

// --- driver proses anak --------------------------------------------------------
const driverPath = path.join(tree, 'guild-driver.js');
fs.writeFileSync(driverPath, `
'use strict';
const readline = require('readline');
const account = JSON.parse(process.argv[2]);
const handlers = new Map(
  require('./src/handlers/ZGuildSocial').endpoints.map((e) => [e.endpoint, e.handler]));
const guild = require('./src/utils/guild');
const ctx = {
  account,
  logger: { info() {}, warn() {}, error() {} },
  savePlayer() { ctx.saved = (ctx.saved || 0) + 1; }
};
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let out;
  try {
    const cmd = JSON.parse(line);
    if (cmd.op === 'handler') {
      out = await handlers.get(cmd.name)(cmd.req || {}, ctx);
    } else if (cmd.op === 'chat') {
      out = { reply: await guild.handleChatCommand(account, cmd.text) };
    } else if (cmd.op === 'account') {
      out = { clan: account.clan || null, saved: ctx.saved || 0 };
    } else if (cmd.op === 'proto') {
      const { lookup } = require('./src/protocol/protos');
      const g = guild.guildOf(account.uid);
      const info = guild.toClanInfo(g, account.region);
      const T = lookup('ClanInfo');
      const back = T.toObject(T.decode(T.encode(T.fromObject(info)).finish()),
        { longs: Number });
      const N = lookup('CSClanNewsRes');
      const news = { news: guild.toClanNews(g) };
      const newsBack = N.toObject(N.decode(N.encode(N.fromObject(news)).finish()),
        { longs: Number });
      out = { clan_id: back.clan_id, clan_name: back.clan_name,
        member_num: back.member_num, news: (newsBack.news || []).length };
    } else {
      out = { error: 'op tidak dikenal' };
    }
  } catch (e) {
    out = { error: String(e && e.message || e) };
  }
  process.stdout.write('@@GUILD@@' + JSON.stringify(out == null ? {} : out) + '\\n');
});
`);

function startChild(account, dataDir, cloudUrl) {
  fs.mkdirSync(dataDir, { recursive: true });
  const child = spawn(process.execPath,
    [driverPath, JSON.stringify(account)],
    { cwd: tree, env: { ...process.env,
        FF22_DATA_DIR: dataDir,
        FF22_SOCIAL_CLOUD_URL: cloudUrl,
        FF22_SOCIAL_CLOUD_TIMEOUT_MS: '2000' },
      stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const waiters = [];
  child.stdout.on('data', (d) => {
    buf += d;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      const at = line.indexOf('@@GUILD@@');
      if (at === -1) continue;
      const w = waiters.shift();
      if (w) w(JSON.parse(line.slice(at + 9)));
    }
  });
  child.call = (cmd) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout ' + JSON.stringify(cmd))), 15000);
    waiters.push((v) => { clearTimeout(timer); resolve(v); });
    child.stdin.write(JSON.stringify(cmd) + '\n');
  });
  return child;
}
const handler = (child, name, req) => child.call({ op: 'handler', name, req });
const chat = async (child, text) => (await child.call({ op: 'chat', text })).reply;

(async () => {
  await new Promise((r) => cloudServer.listen(0, '127.0.0.1', r));
  const port = cloudServer.address().port;
  const cloudUrl = `http://127.0.0.1:${port}`;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-guild-data-'));
  const accA = { uid: 1001, nickname: 'KasLeader', level: 40, region: 'ID', clan: { id: 0 } };
  const accB = { uid: 2002, nickname: 'BudiMember', level: 25, region: 'ID', clan: { id: 0 } };
  const accC = { uid: 3003, nickname: 'CitraTamu', level: 12, region: 'ID', clan: { id: 0 } };
  const A = startChild(accA, path.join(base, 'a'), cloudUrl);
  const B = startChild(accB, path.join(base, 'b'), cloudUrl);
  const C = startChild(accC, path.join(base, 'c'), cloudUrl);
  try {
    // Buat guild lewat handler klien; nama kotor tersensor.
    const created = await handler(A, 'CreateClan',
      { clan_name: 'anjing squad', announcement: 'selamat datang', slogan: 'GG', entry_type: 1 });
    ok(created.clan_id > 0, `CreateClan clan_id=${created.clan_id}`);
    const clanId = created.clan_id;
    let acc = await A.call({ op: 'account' });
    ok(acc.clan && acc.clan.id === clanId && acc.clan.name.includes('***')
      && !acc.clan.name.includes('anjing'),
      `profil A clan tersensor: "${acc.clan && acc.clan.name}"`);

    // B cari + lamar lewat handler klien.
    const found = await handler(B, 'FuzzySearchClanByName', { clan_name: 'squad' });
    ok(found.infos && found.infos.length === 1
      && found.infos[0].clan_id === clanId,
      `FuzzySearchClanByName B menemukan guild (${found.infos && found.infos.length})`);
    await handler(B, 'RequestJoinClan', { clan_id: clanId });
    const applicants = await handler(A, 'GetClanApplicantListByClanID', { clan_id: clanId });
    ok(applicants.infos && applicants.infos.some((i) => Number(i.account_id) === 2002),
      'pelamar B tampil di A');
    await handler(A, 'ApproveJoinClanApplication',
      { clan_id: clanId, applicant_id: 2002 });
    // B sinkron (auto-terima undangan persetujuan) lalu daftar anggota.
    const members = await handler(B, 'GetClanMembers', { clan_id: clanId });
    const rows = members.member_list || [];
    ok(rows.length === 2
      && rows.some((m) => Number(m.basic_info.account_id) === 1001 && m.member_type === 3)
      && rows.some((m) => Number(m.basic_info.account_id) === 2002 && m.member_type === 1),
      `anggota tampil leader+member (${rows.length})`);
    ok(rows.every((m) => m.basic_info.clan_name && m.basic_info.clan_name.includes('squad')),
      'clan_name tampil di basic_info anggota');
    acc = await B.call({ op: 'account' });
    ok(acc.clan && acc.clan.id === clanId, 'profil B clan_id terisi');

    // Promote lewat chat (tidak ada endpoint klien).
    let reply = await chat(A, '/guild promote 2002');
    ok(/berhasil/.test(reply || ''), `chat promote: ${reply}`);
    const members2 = await handler(B, 'GetClanMembers', { clan_id: clanId });
    ok((members2.member_list || []).some(
      (m) => Number(m.basic_info.account_id) === 2002 && m.member_type === 2),
      'B jadi officer (member_type=2) terlihat dari proses B');

    // Pengumuman kotor tersensor, terbaca proses lain.
    await handler(A, 'ModifyClanInfo',
      { clan_id: clanId, announcement: 'jangan anjing ya', slogan: 'GGWP' });
    const info = await handler(B, 'GetClanInfoByClanID', { clan_id: clanId });
    // Slogan baru GGWP hanya lokal A (tidak ada endpoint cloud);
    // tag awal GG tersinkron ke B.
    ok(info.announcement && info.announcement.includes('***')
      && !info.announcement.includes('anjing') && info.slogan === 'GG'
      && info.member_num === 2 && info.captain_id === 1001,
      `ClanInfo B: announcement="${info.announcement}" slogan=${info.slogan}`);
    const proto = await B.call({ op: 'proto' });
    ok(proto.clan_id === clanId && proto.member_num === 2 && proto.news >= 1,
      `proto ClanInfo+News roundtrip (${JSON.stringify(proto)})`);

    // Invite C -> tolak; invite lagi -> terima lewat handler klien.
    reply = await chat(A, '/guild undang 3003');
    ok(/terkirim/.test(reply || ''), `chat undang C: ${reply}`);
    reply = await chat(C, '/guild undangan');
    ok(/squad/.test(reply || ''), `undangan tampil di C: ${reply}`);
    reply = await chat(C, '/guild tolak');
    ok(/ditolak/.test(reply || ''), `C tolak undangan: ${reply}`);
    await chat(A, '/guild undang 3003');
    await handler(C, 'ApproveJoinClanInvitation',
      { clan_id: clanId, inviter_id: 1001 });
    const members3 = await handler(A, 'GetClanMembers', { clan_id: clanId });
    ok((members3.member_list || []).length === 3, 'C jadi anggota (3)');

    // Kick C lewat handler klien; C tersinkron keluar.
    await handler(A, 'RemoveClanMember', { clan_id: clanId, removee_id: 3003 });
    reply = await chat(C, '/guild info');
    ok(/belum tergabung/.test(reply || ''), `C ter-kick terlihat di C: ${reply}`);

    // Demote+promote lagi, lalu transfer leader A->B lewat chat.
    // Kontrak cloud belum punya /v1/guild/transfer (fake cloud 404):
    // transfer berlaku lokal di A + antre; B jadi leader sesudah A
    // keluar (rekonsiliasi leader-absent saat sinkron cloud).
    reply = await chat(A, '/guild demote 2002');
    ok(/berhasil/.test(reply || ''), `chat demote B: ${reply}`);
    reply = await chat(A, '/guild promote 2002');
    ok(/berhasil/.test(reply || ''), `chat promote B lagi: ${reply}`);
    reply = await chat(A, '/guild transfer 2002');
    ok(/berhasil/.test(reply || ''), `chat transfer: ${reply}`);
    reply = await chat(A, '/guild info');
    ok(/role kamu=officer/.test(reply || '')
      && /leader=2002/.test(reply || ''),
      `transfer melekat lokal di A (tidak tertimpa merge): ${reply}`);
    await handler(A, 'QuitClan', { clan_id: clanId });
    reply = await chat(B, '/guild info');
    ok(/role kamu=leader/.test(reply || ''), `B leader sesudah A keluar: ${reply}`);
    reply = await chat(A, '/guild info');
    ok(/belum tergabung/.test(reply || ''), `A keluar: ${reply}`);
    const members4 = await handler(B, 'GetClanMembers', { clan_id: clanId });
    ok((members4.member_list || []).length === 1
      && members4.member_list[0].member_type === 3,
      'tersisa B sebagai leader');

    // --- offline: cloud mati, cache lokal terbaca + antrean ---
    B.kill(); A.kill(); C.kill();
    await new Promise((r) => cloudServer.close(r));
    const deadUrl = `http://127.0.0.1:${port}`;
    const B2 = startChild(accB, path.join(base, 'b'), deadUrl);
    reply = await chat(B2, '/guild info');
    ok(/squad/.test(reply || '') && /role kamu=leader/.test(reply || ''),
      `offline cache guild terbaca: ${reply}`);
    const offMembers = await handler(B2, 'GetClanMembers', { clan_id: clanId });
    ok((offMembers.member_list || []).length === 1,
      'offline daftar anggota dari cache');
    reply = await chat(B2, '/guild umum pengumuman offline');
    ok(/diperbarui/.test(reply || ''), `offline tulis pengumuman antre: ${reply}`);
    B2.kill();

    // Cloud hidup lagi: antrean terkirim saat sinkron.
    await new Promise((r) => cloudServer.listen(port, '127.0.0.1', r));
    const B3 = startChild(accB, path.join(base, 'b'), cloudUrl);
    reply = await chat(B3, '/guild info');
    const cloudGuild = [...cloud.guilds.values()][0];
    ok(cloudGuild && cloudGuild.announcement === 'pengumuman offline',
      `antrean offline terkirim ke cloud: "${cloudGuild && cloudGuild.announcement}"`);
    const stateB = JSON.parse(fs.readFileSync(
      path.join(base, 'b', 'guild-state.json'), 'utf8'));
    ok(Array.isArray(stateB.queue)
      && !stateB.queue.some((q) => q.type === 'announcement'),
      'antrean pengumuman kosong sesudah sinkron');
    B3.kill();
  } finally {
    for (const ch of [A, B, C]) { try { ch.kill(); } catch (_) {} }
    cloudServer.close();
  }
  console.log(fail ? `GAGAL ${fail}` : 'SEMUA LULUS');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });

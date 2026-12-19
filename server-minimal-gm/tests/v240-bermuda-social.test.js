// Tes v2.40: Bermuda Remastered tergerbang bukti + social nyata.
// Rakit pohon server asli + overlay Minimal+GM di tmp, lalu uji
// keputusan map, bucket ranked, chat global/DM/grup, dan saringan
// virtual/profil. Jalankan:
//   node server-minimal-gm/tests/v240-bermuda-social.test.js
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const ROOT = path.join(__dirname, '..', '..');
const ORIG = path.join(os.homedir(), 'workspace/ff22lan-analysis/server-unpacked');
const OVERLAY = path.join(ROOT, 'server-minimal-gm/src');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-v240-'));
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
ok(!overlayFiles.some((f) => f.includes('_dummy')),
  'overlay tanpa berkas dummy');

process.env.FF22_LAN = '1'; process.env.FF22_EMBEDDED = '1';
process.env.DB_FILE = path.join(tree, 'data/v240.db');
process.env.FF22_DATA_DIR = path.join(tree, 'data');
fs.mkdirSync(path.join(tree, 'data'), { recursive: true });
delete process.env.FF22_DUMMY;

const mm = require(path.join(tree, 'src/tcp/matchmaker'));
const R = (map_ids, available_maps, lists) =>
  mm.resolveBermudaChoice({ game_mode: 1, match_mode: 2, map_ids, available_maps }, lists);

// --- Bermuda Remastered tergerbang ---
let r = R([5], [1, 5]);
ok(r.final === 5 && !r.fallback && eq(r.candidates, [5]),
  'map5 tunggal + terdownload -> final 5');
r = R([21], [1, 21]);
ok(r.final === 21 && !r.fallback, 'map21 tunggal + terdownload -> final 21');
r = R([5], [1]);
ok(r.final === 1 && r.fallback && r.reason === 'remastered-not-downloaded',
  'map5 belum download -> fallback Bermuda tercatat');
r = R([21], []);
ok(r.final === 1 && r.fallback && r.reason === 'available-not-reported',
  'map21 available tidak lapor -> fallback Bermuda');
r = R([1, 5], [1, 5]);
ok(r.final === 1 && r.reason === 'multi-choice-bermuda',
  'pilihan multi tidak mengundi Remastered');
r = R([3], [1, 3]);
ok(r.final === 1 && r.fallback, 'map3 tetap fallback (di luar cakupan)');
r = R([1], []);
ok(r.final === 1 && !r.fallback, 'Bermuda klasik tetap');
r = R([5], null, [[1, 5], [1]]);
ok(r.final === 1 && r.fallback,
  'party: guest belum download -> seluruh party fallback Bermuda');
r = R([5], null, [[1, 5], [5, 21]]);
ok(r.final === 5 && !r.fallback, 'party: semua terdownload -> final 5');

// Bucket ranked per map: host/guest sama pilihan = sama bucket,
// guest fallback = bucket Bermuda terpisah.
const key = (map_ids, available_maps) => mm.modeKey(
  mm.canonicalBRMode({ game_mode: 1, match_mode: 2, map_ids, available_maps }));
ok(key([5], [1, 5]) === key([5], [5]) && key([5], [1, 5]) !== key([1], [1]),
  'bucket ranked per map final');
ok(key([5], [1]) === key([1], [1]),
  'guest belum download satu bucket Bermuda');

// --- Social nyata: chat global/DM/grup tanpa dummy ---
const social = require(path.join(tree, 'src/tcp/_socialChat'));
const channel = require(path.join(tree, 'src/tcp/handlers/ChannelChat'));
const bySub = Object.fromEntries(channel.map((h) => [h.subcmd, h.handler]));
function fakeGateway() {
  const sent = [];
  return {
    sent,
    sessions: new Map(), chatSessions: new Map(),
    notifyEntry(entry, protocol, cmd, type, obj) {
      sent.push({ uid: entry.account.uid, protocol, cmd, obj });
      return true;
    },
    notify(uid, protocol, cmd, type, obj) {
      if (!this.sessions.has(uid)) return false; // offline
      sent.push({ uid, protocol, cmd, obj });
      return true;
    }
  };
}
function entry(uid, nickname) {
  return { account: { uid, nickname, selected_items: {} },
    worldChat: true, worldChannelId: 1, worldLang: 'id', lastSeen: Date.now() };
}
(async () => {
  const gw = fakeGateway();
  const host = entry(1001, 'Kas'), guest = entry(1002, 'Kawan');
  gw.sessions.set(1001, host); gw.chatSessions.set({}, guest);
  const logs = [];
  const ctx = (e) => ({ account: e.account, entry: e, gateway: gw,
    logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) } });

  await bySub[3]({ channel_id: 1, channel_type: 5, channel_lang: 'id' }, ctx(guest));
  ok(gw.sent.some((m) => m.uid === 1002 && m.cmd === 5),
    'join chat global -> JOIN_WORLD_CHAN_NTF');
  gw.sent.length = 0;
  await bySub[1]({ channel_id: 1, channel_type: 5, content: 'halo kawan' }, ctx(host));
  ok(gw.sent.filter((m) => m.obj.content === 'halo kawan').length === 2,
    'chat global sampai host+guest tepat sekali');
  ok(!logs.join('\n').includes('halo kawan'),
    'isi chat tidak masuk log ringkas');

  gw.sent.length = 0;
  await bySub[1]({ channel_id: 1002, channel_type: 2, content: 'dm rahasia' }, ctx(host));
  const echo = gw.sent.find((m) => m.uid === 1001);
  const deliv = gw.sent.find((m) => m.uid === 1002);
  ok(echo && echo.obj.channel_id === 1002 && deliv && deliv.obj.channel_id === 1001,
    'DM echo+delivery thread peer benar');
  ok(social.dmHistory(1001, 1002).length === 1, 'riwayat DM tersimpan');

  // DM ke peer offline: tidak error, riwayat menunggu.
  const res = social.handleWhisper({ gateway: gw, account: host.account,
    entry: host, peerId: 1999, content: 'nanti ya', lang: 'id' });
  ok(res.echoed && !res.delivered && social.dmHistory(1001, 1999).length === 1,
    'DM peer offline tidak memblokir, riwayat tersimpan');

  // --- Moderasi chat: sensor ***, perintah block, report protokol ---
  gw.sent.length = 0;
  await bySub[1]({ channel_id: 1, channel_type: 5,
    content: 'dasar anjing cek contoh.com wa 081234567890' }, ctx(guest));
  const modMsgs = gw.sent.filter((m) => m.cmd === 2);
  ok(modMsgs.length === 2
    && modMsgs.every((m) => m.obj.content === 'dasar *** cek *** wa ***'),
    'chat dunia tersensor persis *** (kata kotor+link+no HP) ke host+guest');
  ok(!logs.join('\n').includes('anjing') && !logs.join('\n').includes('081234567890'),
    'isi asli chat tidak masuk log moderasi');
  gw.sent.length = 0;
  await bySub[1]({ channel_id: 1, channel_type: 5, content: '/block 1001' }, ctx(guest));
  ok(gw.sent.length === 0, 'perintah /block tidak disiarkan');
  await bySub[1]({ channel_id: 1, channel_type: 5, content: 'halo sesudah block' }, ctx(host));
  ok(gw.sent.filter((m) => m.obj.content === 'halo sesudah block').length === 1
    && gw.sent[0].uid === 1001,
    'sesudah /block, chat host tidak sampai ke guest');
  await bySub[1]({ channel_id: 1, channel_type: 5, content: '/unblock 1001' }, ctx(guest));
  const reportMod = require(path.join(tree, 'src/tcp/handlers/ChatReport'));
  ok(reportMod[0].protocol === 30 && reportMod[0].subcmd === 1,
    'route REPORT_CHAT protokol 30 subcmd 1 terdaftar');
  const reportRes = await reportMod[0].handler(
    { target_account_id: 1001, reason: 1, message: 'anjing' }, ctx(guest));
  const moderation = require(path.join(tree, 'src/tcp/_chatModeration'));
  ok(reportRes && moderation.stats().reports >= 1, 'report chat tercatat ringkas');

  // Profil target hilang: kosong, bukan pemanggil.
  const profileSocial = require(path.join(tree, 'src/handlers/ProfileSocial'));
  const brief = profileSocial.endpoints.find((e) => e.endpoint === 'GetPlayerBriefInfo');
  const missing = await brief.handler({ account_id: 424242 },
    { account: host.account, logger: { info() {}, warn() {} } });
  ok(eq(missing, {}), 'cek profil target hilang -> kosong');

  // Batch profil: id tak dikenal dilewati.
  const batch = require(path.join(tree, 'src/handlers/BatchGetSelectedProfiles'));
  const hostAcc = { ...host.account,
    profile: { profiles: [{ avatar_id: 101000001, is_selected: true, clothes: [], equiped_skills: [] }] } };
  const bout = await batch.handler({ account_ids: [1001, 424242] },
    { account: hostAcc, logger: { info() {}, warn() {} } });
  ok(bout.profiles.length === 1 && bout.profiles[0].account_id === 1001,
    'BatchGetSelectedProfiles nyata, tak dikenal dilewati');

  // Snapshot profil LAN tanpa social.
  const profilesSrc = fs.readFileSync(path.join(tree, 'src/lan/profiles.js'), 'utf8');
  ok(profilesSrc.includes('virtual_friends: _virtualFriends')
    && profilesSrc.includes('requests: _requests'),
    'snapshot profil tanpa friends/requests/virtual');

  // RequestAddingFriend tanpa push ProtoException.
  const raf = fs.readFileSync(path.join(tree, 'src/handlers/RequestAddingFriend.js'), 'utf8');
  ok(!raf.includes('REQUEST_NTF') || raf.includes('SENGAJA tidak dikirim'),
    'RequestAddingFriend tanpa REQUEST_NTF');
  ok(!raf.includes('publishPS'), 'RequestAddingFriend tanpa push TCP');

  // GetFriend saring virtual.
  const gf = fs.readFileSync(path.join(tree, 'src/handlers/GetFriend.js'), 'utf8');
  ok(gf.includes('virtualIds') && !gf.includes('Fake Friend'),
    'GetFriend menyaring virtual_friends');

  // Leaderboard teman saja: pool diri+teman, orang asing tersaring.
  const lb = require(path.join(tree, 'src/handlers/Leaderboard'));
  const board = lb.buildLeaderboardResponse(
    { uid: 1001, nickname: 'Kas', virtual_friends: [{ account_id: 1002 }] },
    { main_type: 1, page_size: 50 }, [1002, 1003]);
  ok(board.items.every((i) => [1001, 1003].includes(i.account_id)),
    'leaderboard hanya diri+teman asli, virtual tersaring');

  // Cache offline social tersimpan async terbatas.
  await new Promise((r) => setTimeout(r, 1400));
  const cacheRaw = fs.readFileSync(path.join(tree, 'data/social-cache.json'), 'utf8');
  ok(cacheRaw.includes('halo kawan') && cacheRaw.includes('dm rahasia'),
    'cache offline chat global+DM tersimpan untuk restart/offline');

  console.log(fail ? `\n${fail} GAGAL` : '\nSEMUA LULUS');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Tes koleksi MUSIC: grant BACKSOUNDALL lama menyimpan 114 ID 913,
// padahal klien 1.70 hanya mengenal 913000001..913000006 (108 sisanya
// post-OB30 sub-id >32000, dibuang diam-diam di koleksi). Rakit pohon
// server asli + overlay Minimal+Mabar, seed akun unlock-all dengan
// duplikat + lagu post-OB30, lalu panggil handler GetBackpack asli:
// respons harus memuat tepat 6 lagu unik, tanpa duplikat id apa pun,
// dan backpack tersimpan ikut bersih.
//   node server-minimal-gm/tests/music-collection.test.js
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const ROOT = path.join(__dirname, '..', '..');
const ORIG = path.join(os.homedir(), 'workspace/ff22lan-analysis/server-unpacked');
const OVERLAY = path.join(ROOT, 'server-minimal-gm/src');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };

const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-music-'));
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

process.env.FF22_LAN = '1';
process.env.FF22_EMBEDDED = '1';
const dataDir = path.join(tree, 'data-music');
fs.mkdirSync(dataDir, { recursive: true });
process.env.DB_FILE = path.join(dataDir, 'lan.db');
process.env.FF22_DATA_DIR = dataDir;

const player = require(path.join(tree, 'src/db/player'));
const acc = player.createFromLogin({ open_id: 'lan:music-test', nickname: 'hozinking' });
const uid = acc.uid;
acc.all_items_unlocked = true;
// Grant lama: semua 114 ID + duplikat baris lagu dikenal.
const items = JSON.parse(fs.readFileSync(
  path.join(tree, 'config/items.json'), 'utf8')).items;
const musicIds = [...new Set(items.map((i) => i.id)
  .filter((id) => id >= 913000000 && id <= 913999999))];
ok(musicIds.length === 114, `katalog 913 = 114 ID (${musicIds.length})`);
acc.backpack = { items: musicIds.map((id) => ({
  id, cnt: 1, expire_time: 0, left_expire_time: 0,
  history_owned_cnt: 1, item_status: 1, left_use_times: -1 })) };
acc.backpack.items.push({ ...acc.backpack.items[0] });
acc.backpack.items.push({ ...acc.backpack.items[1] });
player.save(acc);

const handler = require(path.join(tree, 'src/handlers/GetBackpack')).handler;
let saved = 0;
const ctx = {
  account: player.getById(uid),
  uid,
  logger: { info() {}, warn() {}, error() {} },
  savePlayer() { saved++; player.save(ctx.account); }
};
const res = handler({}, ctx);
const ids = (res.items || []).map((i) => Number(i.id));
const music = ids.filter((id) => id >= 913000000 && id <= 913999999);
ok(music.length === 6 && new Set(music).size === 6,
  `GetBackpack lagu tampil tepat 6 unik (${music.length}: ${music.join(',')})`);
ok(music.every((id) => (id % 100000) <= 32000),
  'tidak ada lagu post-OB30 di respons');
ok(new Set(ids).size === ids.length,
  `respons tanpa duplikat id apa pun (${ids.length} item)`);
const stored = player.getById(uid).backpack.items
  .filter((i) => i.id >= 913000000 && i.id <= 913999999);
ok(stored.length === 6 && new Set(stored.map((i) => i.id)).size === 6,
  `backpack tersimpan bersih 6 lagu unik (${stored.length})`);
ok(saved > 0, 'pembersihan ikut tersimpan (savePlayer terpanggil)');

// Redeem ulang lewat modul events asli: grant 0, tetap 6, tanpa duplikat.
(async () => {
  const events = require(path.join(tree, 'src/events/index'));
  const r = await events.redeemAnyCode(String(uid), 'BACKSOUNDALL', 'redeem');
  ok(r.ok && r.backsoundUnlocked === 6 && r.backsoundGranted === 0,
    `redeem ulang BACKSOUNDALL ok granted=0 unlocked=6 (${JSON.stringify(r)})`);
  const after = player.getById(uid).backpack.items
    .filter((i) => i.id >= 913000000 && i.id <= 913999999);
  ok(after.length === 6 && new Set(after.map((i) => i.id)).size === 6,
    'sesudah redeem tetap 6 lagu unik');
  // Heroic Emblem BR+CS S1..S18 + profil CS bukan Bronze season -1.
  const heroic = await events.redeemAnyCode(String(uid), 'HEROICEMBLEMALL', 'unlock-all');
  ok(heroic.ok && heroic.heroicSeasons.length === 18
    && heroic.heroicSeasons[0] === 1 && heroic.heroicSeasons[17] === 18,
    `redeem HEROICEMBLEMALL S1-S18 (${JSON.stringify(heroic.heroicSeasons)})`);
  const profile = require(path.join(tree, 'src/handlers/ProfileSocial'));
  const heroicEp = profile.endpoints.find((e) => e.endpoint === 'GetHeroicInfo');
  const info = await heroicEp.handler({ account_id: uid },
    { account: player.getById(uid), logger: ctx.logger });
  ok(info.br_reached_season.length === 18 && info.cs_reached_season.length === 18
    && info.br_reached_season[0] === 1 && info.cs_reached_season[17] === 18,
    `GetHeroicInfo BR+CS penuh (${info.br_reached_season.length}/${info.cs_reached_season.length})`);
  const accNow = player.getById(uid);
  accNow.ranking_points = 999999;
  player.save(accNow);
  const cs = require(path.join(tree, 'src/handlers/CSRanked'));
  const csEp = cs.endpoints.find((e) => e.endpoint === 'GetPlayerCSRankingInfo');
  const csInfo = await csEp.handler({ season_id: -1 },
    { account: player.getById(uid), logger: ctx.logger, savePlayer() {} });
  ok(csInfo.season_id >= 1 && csInfo.rank === 19 && csInfo.max_rank === 19,
    `profil CS Heroic season benar (${JSON.stringify(csInfo)})`);
  const cfgEp = cs.endpoints.find((e) => e.endpoint === 'GetCurOrRecentCSRankingConfig');
  const cfg = cfgEp.handler({}, { account: player.getById(uid), logger: ctx.logger });
  ok(cfg.season_info.id === csInfo.season_id && cfg.season_info.end_time > Date.now() / 1000,
    'config CS season aktif cocok profil');
  console.log(fail ? `FAIL ${fail}` : 'ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

'use strict';
/**
 * Tes runtime replay/riwayat + deteksi pack map room.
 * Rakit pohon server asli + overlay varian ini di tmp, lalu:
 *  - GetMatchStatsHistory/AccountMatchStats dipanggil asli dari
 *    match_results (termasuk baris rusak yang dulu membuat encode
 *    throw -> klien stuck loading), respons di-encode proto asli,
 *    tidak hang, daftar tampil; akun kosong -> daftar kosong valid.
 *  - RoomCreateRule hanya menawarkan map BR terunduh host.
 *  - rooms create/join/changeAvailableMaps/start: pack per anggota
 *    tersimpan jujur, map belum terunduh semua anggota jatuh ke
 *    Bermuda (satu bucket), sesudah unduh pilihan segar.
 * Jalankan: node tests/replay-room-maps.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const VARIANT = path.basename(path.join(__dirname, '..'));
const ORIG = path.join(os.homedir(), 'workspace/ff22lan-analysis/server-unpacked');
const OVERLAY = path.join(__dirname, '..', 'src');
const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-replay-room-'));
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

process.env.FF22_EMBEDDED = '1';
process.env.FF22_DATA_DIR = path.join(tree, 'data');
process.env.DB_FILE = path.join(tree, 'data', 'test.db');
fs.mkdirSync(path.join(tree, 'data'), { recursive: true });
delete process.env.DATABASE_URL; delete process.env.DB_URL;

const logger = { info() {}, warn() {}, error() {} };
const withTimeout = (p, ms, label) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' hang')), ms))]);

(async () => {
  const accounts = require(path.join(tree, 'src/db/accounts'));
  const { lookup } = require(path.join(tree, 'src/protocol/protos'));
  const roundTrip = (type, obj) => {
    const T = lookup(type); assert.ok(T, type + ' resolve');
    const bytes = T.encode(T.fromObject(obj)).finish();
    return { bytes, obj: T.toObject(T.decode(bytes), { longs: Number, defaults: true }) };
  };

  // --- seed match_results: 1 bagus, 1 rusak (field repeated scalar) ---
  const nowSec = Math.floor(Date.now() / 1000);
  const ins = accounts.db.prepare(
    'INSERT INTO match_results (match_id,account_id,coins,kills,deaths,win,rank_points,xp,income_json,stats_json,settled_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  ins.run('7001', 10000001, 50, 5, 2, 1, 12, 100,
    JSON.stringify({ exp: 100, coins: 50, rank_points: 12 }),
    JSON.stringify({ account_id: 10000001, kills: 5, deaths: 2, damage: 800,
      is_survive: true, rank: 1, game_mode: 1, match_mode: 2, map_id: 5,
      survival_time: 600, teammates: [{ account_id: 10000001, nickname: 'Kas', kills: 5, deads: 2 }],
      opponents: [], teams_game_point: [5, 3] }), nowSec);
  ins.run('7002', 10000001, 0, 1, 1, 0, -3, 10, '{rusak',
    JSON.stringify({ kills: 'x', teams_game_point: 'bukan-array',
      teammates: 'bukan-array', game_mode: 15, match_mode: 6, map_id: 1 }), nowSec - 60);

  const hist = require(path.join(tree, 'src/handlers/ZMatchHistory'));
  const byEndpoint = Object.fromEntries(hist.endpoints.map((e) => [e.endpoint, e]));
  assert.ok(byEndpoint.GetMatchStatsHistory && byEndpoint.AccountMatchStats);
  const ctx = { account: { uid: 10000001, nickname: 'Kas' }, logger };
  const res = await withTimeout(
    byEndpoint.GetMatchStatsHistory.handler({ account_id: 10000001 }, ctx), 3000, 'history');
  assert.strictEqual(res.match_stats_list.length, 2, 'daftar replay/riwayat tampil 2');
  assert.strictEqual(res.match_stats_list[0].match_id, 7001);
  assert.strictEqual(res.match_stats_list[0].stats.map_id, 5);
  assert.strictEqual(res.match_stats_list[0].stats.kills, 5);
  const enc = roundTrip('CSGetMatchStatsListRes', res);
  assert.ok(enc.bytes.length > 0, 'encode history tidak throw');
  assert.strictEqual(enc.obj.match_stats_list.length, 2);

  const detail = await withTimeout(
    byEndpoint.AccountMatchStats.handler({ match_id: 7001 }, ctx), 3000, 'detail');
  assert.strictEqual(detail.stats.kills, 5);
  assert.ok(roundTrip('CSGetAccountMatchStatsRes', detail).bytes.length > 0);
  const missing = await byEndpoint.AccountMatchStats.handler({ match_id: 999999 }, ctx);
  assert.deepStrictEqual(missing, { income: {}, stats: {} }, 'tidak tersimpan = kosong valid');
  const empty = await byEndpoint.GetMatchStatsHistory.handler({ account_id: 424242 }, ctx);
  assert.deepStrictEqual(empty, { match_stats_list: [] }, 'akun kosong = daftar kosong, bukan {}');

  // --- deteksi pack + pilihan room ---
  const roommaps = require(path.join(tree, 'src/tcp/_roommaps'));
  assert.deepStrictEqual(roommaps.roomBrMapChoices({ ff22_available_maps: [1, 3, 21] }), [1, 3, 21]);
  assert.deepStrictEqual(roommaps.roomBrMapChoices({}), [1], 'belum lapor = Bermuda saja');
  assert.deepStrictEqual(roommaps.roomBrMapChoices({ ff22_available_maps: [3] }), [1, 3]);
  assert.strictEqual(roommaps.resolveRoomMap({ game_mode: 1, map_id: 21 }, [[1, 21], [1]]).map_id, 1,
    'beda pack -> Bermuda satu bucket');
  assert.strictEqual(roommaps.resolveRoomMap({ game_mode: 1, map_id: 21 }, [[1, 21], [21]]).map_id, 21);
  assert.strictEqual(roommaps.resolveRoomMap({ game_mode: 15, map_id: 1 }, [[1]]).map_id, 1);

  const rule = require(path.join(tree, 'src/tcp/handlers/RoomCreateRule'));
  const host = { uid: 10000001, nickname: 'Kas', ff22_available_maps: [1, 3, 5] };
  const rulesRes = await rule.handler({}, { account: host, logger });
  const brMaps = [...new Set(rulesRes.room_create_rules
    .filter((r) => r.game_mode === 1).map((r) => r.map_id))].sort((a, b) => a - b);
  assert.deepStrictEqual(brMaps, [1, 3, 5], 'room hanya menawarkan map terunduh host');
  assert.ok(roundTrip('proto.RoomCreateRuleRes', rulesRes).bytes.length > 0);
  const noReport = await rule.handler({}, { account: { uid: 9 }, logger });
  assert.deepStrictEqual([...new Set(noReport.room_create_rules
    .filter((r) => r.game_mode === 1).map((r) => r.map_id))], [1]);

  // --- rooms runtime: create/join/changeAvailableMaps/start ---
  const rooms = require(path.join(tree, 'src/tcp/rooms'));
  const accHost = { uid: 2001, nickname: 'Host', selected_items: {} };
  const room = await rooms.create(accHost, {
    room_name: 'Tes Map', map_id: 21, game_mode: 1, group_mode: 3,
    max_member_num: 8, max_spectator_num: 2, room_type: 1,
    available_maps: [1, 21]
  });
  assert.strictEqual(room.map_id, 21, 'host terunduh 21 -> map dipertahankan');
  assert.deepStrictEqual(room.map_choices, [1, 21]);
  assert.deepStrictEqual(accHost.ff22_available_maps, [1, 21], 'laporan host diingat di akun');
  let info = rooms.toRoomInfo(room);
  const hostSeat = info.groups.flatMap((g) => g.members).find((m) => m.account_id === 2001);
  assert.deepStrictEqual(hostSeat.available_maps, [1, 21], 'playerInfo jujur, bukan palsu [21]');

  const accGuest = { uid: 2002, nickname: 'Guest', selected_items: {} };
  const joined = await rooms.join(accGuest, { room_id: room.id, available_maps: [1] });
  assert.deepStrictEqual(joined.joiner.available_maps, [1]);
  info = rooms.toRoomInfo(joined.room);
  const guestSeat = info.groups.flatMap((g) => g.members).find((m) => m.account_id === 2002);
  assert.deepStrictEqual(guestSeat.available_maps, [1], 'guest belum unduh tidak ditandai punya 21');

  // Guest selesai unduh 21 selagi di room -> handler 33.
  const changeHandler = require(path.join(tree, 'src/tcp/handlers/RoomChangeAvailableMaps'));
  assert.strictEqual(changeHandler.subcmd, 33);
  assert.strictEqual(changeHandler.resCmd, 34);
  const ntf = await withTimeout(changeHandler.handler(
    { room_id: room.id, available_maps: [1, 21] },
    { account: accGuest, logger }), 3000, 'changeAvailableMaps');
  assert.deepStrictEqual(ntf.available_maps, [1, 21]);
  assert.ok(roundTrip('tcp.RoomChangeAvailableMapsNtf', ntf).bytes.length > 0);
  let stored = await rooms.get(room.id);
  assert.strictEqual(stored.map_id, 21, 'semua terunduh -> map 21 tetap');

  // Anggota lain belum unduh bergabung -> start jatuh ke Bermuda.
  const accLate = { uid: 2003, nickname: 'Late', selected_items: {} };
  await rooms.join(accLate, { room_id: room.id, available_maps: [1, 3] });
  const started = await rooms.startMatch(2001, room.id);
  assert.strictEqual(started.room.map_id, 1, 'start beda pack -> Bermuda, tidak memaksa Late');

  // Host memilih map belum terunduh saat create -> Bermuda.
  await rooms.leave(2001).catch(() => null);
  const accHost2 = { uid: 2004, nickname: 'Host2', selected_items: {} };
  const room2 = await rooms.create(accHost2, {
    room_name: 'Tes2', map_id: 14, game_mode: 1, group_mode: 3,
    max_member_num: 8, room_type: 1, available_maps: [1]
  });
  assert.strictEqual(room2.map_id, 1, 'create map belum terunduh -> Bermuda');
  assert.deepStrictEqual(room2.map_choices, [1]);

  // Bucket matchmaking: pilihan sama+terunduh = bucket sama;
  // belum terunduh = bucket Bermuda (tidak terpecah dari Bermuda).
  const mm = require(path.join(tree, 'src/tcp/matchmaker'));
  if (typeof mm.modeKey === 'function' && typeof mm.canonicalBRMode === 'function') {
    const key = (map_ids, available_maps) => mm.modeKey(
      mm.canonicalBRMode({ game_mode: 1, match_mode: 2, map_ids, available_maps }));
    assert.strictEqual(key([5], [1]), key([1], [1]), 'belum unduh satu bucket Bermuda');
    assert.notStrictEqual(key([5], [1, 5]), key([1], [1]), 'terunduh bucket Remastered sendiri');
  }

  console.log('PASS replay-room-maps ' + VARIANT +
    ' history=2 detail=7001 brChoices=[1,3,5] roomMap=21->start1 createGate=1');
})().catch((e) => { console.error('FAIL', e && e.stack || e); process.exit(1); });

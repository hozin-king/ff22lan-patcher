'use strict';

/**
 * Replay/riwayat pertempuran (Profile -> History Record).
 * Identik di server-patch dan server-minimal-gm.
 *
 * Protokol terbukti dari endpoint_map.json + descriptor 1.70:
 *   GetMatchStatsHistory  AccountIDReq -> CSGetMatchStatsListRes
 *     (caller UIModelProfile::RequestHistoryRecord)
 *   AccountMatchStats     CSGetAccountMatchStatsReq
 *                         -> CSGetAccountMatchStatsRes
 *     (caller UIModelMatch::RequestMatchResultViaHTTP)
 * Tidak ada endpoint/tipe replay frame di endpoint_map, cmd_map,
 * maupun descriptor (hanya enum COW EReplayState/EReplayNodeShowType/
 * EMobileReplayErrorCode = rekaman lokal klien). Server tidak
 * menyimpan rekaman frame pertempuran; yang tersimpan adalah hasil
 * settlement di tabel match_results. Handler ini mengembalikan data
 * itu apa adanya (match_id/waktu/income/stats), bukan mengarang
 * protokol replay.
 *
 * Akar stuck loading yang ditutup di sini: handler bawaan
 * meneruskan stats_json/income_json mentah ke encoder proto.
 * Satu baris rusak (mis. field repeated bukan array) membuat
 * encode throw -> router next(err) -> klien tidak menerima respons
 * dan loading berputar selamanya; akun tanpa baris juga menerima
 * {} tanpa match_stats_list. Di sini setiap baris disanitasi ke
 * bentuk aman-proto, kegagalan satu baris tidak menggagalkan daftar,
 * dan respons selalu berbentuk benar walau kosong. Handler tidak
 * pernah throw dan tidak hang (query SQLite sinkron terbatas).
 *
 * Cloud (utils/socialCloud.js): sesudah match selesai
 * (AccountMatchStats dipanggil klien di layar hasil) metadata
 * match diunggah ke POST /v1/replay/upload; daftar cloud
 * (GET /v1/replay/list, diambil saat login) digabung ke
 * riwayat lokal di sini, baris lokal menang per match_id.
 * Match lokal yang belum ada di cloud diunggah susulan saat
 * riwayat dibuka. Offline: antre di socialCloud, riwayat
 * lokal tetap tampil, lobby tidak terblokir.
 */

let accountsDb = null;
try { accountsDb = require('../db/accounts'); } catch (_) { accountsDb = null; }
const { requireAccount } = require('./_shared');

const MAX_HISTORY = 30;

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function uint(v) { return Math.max(0, Math.trunc(num(v))); }
function int(v) { return Math.trunc(num(v)); }
function str(v) { return typeof v === 'string' ? v.slice(0, 128) : ''; }
function bool(v) { return !!v; }
function uintList(v) {
  return (Array.isArray(v) ? v : []).slice(0, 64).map(uint);
}

function parseJson(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch (_) { return null; }
}

/** Baris scoreboard TeammateStats yang aman di-encode. */
function sanitizeTeammate(t) {
  if (!t || typeof t !== 'object') return null;
  return {
    account_id: uint(t.account_id), nickname: str(t.nickname),
    kills: uint(t.kills), avatar_id: uint(t.avatar_id),
    banner_id: uint(t.banner_id), head_pic: uint(t.head_pic),
    clan_name: str(t.clan_name), season_rank: uint(t.season_rank),
    level: uint(t.level), has_elite_pass: bool(t.has_elite_pass),
    badge_id: uint(t.badge_id), badge_cnt: uint(t.badge_cnt),
    show_rank: bool(t.show_rank), lock_region: str(t.lock_region),
    damage: uint(t.damage), deads: uint(t.deads != null ? t.deads : t.deaths),
    score: uint(t.score), assists: uint(t.assists), rank: uint(t.rank),
    survival_time: uint(t.survival_time), liked: uint(t.liked)
  };
}
function teammateList(v) {
  return (Array.isArray(v) ? v : []).slice(0, 64)
    .map(sanitizeTeammate).filter(Boolean);
}

/** proto.MatchStats: hanya field skalar/list terbukti, semua ter-sanitasi. */
function sanitizeStats(st, row, uid) {
  const s = st && typeof st === 'object' ? st : {};
  const win = bool(row.win || s.is_survive);
  return {
    account_id: uint(s.account_id) || uid,
    group_id: uint(s.group_id),
    survival_time: uint(s.survival_time),
    rank: uint(s.rank) || (win ? 1 : 2),
    kills: uint(s.kills != null ? s.kills : row.kills),
    damage: uint(s.damage),
    moving_distance: uint(s.moving_distance),
    revival_count: uint(s.revival_count),
    vehicle_kills: uint(s.vehicle_kills),
    headshot_count: uint(s.headshot_count),
    headshot_kills: uint(s.headshot_kills),
    knockdown_count: uint(s.knockdown_count),
    pickup_count: uint(s.pickup_count),
    assists: uint(s.assists),
    is_survive: win,
    out_index: uint(s.out_index),
    ranking_points: int(s.ranking_points),
    down_count: uint(s.down_count),
    achievements: uintList(s.achievements),
    kill_bots: uint(s.kill_bots),
    avatar_id: uint(s.avatar_id),
    teammates: teammateList(s.teammates),
    opponents: teammateList(s.opponents),
    group_mode: uint(s.group_mode),
    match_mode: uint(s.match_mode) || 1,
    player_count: uint(s.player_count),
    banner_id: uint(s.banner_id),
    head_pic: uint(s.head_pic),
    clan_name: str(s.clan_name),
    level: uint(s.level),
    season_rank: uint(s.season_rank),
    game_mode: uint(s.game_mode) || 1,
    map_id: uint(s.map_id),
    has_elite_pass: bool(s.has_elite_pass),
    badge_id: uint(s.badge_id),
    badge_cnt: uint(s.badge_cnt),
    clothes_id: uintList(s.clothes_id),
    liked: uint(s.liked),
    real_player_rank: uint(s.real_player_rank),
    real_player_count: uint(s.real_player_count),
    show_rank: bool(s.show_rank),
    pet_id: uint(s.pet_id),
    pet_name: str(s.pet_name),
    difficulty: uint(s.difficulty),
    deaths: uint(s.deaths != null ? s.deaths : row.deaths),
    mvp_count: uint(s.mvp_count),
    double_kills: uint(s.double_kills),
    triple_kills: uint(s.triple_kills),
    four_kills: uint(s.four_kills),
    teams_game_point: uintList(s.teams_game_point),
    battle_time: uint(s.battle_time),
    battle_tags: uintList(s.battle_tags)
  };
}

/** proto.MatchIncome skalar terbukti; detail bersarang dibuang aman. */
function sanitizeIncome(inc, row) {
  const s = inc && typeof inc === 'object' ? inc : {};
  return {
    exp: uint(s.exp != null ? s.exp : row.xp),
    coins: uint(s.coins != null ? s.coins : row.coins),
    rank_points: int(s.rank_points != null ? s.rank_points : row.rank_points),
    kill_points: uint(s.kill_points),
    damage_points: uint(s.damage_points),
    level_before: uint(s.level_before),
    level_after: uint(s.level_after),
    exp_before: uint(s.exp_before),
    exp_after: uint(s.exp_after),
    coins_before: uint(s.coins_before),
    coins_after: uint(s.coins_after),
    ranking_points_delta: int(s.ranking_points_delta),
    ranking_points_before: int(s.ranking_points_before),
    ranking_points_after: int(s.ranking_points_after),
    rank_before: uint(s.rank_before),
    rank_after: uint(s.rank_after),
    is_rank: bool(s.is_rank)
  };
}

function rowsFor(uid, limit, matchId) {
  if (!accountsDb || !accountsDb.db || !uid) return [];
  try {
    if (matchId) {
      return accountsDb.db.prepare(
        'SELECT match_id, account_id, coins, kills, deaths, win, rank_points, xp, ' +
        'income_json, stats_json, settled_at FROM match_results ' +
        'WHERE account_id = ? AND match_id = ? LIMIT 1'
      ).all(uid, String(matchId));
    }
    return accountsDb.db.prepare(
      'SELECT match_id, account_id, coins, kills, deaths, win, rank_points, xp, ' +
      'income_json, stats_json, settled_at FROM match_results ' +
      'WHERE account_id = ? ORDER BY settled_at DESC LIMIT ?'
    ).all(uid, Math.max(1, Math.min(MAX_HISTORY, limit || MAX_HISTORY)));
  } catch (_) { return []; }
}

function toMatchAccountStats(row, uid) {
  const matchId = Number(row && row.match_id) || 0;
  if (!matchId) return null;
  const settledMs = num(row.settled_at) > 1e11
    ? num(row.settled_at) : num(row.settled_at) * 1000;
  const endTime = Math.floor((settledMs || Date.now()) / 1000);
  const stats = sanitizeStats(parseJson(row.stats_json), row, uid);
  const duration = Math.max(15, stats.survival_time || 60);
  return {
    match_id: matchId,
    account_id: uid,
    create_time: Math.max(1, endTime - duration),
    end_time: endTime,
    income: sanitizeIncome(parseJson(row.income_json), row),
    stats
  };
}

function buildHistory(uid, limit = MAX_HISTORY) {
  const out = [];
  for (const row of rowsFor(uid, limit)) {
    try {
      const item = toMatchAccountStats(row, uid);
      if (item) out.push(item);
    } catch (_) { /* satu baris rusak tidak menggagalkan daftar */ }
  }
  return out;
}

function socialCloud() {
  try { return require('../utils/socialCloud'); } catch (_) { return null; }
}

/** Metadata replay cloud dari item riwayat lokal (data yang memang ada). */
function metadataFromItem(item) {
  const st = (item && item.stats) || {};
  const inc = (item && item.income) || {};
  return {
    match_id: item.match_id,
    game_mode: st.game_mode, match_mode: st.match_mode, map_id: st.map_id,
    win: !!st.is_survive, rank: st.rank, kills: st.kills,
    deaths: st.deaths, damage: st.damage,
    survival_time: st.survival_time, battle_time: st.battle_time,
    create_time: item.create_time, end_time: item.end_time,
    coins: inc.coins, xp: inc.exp, rank_points: inc.rank_points,
    stats: st, income: inc, source: 'ff22lan'
  };
}

/** Metadata cloud -> bentuk MatchAccountStats yang sama dengan lokal. */
function cloudItemToStats(meta, uid) {
  return toMatchAccountStats({
    match_id: meta.match_id, kills: meta.kills, deaths: meta.deaths,
    win: meta.win ? 1 : 0, coins: meta.coins, xp: meta.xp,
    rank_points: meta.rank_points,
    settled_at: meta.end_time || meta.settled_at || meta.create_time || 0,
    stats_json: JSON.stringify(meta.stats || meta),
    income_json: JSON.stringify(meta.income || {})
  }, uid);
}

/** Riwayat lokal + cloud (cache login), lokal menang per match_id. */
function buildHistoryMerged(uid, limit = MAX_HISTORY) {
  const local = buildHistory(uid, limit);
  const sc = socialCloud();
  const cloud = sc ? sc.cachedReplays(uid) : null;
  if (!cloud || !cloud.length) return local;
  const seen = new Set(local.map((i) => i.match_id));
  const merged = [...local];
  for (const meta of cloud) {
    if (!meta || seen.has(Number(meta.match_id))) continue;
    try {
      const item = cloudItemToStats(meta, uid);
      if (item) { merged.push(item); seen.add(item.match_id); }
    } catch (_) { /* satu metadata rusak tidak menggagalkan daftar */ }
  }
  merged.sort((a, b) => b.end_time - a.end_time);
  return merged.slice(0, Math.max(1, Math.min(MAX_HISTORY, limit || MAX_HISTORY)));
}

async function handleGetMatchStatsHistory(reqObj, ctx) {
  try {
    const account = requireAccount(ctx);
    const targetId = uint(reqObj && reqObj.account_id) ||
      uint(account && (account.uid || account.account_id));
    const ownUid = uint(account && (account.uid || account.account_id));
    const list = targetId ? buildHistoryMerged(targetId) : [];
    // Riwayat sendiri: segarkan daftar cloud + unggah susulan match
    // lokal yang belum ada di cloud (fire-and-forget, antre offline).
    const sc = socialCloud();
    if (sc && account && targetId && targetId === ownUid) {
      const cloud = sc.cachedReplays(ownUid);
      if (cloud == null) {
        sc.refreshReplaysSoon(account);
      } else {
        const cloudIds = new Set(cloud.map((m) => Number(m.match_id)));
        for (const item of buildHistory(ownUid)) {
          if (!cloudIds.has(item.match_id)) {
            sc.uploadReplaySoon(account, metadataFromItem(item));
          }
        }
        sc.refreshReplaysSoon(account);
      }
    }
    if (ctx && ctx.logger) {
      ctx.logger.info('[replay] GetMatchStatsHistory target=' + targetId +
        ' count=' + list.length);
    }
    return { match_stats_list: list };
  } catch (e) {
    if (ctx && ctx.logger) ctx.logger.warn('[replay] history gagal: ' + e.message);
    return { match_stats_list: [] };
  }
}

async function handleAccountMatchStats(reqObj, ctx) {
  try {
    const account = requireAccount(ctx);
    const uid = uint(account && (account.uid || account.account_id));
    const matchId = uint(reqObj && reqObj.match_id);
    if (uid && matchId) {
      const rows = rowsFor(uid, 1, matchId);
      const item = rows.length ? toMatchAccountStats(rows[0], uid) : null;
      if (item) {
        // Layar hasil match: metadata replay naik ke cloud
        // (antre bila offline, tidak menahan respons hasil).
        const sc = socialCloud();
        if (sc && account) sc.uploadReplaySoon(account, metadataFromItem(item));
        return { income: item.income, stats: item.stats };
      }
    }
    // Belum settle / tidak tersimpan: bentuk benar kosong, bukan hang.
    return { income: {}, stats: {} };
  } catch (e) {
    if (ctx && ctx.logger) ctx.logger.warn('[replay] AccountMatchStats gagal: ' + e.message);
    return { income: {}, stats: {} };
  }
}

module.exports = {
  endpoints: [
    {
      endpoint: 'GetMatchStatsHistory',
      reqType: 'AccountIDReq',
      resType: 'CSGetMatchStatsListRes',
      handler: handleGetMatchStatsHistory
    },
    {
      endpoint: 'AccountMatchStats',
      reqType: 'CSGetAccountMatchStatsReq',
      resType: 'CSGetAccountMatchStatsRes',
      handler: handleAccountMatchStats
    }
  ],
  buildHistory,
  buildHistoryMerged,
  metadataFromItem,
  sanitizeStats,
  sanitizeIncome
};

'use strict';

/**
 * MATCHMAKING / START  (MatchmakingStartReq -> MatchmakingStartNtf)
 *
 * Klien mengirim START dan RETRY sampai dijawab; antrean + START_NTF
 * (cmd 11) langsung, match menyusul via MatchmakingSussNtf.
 *
 * OVERLAY Minimal+GM v2.40 Bermuda Remastered tergerbang bukti:
 * pilihan map utuh (map_ids) + pack terdownload (available_maps)
 * diteruskan apa adanya. Pilihan TUNGGAL map5 NeoParadise / map21
 * NeoParadise_MAX hanya dihormati bila ada di available_maps;
 * belum download/tidak lapor -> fallback Bermuda klasik tercatat.
 * Bucket ranked per map final supaya host/guest pilihan sama satu
 * antrean. Picker/download client-side, tanpa kartu menu baru, dan
 * matchserver tetap world Bermuda klasik (bukan klaim playable
 * Remastered). Mode lain persis stock.
 */

const { EProtocol, EMatchmaking } = require('../protocol');
const matchmaker = require('../matchmaker');
const groups = require('../groups');
const roommaps = require('../_roommaps');
const { logEvent } = require('../../utils/eventLog');

async function handler(reqObj, ctx) {
  const gameMode = reqObj.game_mode || 1;
  const matchMode = reqObj.match_mode || 1;
  const rankedLan = matchmaker.isBRRankedLan({
    game_mode: gameMode, match_mode: matchMode
  });
  // available_maps req menang; kosong -> catatan anggota lobby
  // terakhir yang klien laporkan (GroupCreate/Accept/ChangeAvailableMaps).
  let availableMaps = matchmaker.sanitizeMapIds(reqObj.available_maps);
  if (!availableMaps.length && Number(gameMode) === 1) {
    try {
      const group = await groups.getByAccount(ctx.account.uid);
      const me = group && Array.isArray(group.members)
        ? group.members.find((m) => Number(m.account_id) === Number(ctx.account.uid))
        : null;
      if (me) availableMaps = matchmaker.sanitizeMapIds(me.available_maps);
    } catch (_) { /* tanpa catatan lobby: available tetap kosong */ }
  }
  roommaps.rememberDownloaded(ctx.account, availableMaps);
  const mapIds = matchmaker.sanitizeMapIds(reqObj.map_ids);
  const mode = {
    map_id: mapIds[0] || 1,
    map_ids: mapIds.length ? mapIds : [1],
    available_maps: availableMaps,
    game_mode: gameMode,
    match_mode: matchMode,
    difficulty: rankedLan ? 0 : (reqObj.difficulty || 0),
    group_mode: rankedLan ? 0 : (reqObj.group_mode != null ? Number(reqObj.group_mode) : 0)
  };
  const choice = Number(gameMode) === 1
    ? matchmaker.resolveBermudaChoice(mode) : null;
  // Awaited: START_NTF tidak mendahului tulis antrean; CANCEL cepat
  // sesudahnya tidak dihidupkan lagi oleh hset telat.
  // localAddress socket = alamat server klien ini (host 127.0.0.1 /
  // guest IP LAN host), full offline tanpa syarat internet.
  await matchmaker.enqueue(ctx.account, ctx.gateway, mode, 0, ctx.localAddress || '');
  logEvent('matchmaking', 'start', {
    uid: ctx.account.uid, game_mode: mode.game_mode,
    match_mode: mode.match_mode, ranked_lan: rankedLan,
    map_ids: mode.map_ids, available_maps: availableMaps,
    candidates: choice ? choice.candidates : [],
    final: choice ? choice.final : mode.map_id,
    fallback: choice ? choice.fallback : false,
    reason: choice ? choice.reason : ''
  });
  if (rankedLan) {
    // BR Ranked: host lokal/LAN server bawaan, online maupun
    // offline; probe internet latar, antrean tidak menunggunya.
    try {
      const sc = require('../../utils/socialCloud');
      ctx.logger.info(sc.rankedNetLog(ctx.account.uid));
      sc.probeInternetSoon(ctx.account);
    } catch (_) { /* log/probe tidak memblokir antrean */ }
  }
  ctx.logger.info(
    `[tcp] MatchmakingStart uid=${ctx.account.uid} game_mode=${mode.game_mode} `
    + `map_ids=[${mode.map_ids.join(',')}] available_maps=[${availableMaps.join(',')}] `
    + `candidates=[${choice ? choice.candidates.join(',') : ''}] `
    + `final=${choice ? choice.final : mode.map_id} fallback=${choice ? choice.fallback : false} `
    + `match_mode=${mode.match_mode} -> START_NTF`
  );
  return {
    map_ids: rankedLan && choice ? [choice.final] : mode.map_ids,
    game_mode: mode.game_mode,
    difficulty: mode.difficulty,
    match_mode: mode.match_mode,
    avg_wait_time_sec: rankedLan ? matchmaker.BR_RANKED_AVG_WAIT_SEC : 15
  };
}

module.exports = {
  protocol: EProtocol.MATCHMAKING,
  subcmd: EMatchmaking.START,
  reqType: 'MatchmakingStartReq',
  resType: 'MatchmakingStartNtf',
  resCmd: EMatchmaking.START_NTF,
  handler
};

'use strict';

/**
 * Deteksi pack map terunduh per pemain + pilihan map room/custom.
 * Identik di server-patch dan server-minimal-gm.
 *
 * Sumber deteksi (mekanisme existing, bukan karangan): klien 1.70
 * melaporkan available_maps (map yang pack-nya sudah terunduh) di
 * GroupCreate/GroupJoin/GroupAccept/GroupChangeAvailableMaps,
 * MatchmakingStart, RoomCreateReq.available_maps (field 16),
 * RoomJoinReq.available_maps (field 9) dan
 * RoomChangeAvailableMapsReq (ROOM subcmd 33). Sebelum overlay ini
 * laporan room dibuang: rooms.memberFromAccount tidak menyimpan
 * available_maps dan playerInfo memalsukan [room.map_id] untuk semua
 * anggota, jadi host tidak pernah tahu map lain yang sudah terunduh
 * dan anggota yang belum unduh tampak sudah punya pack-nya.
 *
 * Katalog BR terbukti dari _mapcatalog.js (server-patch) /
 * gamemode_and_map_config: map BR = 1,3,4,5,14,21. Bermuda (1)
 * selalu pilihan dasar. Map lain HANYA ditawarkan bila ada di
 * available_maps pemain/host; belum terunduh tidak ditawarkan,
 * tidak dipaksa, dan tidak ditandai seolah terunduh.
 * Pilihan room yang tidak dimiliki semua anggota yang melapor
 * jatuh ke Bermuda (satu bucket, tidak memecah anggota beda pack),
 * sama seperti gating Remastered 5/21 di matchmaker.
 * Batas jujur: menawarkan map != bukti world/nav map itu playable
 * di matchserver (hanya Bermuda terbukti); ini deteksi+pilihan.
 */

const BR_MAP_IDS = Object.freeze([1, 3, 4, 5, 14, 21]);
const BERMUDA_MAP = 1;
const KNOWN_MAP_IDS = new Set([...BR_MAP_IDS, 2, 6, 7, 8, 9, 10, 11, 12, 13, 15, 17, 18, 19]);

function normalizeMapIds(list) {
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const id = Number(v);
    if (!Number.isInteger(id) || id <= 0 || id === 99) continue;
    if (!KNOWN_MAP_IDS.has(id)) continue;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

function isBrMap(mapId) { return BR_MAP_IDS.includes(Number(mapId)); }

/** Ingat laporan available_maps terakhir di dokumen akun +
 * sinkron daftar pack terunduh ke cloud (POST /v1/maps/sync,
 * fire-and-forget/antre offline di socialCloud; hanya untuk akun
 * yang sudah auth gateway, jadi tes/unit tidak menembak cloud). */
function rememberDownloaded(account, list) {
  const clean = normalizeMapIds(list);
  if (account && clean.length) {
    account.ff22_available_maps = clean;
    try {
      require('../utils/socialCloud').syncDownloadedMapsSoon(account, clean);
    } catch (_) { /* cloud tidak boleh menggagalkan room */ }
  }
  return clean;
}

/** Pack terunduh pemain: laporan eksplisit menang, lalu ingatan akun. */
function downloadedFor(account, explicit) {
  const fromReq = normalizeMapIds(explicit);
  if (fromReq.length) return fromReq;
  return normalizeMapIds(account && account.ff22_available_maps);
}

/**
 * Pilihan map BR room untuk host ini: Bermuda selalu ada, map lain
 * hanya yang pack-nya sudah terunduh menurut laporan host.
 * Belum pernah melapor -> [1] saja (tidak mengarang unduhan).
 */
function roomBrMapChoices(account, explicit) {
  const downloaded = new Set(downloadedFor(account, explicit));
  downloaded.add(BERMUDA_MAP);
  return BR_MAP_IDS.filter((id) => downloaded.has(id));
}

/**
 * Irisan pack terunduh anggota yang melapor (kosong = tidak melapor,
 * tidak memveto). Null bila tidak ada yang melapor.
 */
function commonDownloaded(lists) {
  let common = null;
  for (const l of Array.isArray(lists) ? lists : []) {
    const clean = normalizeMapIds(l);
    if (!clean.length) continue;
    common = common === null ? [...clean] : common.filter((id) => clean.includes(id));
  }
  return common;
}

/**
 * Keputusan map room: BR map hanya dipertahankan bila semua anggota
 * yang melapor punya pack-nya; selain itu fallback Bermuda tercatat.
 * Mode non-BR (CS/TDM/Training/LoneWolf) tidak diubah.
 */
function resolveRoomMap(room, memberLists) {
  const gameMode = Number(room && room.game_mode) || 0;
  const wanted = Number(room && room.map_id) || 0;
  if (gameMode !== 1) return { map_id: wanted, fallback: false, reason: 'non-br' };
  if (!isBrMap(wanted)) {
    return { map_id: BERMUDA_MAP, fallback: wanted !== BERMUDA_MAP, reason: 'unknown-br-map-bermuda' };
  }
  if (wanted === BERMUDA_MAP) return { map_id: BERMUDA_MAP, fallback: false, reason: 'bermuda' };
  const common = commonDownloaded(memberLists);
  if (common && common.includes(wanted)) {
    return { map_id: wanted, fallback: false, reason: 'downloaded-by-all-reported' };
  }
  return {
    map_id: BERMUDA_MAP, fallback: true,
    reason: common ? 'not-downloaded-by-all-members' : 'available-not-reported'
  };
}

module.exports = {
  BR_MAP_IDS, BERMUDA_MAP, normalizeMapIds, isBrMap,
  rememberDownloaded, downloadedFor, roomBrMapChoices,
  commonDownloaded, resolveRoomMap
};

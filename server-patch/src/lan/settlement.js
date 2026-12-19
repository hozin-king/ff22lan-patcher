'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { encode } = require('../bus/proto');
const { getBus } = require('../bus/instance');
const { getRepo } = require('../db/repo');
const logger = require('../logger');
const { handleMatchResult } = require('../servers/settlement');
const { logEvent } = require('../utils/eventLog');

function startSettlement(dir) {
  const bus = getBus();
  const repo = getRepo();
  let reading = false;
  let dirReady = false;
  async function drain() {
    if (reading) return;
    reading = true;
    try {
      if (!dirReady) {
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        dirReady = true;
      }
      for (const name of await fs.readdir(dir)) {
        if (!/^\.result-[0-9]+\.json$/.test(name)) continue;
        const file = path.join(dir, name);
        let entry;
        try {
          entry = JSON.parse(await fs.readFile(file, 'utf8'));
          if (!entry.result?.match_id || !Array.isArray(entry.result.players) || !entry.meta) {
            throw new Error('Invalid local match result');
          }
        } catch (error) {
          logger.warn(`[settlement] unreadable file ${name}: ${error.message}`);
          await fs.rename(file, file + '.invalid');
          continue;
        }
        await bus.setKey(`match:meta:${entry.result.match_id}`, JSON.stringify(entry.meta), 3600);
        await handleMatchResult({ payload: encode('MatchResult', entry.result) }, repo, bus);
        // Match selesai: metadata replay tiap pemain naik ke cloud
        // (POST /v1/replay/upload; antre offline, settlement jalan terus).
        try {
          const sc = require('../utils/socialCloud');
          const meta = entry.meta || {};
          for (const pl of entry.result.players.slice(0, 64)) {
            if (!pl.account_id) continue;
            sc.uploadReplaySoon({ uid: pl.account_id }, {
              match_id: entry.result.match_id,
              game_mode: meta.game_mode, match_mode: meta.match_mode,
              map_id: meta.map_id, win: !!pl.win,
              rank: pl.rank, kills: pl.kills, deaths: pl.deaths,
              damage: pl.damage, coins: pl.coins, xp: pl.xp,
              battle_time: meta.duration_ms
                ? Math.floor(Number(meta.duration_ms) / 1000) : undefined,
              end_time: Math.floor(Date.now() / 1000),
              source: 'settlement'
            });
          }
        } catch (_) { /* cloud tidak boleh menggagalkan settlement */ }
        try {
          // Log pertempuran v2.36: damage = TOTAL per pemain dari
          // settlement (bukan per-hit), result = menang/kalah akhir.
          // Best-effort async; gagal log tidak menggagalkan settlement.
          const meta = entry.meta || {};
          for (const pl of entry.result.players.slice(0, 64)) {
            logEvent('battle', 'damage', {
              match_id: entry.result.match_id, uid: pl.account_id,
              damage_total: pl.damage || 0, kills: pl.kills || 0,
              deaths: pl.deaths || 0, win: !!pl.win
            });
          }
          logEvent('battle', 'result', {
            match_id: entry.result.match_id,
            players: entry.result.players.slice(0, 64).map((pl) => ({
              uid: pl.account_id, kills: pl.kills || 0,
              deaths: pl.deaths || 0, damage_total: pl.damage || 0,
              win: !!pl.win, coins: pl.coins || 0, xp: pl.xp || 0
            })),
            game_mode: meta.game_mode, match_mode: meta.match_mode,
            map_id: meta.map_id, winner_team: meta.winner_team,
            duration_ms: meta.duration_ms, end_type: meta.end_type
          });
        } catch (_) { /* log tidak boleh mengganggu settlement */ }
        await fs.unlink(file);
      }
    } catch (error) {
      // Folder hilang di tengah jalan: buat lagi pada drain berikutnya.
      if (error && error.code === 'ENOENT') dirReady = false;
      logger.warn(`[settlement] embedded retry: ${error.message}`);
    } finally {
      reading = false;
    }
  }
  // Overlay optimasi: dulu poll mkdir+readdir tiap 1,5 detik selamanya
  // (40 bangun CPU + operasi fs per menit walau tidak ada match). Sekarang
  // fs.watch membangunkan drain ±750 ms sesudah berkas hasil muncul
  // (setara latensi rata-rata poll lama, maks 1,5 dtk), plus poll fallback
  // 15 detik bila watch tidak tersedia/gagal. Urutan dan isi drain sama.
  let debounce = null;
  const schedule = () => {
    if (debounce) return;
    debounce = setTimeout(() => { debounce = null; void drain(); }, 750);
    if (debounce.unref) debounce.unref();
  };
  let watcher = null;
  const tryWatch = () => {
    if (watcher) return;
    try {
      watcher = fsSync.watch(dir, schedule);
      watcher.on('error', () => { try { watcher.close(); } catch (_) {} watcher = null; });
      if (watcher.unref) watcher.unref();
    } catch (_) {
      watcher = null; // folder belum ada: dipasang sesudah drain pertama
    }
  };
  tryWatch();
  const timer = setInterval(drain, 15000);
  timer.unref();
  void drain().then(tryWatch, tryWatch);
  return timer;
}

module.exports = { startSettlement };

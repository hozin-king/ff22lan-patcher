'use strict';

// OVERLAY v2.34 + v2.36 log pertempuran: log kejadian in-game + sisi
// server (player/login/lobby/matchmaking/match/mic/network/activity)
// dan pertempuran (battle: start/kill/death/damage/spectate/result)
// lokal, dibuka di portal /events/event-log (viewer + unduh teks/JSON
// untuk dikirim ke Stella). File JSONL di folder data server (di luar
// pohon kode, tidak tertimpa overlay). Berkas yang sama dipakai
// overlay penuh dan Minimal+GM.
//
// Sumber pertempuran nyata, bukan karangan:
// - death/kill/spectate: baris matchserver `cmd=107 DEAD victim=..
//   killer=.. weapon=.. observe=.. pending=..` yang sudah masuk
//   ff22-full.log lewat drain supervisor; diimpor terbatas (ekor
//   256 KB) hanya saat viewer dibuka sesudah match, dedupe, async
//   buffered seperti kejadian lain. Tanpa polling selama match.
// - damage/result: total damage + kills/deaths/win per pemain dari
//   settlement (PlayerResult), dicatat overlay penuh; damage per-hit
//   tidak dicatat (ringan, tidak membuat lag).
// - start: RoomStart/matchmaker saat match terbentuk.
//
// SATU TEMPAT (audit log): viewer /events/event-log (bawaan hanya
// yang penting) + unduhan ringkas /events/log.txt (error/mic/player/
// battle/match/login penting, satu berkas untuk dikirim ke Stella).
// battle-log.txt + event-log.json tetap ada untuk kompatibilitas.
// Kejadian rutin berulang persis (login-desc/splash/activity/network
// dsb.) dalam 10 dtk diredam + dihitung (suppressed), TIDAK untuk
// mic/player/battle/error: itu selalu dicatat apa adanya.
//
// Ringan & aman: async buffered (antre di memori, flush berkala pakai
// appendFile non-blocking), ring buffer 500 kejadian terakhir,
// antre dibatasi (kelebihan dibuang + dihitung), rotasi 1 MB, dan
// SEMUA kegagalan log ditelan — log tidak boleh membuat lag/crash
// server atau match. TIDAK merekam isi suara mic.
// Kunci/token/secret/password/audio disensor.
const fs = require('fs');
const path = require('path');

const CATEGORIES = new Set(['login', 'lobby', 'matchmaking', 'match', 'mic', 'network', 'activity', 'player', 'battle', 'social']);
const MIC_EVENTS = new Set(['on', 'off', 'join', 'leave', 'error']);
const BATTLE_EVENTS = new Set(['start', 'kill', 'death', 'damage', 'spectate', 'result', 'match_end', 'like']);
const MAX_BYTES = 1024 * 1024;
const RING_MAX = 500;
const QUEUE_MAX = 1000;
const FLUSH_MS = 1000;
const FLUSH_ROWS = 50;
const DEAD_SCAN_BYTES = 256 * 1024;
const DEAD_DEDUPE_MAX = 2000;

const ring = [];
const deadSeen = new Set();
let queue = [];
let dropped = 0;
let suppressed = 0;
let lastRoutineKey = '';
let lastRoutineAt = 0;
let flushing = false;
let timer = null;
let ringLoaded = false;

function logFile() {
  const dir = process.env.FF22_DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(dir, 'event-log.jsonl');
}

function redact(value, key) {
  if (key && /token|secret|password|passwd|key|auth|jwt|code|audio|pcm|voice|sound/i.test(key)) return '[disensor]';
  if (typeof value === 'string') {
    return value
      .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[jwt-disensor]')
      .replace(/\b[0-9a-f]{32,}\b/gi, '[hex-disensor]')
      .slice(0, 200);
  }
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, ''));
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).slice(0, 20)) out[k] = redact(value[k], k);
    return out;
  }
  return value;
}

function scheduleFlush() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; flush(); }, FLUSH_MS);
  if (timer.unref) timer.unref();
}

// Flush async: tidak memblokir event loop; gagal = baris dibuang diam.
function flush() {
  if (flushing || !queue.length) return Promise.resolve(false);
  flushing = true;
  const rows = queue;
  queue = [];
  const file = logFile();
  return new Promise((resolve) => {
    try {
      fs.mkdir(path.dirname(file), { recursive: true }, () => {
        fs.stat(file, (err, st) => {
          const write = () => fs.appendFile(file, rows.join(''), () => { flushing = false; resolve(true); });
          if (!err && st.size > MAX_BYTES) fs.rename(file, file + '.1', () => write());
          else write();
        });
      });
    } catch (_) {
      flushing = false;
      resolve(false);
    }
  });
}

function deadKey(detail, t) {
  return [t || '', detail.victim, detail.killer, detail.weapon, detail.observe].join('|');
}

// Muat ekor event-log.jsonl sekali (restart server) agar viewer tetap
// memuat kejadian sebelum restart + dedupe impor DEAD tidak dobel.
function ensureRingLoaded() {
  if (ringLoaded) return;
  ringLoaded = true;
  try {
    const lines = fs.readFileSync(logFile(), 'utf8').trim().split('\n').filter(Boolean);
    for (const line of lines.slice(-RING_MAX)) {
      try {
        const row = JSON.parse(line);
        if (!row || !row.category || !row.event) continue;
        ring.push(row);
        if (row.category === 'battle' && row.event === 'death' && row.detail
            && row.detail.source === 'matchserver') {
          deadSeen.add(deadKey(row.detail, row.t));
        }
      } catch (_) { /* baris rusak dilewati */ }
    }
    if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
  } catch (_) { /* belum ada berkas: mulai kosong */ }
}

function pushRow(row) {
  ring.push(row);
  if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
  if (queue.length >= QUEUE_MAX) { dropped++; return true; }
  queue.push(JSON.stringify(row) + '\n');
  if (queue.length >= FLUSH_ROWS) flush();
  else scheduleFlush();
  return true;
}

// Penting = selalu tampil di viewer bawaan + log.txt ringkas:
// mic/player/battle utuh, error/gagal apa pun, match terbentuk/mulai/
// hasil, dan login (bukan splash/login-desc rutin).
function isImportant(row) {
  if (!row) return false;
  if (row.category === 'mic' || row.category === 'player'
      || row.category === 'battle' || row.category === 'social') return true;
  const ev = String(row.event || '').toLowerCase();
  if (/error|fail|gagal|crash|exception|timeout|offline/.test(ev)) return true;
  if (row.category === 'match'
      && /formed|start|result|end|handoff/.test(ev)) return true;
  if (row.category === 'matchmaking' && /formed|start|fail/.test(ev)) return true;
  if (row.category === 'login' && !/splash|desc/.test(ev)) return true;
  return false;
}

function logEvent(category, event, detail) {
  try {
    if (!CATEGORIES.has(category)) return false;
    const ev = String(event || '').slice(0, 60);
    if (category === 'mic' && !MIC_EVENTS.has(ev)) return false;
    if (category === 'battle' && !BATTLE_EVENTS.has(ev)) return false;
    ensureRingLoaded();
    const clean = redact(detail || {});
    const row = { t: new Date().toISOString(), category, event: ev, detail: clean };
    // Redam duplikat rutin persis (polling lobby/activity/splash):
    // baris pertama tetap, pengulangan <10 dtk hanya dihitung.
    // mic/player/battle/error tidak pernah diredam.
    if (!isImportant(row)) {
      const key = category + ':' + ev + ':' + JSON.stringify(clean);
      const now = Date.now();
      if (key === lastRoutineKey && now - lastRoutineAt < 10000) {
        suppressed++;
        return true;
      }
      lastRoutineKey = key;
      lastRoutineAt = now;
    }
    return pushRow(row);
  } catch (_) {
    return false; // log tidak boleh mengganggu game/server/match
  }
}

// --- impor death/kill/spectate dari log matchserver -----------------

function parseDeadLine(line) {
  const m = /cmd=107 DEAD victim=(0x[0-9a-fA-F]+|\d+) killer=(0x[0-9a-fA-F]+|\d+) weapon=(\d+) observe=(0x[0-9a-fA-F]+|\d+) pending=(true|false)/.exec(String(line || ''));
  if (!m) return null;
  const num = (s) => Number(s);
  const victim = num(m[1]); const killer = num(m[2]);
  const weapon = num(m[3]); const observe = num(m[4]);
  const ts = /^(\d{4}-\d{2}-\d{2}T[0-9:.+-]+)/.exec(String(line));
  return {
    t: ts ? ts[1] : new Date().toISOString(),
    detail: {
      victim, killer, weapon, observe,
      spectate_target: observe,
      observe_is_killer: killer !== 0 && observe === killer,
      pending: m[5] === 'true',
      source: 'matchserver'
    }
  };
}

// Like penonton in-match: klien mengirim RUDP_OBSERVER_LIKE cmd=365,
// matchserver asli tidak menanganinya (handleUnknown hanya menulis log
// mentah). Impor baris itu sebagai kejadian battle:like agar tercatat
// dan bisa dikirim ke Stella. Format payload belum terbukti, jadi
// payload hex disimpan apa adanya (pendek) tanpa menebak target.
function parseLikeLine(line) {
  const m = /UNHANDLED cmd=365\b[^\n]*?\blen=(\d+) payload=([0-9a-fA-F]*)/.exec(String(line || ''));
  if (!m) return null;
  const ts = /^(\d{4}-\d{2}-\d{2}T[0-9:.+-]+)/.exec(String(line));
  return {
    t: ts ? ts[1] : new Date().toISOString(),
    detail: {
      cmd: 365, len: Number(m[1]), payload: m[2].slice(0, 64),
      source: 'matchserver'
    }
  };
}

function fullLogCandidates() {
  const out = [];
  if (process.env.FF22_BATTLE_LOG_FILE) out.push(process.env.FF22_BATTLE_LOG_FILE);
  if (process.env.FF22_FULL_LOG_FILE) out.push(process.env.FF22_FULL_LOG_FILE);
  if (process.env.LOG_FILE) out.push(path.join(path.dirname(path.resolve(process.env.LOG_FILE)), 'ff22-full.log'));
  return [...new Set(out)];
}

// Baca ekor ff22-full.log (terbatas) dan impor baris DEAD baru.
// Hanya dipanggil saat viewer/ringkasan dibuka, bukan selama match.
function importBattleDeaths() {
  let imported = 0;
  try {
    ensureRingLoaded();
    for (const file of fullLogCandidates()) {
      let fd;
      try {
        const st = fs.statSync(file);
        const start = Math.max(0, st.size - DEAD_SCAN_BYTES);
        const len = st.size - start;
        if (!len) continue;
        const buf = Buffer.alloc(len);
        fd = fs.openSync(file, 'r');
        fs.readSync(fd, buf, 0, len, start);
        for (const line of buf.toString('utf8').split('\n')) {
          const like = parseLikeLine(line);
          if (like) {
            const likeKey = 'like|' + like.t + '|' + like.detail.payload;
            if (!deadSeen.has(likeKey)) {
              deadSeen.add(likeKey);
              pushRow({ t: like.t, category: 'battle', event: 'like', detail: like.detail });
              imported++;
            }
            continue;
          }
          const parsed = parseDeadLine(line);
          if (!parsed) continue;
          const key = deadKey(parsed.detail, parsed.t);
          if (deadSeen.has(key)) continue;
          deadSeen.add(key);
          if (deadSeen.size > DEAD_DEDUPE_MAX) {
            deadSeen.delete(deadSeen.values().next().value);
          }
          pushRow({ t: parsed.t, category: 'battle', event: 'death', detail: parsed.detail });
          imported++;
        }
      } catch (_) { /* berkas tidak ada/tidak terbaca: jujur kosong */ }
      finally { if (fd !== undefined) try { fs.closeSync(fd); } catch (_) {} }
    }
  } catch (_) { /* impor tidak boleh mengganggu viewer/server */ }
  return imported;
}

function readEvents(limit) {
  ensureRingLoaded();
  return ring.slice(-(limit || 100));
}

function summary(limit) {
  importBattleDeaths();
  const rows = readEvents(limit || 500);
  const counts = {};
  for (const r of rows) counts[r.category + ':' + r.event] = (counts[r.category + ':' + r.event] || 0) + 1;
  const important = rows.filter(isImportant);
  return {
    file: 'event-log.jsonl (folder data server lokal)',
    download: '/events/log.txt (log ringkas satu berkas)',
    total: rows.length, counts, dropped, suppressed, queued: queue.length,
    importantTotal: important.length,
    last: rows.slice(-100),
    lastImportant: important.slice(-100),
    battle: battleSummary(rows)
  };
}

// Ringkasan pertempuran sesudah match dari baris yang sudah ada.
function battleSummary(rows) {
  const all = rows || readEvents(500);
  const battle = all.filter((r) => r.category === 'battle'
    || (r.category === 'match' && (r.event === 'formed' || r.event === 'start')));
  const deaths = battle.filter((r) => r.event === 'death');
  const kills = {};
  for (const r of deaths) {
    const k = r.detail && r.detail.killer;
    if (k) kills[k] = (kills[k] || 0) + 1;
  }
  return {
    total: battle.length,
    deaths: deaths.slice(-100),
    kills,
    damage: battle.filter((r) => r.event === 'damage').slice(-100),
    likes: battle.filter((r) => r.event === 'like').slice(-100),
    spectate: battle.filter((r) => r.event === 'spectate'
      || (r.event === 'death' && r.detail && r.detail.observe)).slice(-100),
    results: battle.filter((r) => r.event === 'result' || r.event === 'match_end').slice(-20),
    last: battle.slice(-100)
  };
}

function battleText() {
  importBattleDeaths();
  const rows = readEvents(500);
  const b = battleSummary(rows);
  const lines = [
    'Log pertempuran FF22LAN (lokal, untuk dikirim ke Stella)',
    'Dibuat: ' + new Date().toISOString(),
    'Kejadian pertempuran: ' + b.total
      + ' | death: ' + b.deaths.length
      + ' | damage(total settlement): ' + b.damage.length
      + ' | spectate: ' + b.spectate.length + ' | like: ' + b.likes.length
      + ' | result: ' + b.results.length,
    'Catatan: damage = total per pemain dari settlement, bukan per-hit.',
    ''
  ];
  for (const r of b.last) {
    lines.push(r.t + ' ' + r.category + ':' + r.event + ' '
      + JSON.stringify(r.detail || {}));
  }
  if (!b.last.length) lines.push('(belum ada kejadian pertempuran tercatat)');
  return lines.join('\n') + '\n';
}

// Log ringkas SATU berkas untuk dibuka/diunduh/dikirim: hitungan per
// kategori + kejadian penting terakhir (error/mic/player/battle/
// match/login), tanpa baris rutin polling dan tanpa duplikasi antar
// bagian. Maks 300 baris penting; sisanya cukup dihitung.
function conciseText() {
  importBattleDeaths();
  const rows = readEvents(500);
  const counts = {};
  for (const r of rows) counts[r.category + ':' + r.event] = (counts[r.category + ':' + r.event] || 0) + 1;
  const important = rows.filter(isImportant);
  const byCat = (c) => important.filter((r) => r.category === c).length;
  const errors = important.filter((r) => /error|fail|gagal|crash|exception|timeout/i.test(r.event)).length;
  const lines = [
    'Log ringkas FF22LAN (satu berkas, lokal, untuk dikirim ke Stella)',
    'Dibuat: ' + new Date().toISOString(),
    'Total terbaca: ' + rows.length + ' | penting: ' + important.length
      + ' | error: ' + errors + ' | mic: ' + byCat('mic')
      + ' | player: ' + byCat('player') + ' | battle: ' + byCat('battle')
      + ' | rutin diredam: ' + suppressed + ' | antre dibuang: ' + dropped,
    'Hitungan: ' + (Object.entries(counts).map(([k, v]) => k + '=' + v).join(' ') || '-'),
    'Catatan: tanpa isi suara mic; kunci/token disensor; damage = total settlement, bukan per-hit.',
    '',
    'Kejadian penting (terlama ke terbaru, maks 300):'
  ];
  for (const r of important.slice(-300)) {
    lines.push(r.t + ' ' + r.category + ':' + r.event + ' '
      + JSON.stringify(r.detail || {}));
  }
  if (!important.length) lines.push('(belum ada kejadian penting tercatat)');
  return lines.join('\n') + '\n';
}

module.exports = {
  logEvent, readEvents, summary, redact, flush, isImportant, conciseText,
  parseDeadLine, parseLikeLine, importBattleDeaths, battleSummary, battleText,
  CATEGORIES, MIC_EVENTS, BATTLE_EVENTS
};

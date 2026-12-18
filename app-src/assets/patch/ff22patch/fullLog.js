'use strict';

/**
 * FF22 full log — satu-satunya penulis berkas log lengkap (ff22-full.log).
 *
 * Format satu baris rapi, kolom tetap:
 *   2026-12-18T17:09:11.123+07:00 #000042 +0001234ms INFO  [http        ] http.finish method=POST url=/MajorLogin status=200 elapsedMs=3.21
 *   └─ timestamp ISO lokal ──────┘ └ seq ┘ └ elapsed ┘ └lvl┘ └ component ─┘ └ event ┘ └ fields key=value (JSON bila kompleks)
 *
 * Tujuan berkas (urutan prioritas):
 *   1. FF22_FULL_LOG_FILE            — path eksplisit.
 *   2. ff22-full.log di samping LOG_FILE (bila LOG_FILE diset).
 *   3. Tanpa keduanya: tidak ada berkas (hanya format/seq; logger tetap
 *      menulis ke console + LOG_FILE). FF22_FULL_LOG=0 mematikan berkas.
 *
 * Rotasi: FF22_FULL_LOG_MAX_BYTES (bawaan 8 MiB) x FF22_FULL_LOG_MAX_FILES
 * berkas lama (bawaan 3, akhiran .1/.2/.3). Tulis sinkron (appendFileSync)
 * agar urutan seq = urutan berkas dan baris terakhir tidak hilang saat
 * proses embedded dimatikan paksa; kegagalan tulis tidak pernah melempar —
 * sink berkas dimatikan sesudah satu peringatan ke stderr.
 *
 * Redaksi WAJIB sebelum apa pun ditulis: kunci token/secret/password/
 * nonce/signature/private/jwt/authorization/cookie/api-key/session dan
 * sejenisnya (di objek bersarang, string "k=v", JSON, query URL), nilai
 * Bearer, dan JWT (eyJ.... .... ....) di mana pun berada.
 */

const fs = require('fs');
const path = require('path');

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const REDACTED = '<redacted>';

// Kunci sensitif: cocok sebagai substring nama kunci (huruf kecil, tanpa
// pemisah) supaya login_token/accessToken/x-signature/privateKey tertangkap.
const SENSITIVE_KEY = /(token|secret|password|passwd|pwd|nonce|signature|private|jwt|authorization|cookie|apikey|credential|sessionkey|authkey)/;

function isSensitiveKey(key) {
  return SENSITIVE_KEY.test(String(key).toLowerCase().replace(/[^a-z0-9]/g, ''));
}

const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{3,}/gi;
// "kunci": "nilai" / 'kunci': 'nilai' di dalam string JSON-ish.
const JSON_KV_RE = /(["'])([A-Za-z0-9_.-]*(?:token|secret|password|passwd|nonce|signature|private|jwt|authorization|cookie|api[-_]?key)[A-Za-z0-9_.-]*)\1(\s*:\s*)(["'])(?:(?!\4).)*\4/gi;
// kunci=nilai / kunci: nilai (query URL, header, teks bebas). Nilai berhenti
// di spasi/&/;/,/}/]/kutip agar sisa baris tetap terbaca.
const KV_RE = /\b([A-Za-z0-9_.-]*(?:token|secret|password|passwd|pwd|nonce|signature|private|jwt|authorization|cookie|api[-_]?key)[A-Za-z0-9_.-]*)(\s*[=:]\s*)([^\s&;,}\]"']+)/gi;

function redactString(value) {
  let out = String(value);
  out = out.replace(JWT_RE, REDACTED);
  out = out.replace(BEARER_RE, `$1${REDACTED}`);
  out = out.replace(JSON_KV_RE, `$1$2$1$3$4${REDACTED}$4`);
  out = out.replace(KV_RE, (m, key, sep, val) =>
    val === REDACTED ? m : `${key}${sep}${REDACTED}`);
  return out;
}

// Salinan aman untuk dicetak: redaksi kunci sensitif di semua kedalaman,
// Buffer -> ringkasan, BigInt -> string, Error -> {name,message,stack}
// teredaksi, sirkular -> penanda, kedalaman/item dibatasi agar satu objek
// raksasa tidak membanjiri berkas.
function redact(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string') return redactString(value);
  if (t === 'bigint') return value.toString();
  if (t === 'number' || t === 'boolean') return value;
  if (t === 'function') return `<function ${value.name || 'anonymous'}>`;
  if (Buffer.isBuffer(value)) return `<Buffer ${value.length}B>`;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message || ''),
      ...(value.code ? { code: value.code } : {}),
      ...(value.stack ? { stack: redactString(value.stack) } : {})
    };
  }
  if (value instanceof Date) return value.toISOString();
  if (depth >= 8) return '<max-depth>';
  if (seen.has(value)) return '<circular>';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const cap = 200;
      const items = value.slice(0, cap).map((v) => redact(v, depth + 1, seen));
      if (value.length > cap) items.push(`<+${value.length - cap} more>`);
      return items;
    }
    if (value.type === 'Buffer' && Array.isArray(value.data)) {
      return `<Buffer ${value.data.length}B>`;
    }
    const out = {};
    for (const key of Object.keys(value)) {
      out[key] = isSensitiveKey(key) ? REDACTED : redact(value[key], depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function safeJson(value, max) {
  const cap = max || Number(process.env.FF22_FULL_LOG_MAX_FIELD_CHARS) || 32768;
  let out;
  try {
    out = JSON.stringify(redact(value));
  } catch (err) {
    return `<unserialisable: ${err.message}>`;
  }
  if (out === undefined) out = 'undefined';
  if (out.length > cap) out = `${out.slice(0, cap)}…(+${out.length - cap})`;
  return out;
}

// --- tujuan berkas + rotasi ------------------------------------------------

function resolveFullLogFile(env = process.env) {
  if (/^(0|false|off|no)$/i.test(String(env.FF22_FULL_LOG || ''))) return null;
  if (env.FF22_FULL_LOG_FILE) return path.resolve(env.FF22_FULL_LOG_FILE);
  if (env.LOG_FILE) return path.join(path.dirname(path.resolve(env.LOG_FILE)), 'ff22-full.log');
  return null;
}

let filePath = resolveFullLogFile();
let maxBytes = Number(process.env.FF22_FULL_LOG_MAX_BYTES) || 8 * 1024 * 1024;
let maxFiles = Math.max(0, Number(process.env.FF22_FULL_LOG_MAX_FILES) || 3);
let fileBroken = false;

// Keadaan rotasi per berkas (full log + LOG_FILE logger berbagi mesin ini).
const sinks = new Map();
function sinkState(file) {
  let s = sinks.get(file);
  if (!s) { s = { size: -1, broken: false }; sinks.set(file, s); }
  return s;
}

function rotate(file, keep) {
  for (let i = keep; i >= 1; i -= 1) {
    const src = i === 1 ? file : `${file}.${i - 1}`;
    const dst = `${file}.${i}`;
    try { if (fs.existsSync(src)) fs.renameSync(src, dst); } catch (_) { /* abaikan */ }
  }
}

// Tambah satu baris ke berkas dengan rotasi ukuran. Tidak pernah melempar.
// Mengembalikan true bila baris benar-benar tertulis.
function appendRotating(file, line, opts = {}) {
  if (!file) return false;
  const state = sinkState(file);
  if (state.broken) return false;
  const limit = opts.maxBytes || maxBytes;
  const keep = opts.maxFiles != null ? opts.maxFiles : maxFiles;
  const bytes = Buffer.byteLength(line) + 1;
  try {
    if (state.size < 0) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try { state.size = fs.statSync(file).size; } catch (_) { state.size = 0; }
    }
    if (state.size > 0 && state.size + bytes > limit) {
      if (keep > 0) rotate(file, keep);
      else { try { fs.unlinkSync(file); } catch (_) { /* abaikan */ } }
      state.size = 0;
    }
    fs.appendFileSync(file, `${line}\n`);
    state.size += bytes;
    return true;
  } catch (err) {
    state.broken = true;
    try {
      process.stderr.write(`[fullLog] tulis ${file} gagal, sink berkas dimatikan: ${err.message}\n`);
    } catch (_) { /* stderr pun gagal: diam */ }
    return false;
  }
}

// --- format baris ----------------------------------------------------------

const startedAt = Date.now() - Math.round(process.uptime() * 1000);
let seq = 0;

function timestamp(date = new Date()) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `.${pad(date.getMilliseconds(), 3)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function formatFields(fields) {
  if (!fields || typeof fields !== 'object') return '';
  const parts = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (isSensitiveKey(key)) { parts.push(`${key}=${REDACTED}`); continue; }
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
      parts.push(`${key}=${value}`);
    } else if (typeof value === 'string') {
      const clean = redactString(value).replace(/\s+/g, ' ');
      parts.push(/^[A-Za-z0-9._:/@+-]+$/.test(clean) ? `${key}=${clean}` : `${key}=${safeJson(clean)}`);
    } else {
      parts.push(`${key}=${safeJson(value)}`);
    }
  }
  return parts.length ? ` ${parts.join(' ')}` : '';
}

function formatLine(level, component, event, fields) {
  seq += 1;
  const now = Date.now();
  const lvl = String(level || 'info').toUpperCase().padEnd(5);
  const comp = String(component || 'app').slice(0, 12).padEnd(12);
  const evt = redactString(String(event || '')).replace(/\s+/g, ' ').trim() || '-';
  return `${timestamp(new Date(now))} #${String(seq).padStart(6, '0')} ` +
    `+${String(Math.max(0, now - startedAt)).padStart(7, '0')}ms ${lvl} [${comp}] ${evt}` +
    formatFields(fields);
}

// Tulis satu entri lengkap ke berkas full log (semua level, tanpa saringan
// LOG_LEVEL — inilah "full"-nya) dan kembalikan barisnya agar logger bisa
// memakai baris yang sama untuk console/LOG_FILE (seq tidak dobel).
function log(level, component, event, fields) {
  const line = formatLine(level, component, event, fields);
  if (filePath && !fileBroken) {
    if (!appendRotating(filePath, line)) fileBroken = sinkState(filePath).broken;
  }
  return line;
}

const api = {
  LEVELS,
  REDACTED,
  log,
  error: (component, event, fields) => log('error', component, event, fields),
  warn: (component, event, fields) => log('warn', component, event, fields),
  info: (component, event, fields) => log('info', component, event, fields),
  debug: (component, event, fields) => log('debug', component, event, fields),
  redact,
  redactString,
  safeJson,
  isSensitiveKey,
  formatLine,
  appendRotating,
  resolveFullLogFile,
  // Path berkas full log yang sedang aktif (null = tidak ada sink berkas).
  get filePath() { return filePath; },
  get seq() { return seq; },
  // Untuk tes / penyesuaian runtime; mengembalikan path aktif.
  configure(opts = {}) {
    if (opts.file !== undefined) {
      filePath = opts.file ? path.resolve(opts.file) : null;
      fileBroken = false;
      if (filePath) sinks.delete(filePath);
    }
    if (opts.maxBytes) maxBytes = opts.maxBytes;
    if (opts.maxFiles != null) maxFiles = opts.maxFiles;
    return filePath;
  }
};

module.exports = api;

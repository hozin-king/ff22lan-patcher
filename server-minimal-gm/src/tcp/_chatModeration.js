'use strict';

/**
 * Moderasi chat LAN (berkas IDENTIK di server-patch & server-minimal-gm).
 *
 * Jalur nyata yang dijaga: CHANNEL TEXT_MSG dunia/DM/grup/rekrut di
 * handlers/ChannelChat.js (sensor/blokir sebelum relay, echo, riwayat,
 * dan mirror cloud), pengiriman/replay di _socialChat.js (Minimal+GM)
 * serta _dummyChat.js/_friendChat.js (overlay penuh) untuk block/mute
 * per penerima, dan CHAT REPORT_CHAT (tcp.ReportChatReq) di
 * handlers/ChatReport.js. Perintah chat /block /unblock /mute /unmute
 * /report (alias /blokir /lapor) ditangani di sini karena klien tidak
 * punya protokol block/mute pribadi yang terbukti; /mute pribadi hanya
 * menyembunyikan pengirim dari pemakai perintah, bukan mute global.
 *
 * Aturan:
 * - porn/kata kotor/ejekan/bully, link, dan nomor HP disensor menjadi
 *   persis "***" per potongan yang kena (bukan per huruf), termasuk
 *   varian leet (4nj1ng), huruf berulang (anjiiing), dan pemisah
 *   (a.n.j.i.n.g, a n j i n g).
 * - Pesan diblokir utuh bila: pengirim sedang di-mute global, spam
 *   (rate limit / duplikat berulang), link porn / porn+link, atau
 *   isinya didominasi kata terlarang.
 * - Pelanggaran kata terlarang/spam menambah strike; 3 strike dalam
 *   10 menit -> mute global 5 menit, berlipat sampai maks 60 menit.
 * - Report (tombol lapor klien / perintah /report) ditangani OTOMATIS
 *   SEGERA saat diterima, tanpa menunggu antrean manual: pesan terlapor
 *   langsung disembunyikan dari pengiriman/replay, skor risiko 0-100
 *   dihitung dari bukti kategori sensor + jumlah pelapor berbeda +
 *   riwayat mute target, lalu masuk antrean prioritas (critical/high/
 *   medium/low) untuk ditinjau host. Bukti kuat -> mute otomatis;
 *   sangat kuat/berulang -> ban chat sementara 24 jam. Anti report
 *   palsu: dedupe per pelapor, laporan tanpa bukti tidak bisa memicu
 *   mute sendirian, pelapor yang sering melapor tanpa bukti bobotnya
 *   diturunkan, dan banjir report dibatasi. Isi pesan laporan TIDAK
 *   disimpan/dilog, hanya kategori, panjang, skor, dan hash ringkas.
 * - Block/mute pribadi/mute global/report disimpan terbatas di folder
 *   data server (chat-moderation.json, tulis async ter-debounce);
 *   semua kegagalan berkas ditelan — moderasi tidak memblokir lobby.
 * - Log pemanggil hanya boleh memuat uid/kategori/aksi, tanpa isi chat.
 *
 * Matikan total oleh host: FF22_CHAT_MOD=0. Ambang: FF22_CHAT_RATE_MAX,
 * FF22_CHAT_RATE_WINDOW_MS, FF22_CHAT_MUTE_BASE_MS.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CENSOR = '***';
const CHANNEL_WHISPER = 2;
const STRIKE_LIMIT = 3;
const STRIKE_WINDOW_MS = 10 * 60 * 1000;
const REPORT_LIMIT = 3;
const REPORT_WINDOW_MS = 60 * 60 * 1000;
const REPORT_DEDUPE_MS = 10 * 60 * 1000;
const REPORTS_MAX = 200;
const HIDDEN_MESSAGES_MAX = 500;
const HIDDEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CHAT_BAN_MS = 24 * 60 * 60 * 1000;
const REPORTER_HOURLY_MAX = 10;
const REPORTER_NO_EVIDENCE_MAX = 5;
const LIST_MAX = 200;
const DUPLICATE_LIMIT = 3;
const DUPLICATE_WINDOW_MS = 60 * 1000;

// --- daftar kata (bentuk ternormalisasi: leet dilipat, huruf berulang
// --- diringkas saat pencocokan, jadi cukup bentuk kanonis di sini) ---
const WORDS = {
  porn: [
    'porno', 'porn', 'pornografi', 'bokep', 'ngentot', 'entot', 'kontol',
    'memek', 'titit', 'toket', 'tetek', 'sange', 'mesum', 'bugil',
    'telanjang', 'coli', 'masturbasi', 'seks', 'sex', 'pussy', 'dick',
    'cock', 'slut', 'whore', 'nudes', 'nude', 'xnxx', 'pornhub',
    'onlyfans', 'xvideos', 'redtube', 'brazzers', 'hentai', 'fetish',
    'bdsm', 'orgasme', 'sperma', 'vagina', 'penis', 'klitoris', 'kntl',
    'mmk', 'jav'
  ],
  profanity: [
    'anjing', 'bangsat', 'bajingan', 'bajing', 'brengsek', 'sialan',
    'kampret', 'keparat', 'jancok', 'jancuk', 'asu', 'tai', 'taik',
    'babi', 'monyet', 'anjir', 'njir', 'njing', 'cok', 'cuk', 'fuck',
    'fucking', 'fucker', 'motherfucker', 'fck', 'fvck', 'shit', 'sht',
    'bullshit', 'bitch', 'btch', 'bastard', 'asshole', 'bgst', 'bngst',
    'anjg'
  ],
  insult: [
    'goblok', 'tolol', 'bego', 'idiot', 'dungu', 'bodoh', 'cacat',
    'autis', 'banci', 'bencong', 'cupu', 'pecundang', 'pengecut',
    'sampah', 'nigger', 'nigga', 'retard', 'stupid', 'loser', 'kys',
    'gblk', 'tlol'
  ]
};
// Frasa ejekan/bully (urutan token ternormalisasi).
const PHRASES = [
  ['bunuh', 'diri'], ['mati', 'aja'], ['mati', 'saja'],
  ['tidak', 'berguna'], ['nggak', 'berguna'], ['gak', 'berguna'],
  ['kill', 'yourself'], ['anak', 'haram']
];
const PORN_DOMAINS = [
  'pornhub', 'xnxx', 'onlyfans', 'xvideos', 'redtube', 'brazzers',
  'youjizz', 'xhamster', 'spankbang', 'javhd'
];

const LEET = {
  0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b',
  '@': 'a', $: 's', '!': 'i'
};

function collapseRepeats(s) {
  return s.replace(/(.)\1+/g, '$1');
}

// Normalisasi satu token: huruf kecil, leet dilipat, tanda * dibuang,
// huruf berulang diringkas (anjiiing -> anjing).
function normalizeToken(raw) {
  let out = '';
  for (const ch of String(raw || '').toLowerCase()) {
    if (ch === '*') continue;
    out += LEET[ch] || ch;
  }
  return collapseRepeats(out.replace(/[^a-z0-9]/g, ''));
}

// Peta kata ternormalisasi -> kategori. Kata yang sesudah diringkas
// terlalu pendek (mis. xxx -> x) tidak masuk peta token; xxx dicek
// terpisah sebagai token mentah.
const WORD_CATEGORY = new Map();
for (const [category, words] of Object.entries(WORDS)) {
  for (const w of words) {
    const n = collapseRepeats(w);
    if (n.length >= 3 && !WORD_CATEGORY.has(n)) WORD_CATEGORY.set(n, category);
  }
}
const PHRASE_NORM = PHRASES.map((p) => p.map((w) => collapseRepeats(w)));

const TLD = '(?:com|net|org|id|co|io|gg|me|ly|xyz|site|online|info|biz|tv|cc|link|click|top|vip|pro|fun|live|store|app|dev|asia|in|us|uk|my|sg|ph|vn|th|br|ru|su|pw|club|world|today|buzz|tk|ml|ga|cf|gq|fans|tube|xxx|porn|sex|adult|cam|chat|social|media|video|watch|stream|download|free|game|games|play)';
const LINK_RES = [
  // URL eksplisit / www / domain.tld(+path)
  new RegExp('\\b(?:https?:\\/\\/|www\\.)[^\\s]+', 'gi'),
  new RegExp('\\b[a-z0-9][a-z0-9-]*(?:\\.[a-z0-9][a-z0-9-]*)*\\.' + TLD + '\\b(?:\\/[^\\s]*)?', 'gi'),
  // domain disamarkan: contoh[.]com, contoh . com, contoh dot com
  new RegExp('\\b[a-z0-9][a-z0-9-]{1,}\\s*(?:\\[\\.\\]|\\(\\.\\)|\\.)\\s*' + TLD + '\\b', 'gi'),
  new RegExp('\\b[a-z0-9][a-z0-9-]{1,}\\s+dot\\s+' + TLD + '\\b', 'gi'),
  // email = kontak/link
  /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi
];
// Nomor HP Indonesia (+62/62/08...) dan nomor internasional +, dengan
// pemisah spasi/titik/strip. UID game 8 digit tidak kena.
const PHONE_RES = [
  /(?<!\d)(?:\+?62|0)8(?:[\s.\-]?\d){7,11}(?!\d)/g,
  /(?<!\d)\+\d(?:[\s.\-]?\d){8,14}(?!\d)/g,
  /(?<!\d)(?:0[\s.\-]?8(?:[\s.\-]?\d){7,11})(?!\d)/g
];

function collectRegexHits(text, res, category, hits, validate) {
  for (const re of res) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (!m[0]) { re.lastIndex += 1; continue; }
      if (validate && !validate(m[0])) continue;
      hits.push({ category, start: m.index, end: m.index + m[0].length });
    }
  }
}

function tokenHits(text, hits) {
  const re = /[A-Za-z0-9@$*!]+/g;
  const tokens = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    const raw = m[0];
    const norm = normalizeToken(raw);
    tokens.push({ raw, norm, start: m.index, end: m.index + raw.length });
    if (/^x{3,}$/i.test(raw)) {
      hits.push({ category: 'porn', start: m.index, end: m.index + raw.length });
      continue;
    }
    let category = WORD_CATEGORY.get(norm);
    if (!category && norm.length >= 6) {
      // Imbuhan: anjinglah, kontolmu, bangsatnya, bertelanjang.
      // Hanya kata panjang agar "masuk" tidak kena "asu".
      for (const [word, cat] of WORD_CATEGORY) {
        if (word.length >= 5 && norm.length - word.length <= 4
            && norm.includes(word)) { category = cat; break; }
      }
    }
    if (category) hits.push({ category, start: m.index, end: m.index + raw.length });
  }
  // Frasa bully antar-token.
  for (const phrase of PHRASE_NORM) {
    for (let i = 0; i + phrase.length <= tokens.length; i++) {
      let ok = true;
      for (let j = 0; j < phrase.length; j++) {
        if (tokens[i + j].norm !== phrase[j]) { ok = false; break; }
      }
      if (ok) {
        hits.push({
          category: 'insult',
          start: tokens[i].start,
          end: tokens[i + phrase.length - 1].end
        });
      }
    }
  }
}

// Ejaan dipisah pemisah: a.n.j.i.n.g / a n j i n g / an-jing. Hanya
// rentang yang di aslinya memang mengandung pemisah yang disensor di
// sini; kata utuh sudah ditangani tokenHits (menghindari salah kena
// antar-kata biasa).
function squeezedHits(text, hits) {
  let squeezed = '';
  const starts = []; // indeks asli awal tiap huruf squeezed
  const ends = []; // indeks asli sesudah huruf itu (termasuk ulangan)
  for (let i = 0; i < text.length; i++) {
    const ch = LEET[text[i].toLowerCase()] || text[i].toLowerCase();
    if (!/[a-z0-9]/.test(ch)) continue;
    if (squeezed.length && squeezed[squeezed.length - 1] === ch) {
      ends[ends.length - 1] = i + 1; // huruf berulang diringkas
      continue;
    }
    squeezed += ch;
    starts.push(i);
    ends.push(i + 1);
  }
  for (const [word, category] of WORD_CATEGORY) {
    if (word.length < 4) continue;
    let at = squeezed.indexOf(word);
    while (at !== -1) {
      const start = starts[at];
      const end = ends[at + word.length - 1];
      if (/[^A-Za-z0-9]/.test(text.slice(start, end))) {
        hits.push({ category, start, end });
      }
      at = squeezed.indexOf(word, at + 1);
    }
  }
}

/**
 * Sensor teks: tiap potongan kena diganti persis "***".
 * Mengembalikan { text, categories, hits } — hits hanya kategori dan
 * rentang, tidak pernah memuat kata aslinya.
 */
function censorText(raw) {
  const text = String(raw == null ? '' : raw);
  if (!text) return { text, categories: [], hits: [] };
  const hits = [];
  collectRegexHits(text, LINK_RES, 'link', hits);
  // Link porn sekaligus kategori porn (untuk blokir utuh).
  const lower = text.toLowerCase();
  for (const hit of hits.slice()) {
    const span = lower.slice(hit.start, hit.end);
    if (PORN_DOMAINS.some((d) => span.includes(d))) {
      hits.push({ category: 'porn', start: hit.start, end: hit.end });
    }
  }
  collectRegexHits(text, PHONE_RES, 'phone', hits, (span) => {
    const digits = span.replace(/\D/g, '');
    return digits.length >= 9 && digits.length <= 15;
  });
  tokenHits(text, hits);
  squeezedHits(text, hits);
  if (!hits.length) return { text, categories: [], hits: [] };

  hits.sort((a, b) => (a.start - b.start) || ((b.end - b.start) - (a.end - a.start)));
  const kept = [];
  let coveredUntil = -1;
  for (const hit of hits) {
    if (hit.start < coveredUntil) {
      // Tumpang tindih: kategori tetap dicatat pada potongan yang sama.
      const prev = kept[kept.length - 1];
      if (prev && !prev.categories.includes(hit.category)) prev.categories.push(hit.category);
      if (hit.end > coveredUntil) { prev.end = hit.end; coveredUntil = hit.end; }
      continue;
    }
    kept.push({ start: hit.start, end: hit.end, categories: [hit.category] });
    coveredUntil = hit.end;
  }
  let out = '';
  let pos = 0;
  const categories = [];
  for (const hit of kept) {
    out += text.slice(pos, hit.start) + CENSOR;
    pos = hit.end;
    for (const c of hit.categories) if (!categories.includes(c)) categories.push(c);
  }
  out += text.slice(pos);
  return {
    text: out,
    categories,
    hits: kept.map((h) => ({ start: h.start, end: h.end, categories: h.categories }))
  };
}

// --- keadaan (memori + berkas data terbatas) --------------------------------

const state = {
  loaded: false,
  blocks: new Map(), // uid -> Set(targetUid)
  personalMutes: new Map(), // uid -> Set(targetUid)
  globalMutes: new Map(), // uid -> muteUntilMs
  muteCounts: new Map(), // uid -> jumlah mute global (eskalasi)
  reports: [], // {reporter,target,reason,at,categories,msgLen,msgHash}
  reportQueue: [], // antrean prioritas {id,...,risk,priority,action} tanpa isi
  reportSeq: 0,
  reporterHistory: [], // {reporter, at, evidence} untuk anti report palsu
  hiddenMessages: new Map(), // "target:hash" -> at (pesan terlapor disembunyikan)
  hiddenSenders: new Map(), // uid -> until (riwayat pengirim disembunyikan)
  chatBans: new Map(), // uid -> banUntilMs (ban chat sementara)
  strikes: new Map(), // uid -> [atMs]
  attempts: new Map(), // uid -> [atMs] (rate limit)
  duplicates: new Map() // uid -> [{key, at}]
};
let saveTimer = null;

function enabled(env = process.env) {
  return !/^(0|false|off|no)$/i.test(String(env.FF22_CHAT_MOD || ''));
}
function persistEnabled(env = process.env) {
  return !/^(0|false|off|no)$/i.test(String(env.FF22_CHAT_MOD_PERSIST || ''));
}
function stateFile(env = process.env) {
  if (env.FF22_CHAT_MOD_FILE) return env.FF22_CHAT_MOD_FILE;
  const dir = env.FF22_DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(dir, 'chat-moderation.json');
}

function ensureLoaded() {
  if (state.loaded) return;
  state.loaded = true;
  if (!persistEnabled()) return;
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    const loadSets = (obj, map) => {
      for (const [uid, targets] of Object.entries(obj || {})) {
        if (Array.isArray(targets) && targets.length) {
          map.set(Number(uid), new Set(targets.map(Number).filter(Boolean).slice(-LIST_MAX)));
        }
      }
    };
    loadSets(raw.blocks, state.blocks);
    loadSets(raw.personalMutes, state.personalMutes);
    for (const [uid, until] of Object.entries(raw.globalMutes || {})) {
      if (Number(until) > Date.now()) state.globalMutes.set(Number(uid), Number(until));
    }
    for (const [uid, n] of Object.entries(raw.muteCounts || {})) {
      if (Number(n) > 0) state.muteCounts.set(Number(uid), Number(n));
    }
    if (Array.isArray(raw.reports)) {
      state.reports = raw.reports.filter((r) => r && r.reporter && r.target).slice(-REPORTS_MAX);
    }
    if (Array.isArray(raw.reportQueue)) {
      state.reportQueue = raw.reportQueue.filter((r) => r && r.target).slice(-REPORTS_MAX);
    }
    state.reportSeq = Number(raw.reportSeq) || state.reportQueue.length;
    for (const [uid, until] of Object.entries(raw.chatBans || {})) {
      if (Number(until) > Date.now()) state.chatBans.set(Number(uid), Number(until));
    }
    for (const [uid, until] of Object.entries(raw.hiddenSenders || {})) {
      if (Number(until) > Date.now()) state.hiddenSenders.set(Number(uid), Number(until));
    }
    for (const [key, at] of Object.entries(raw.hiddenMessages || {})) {
      if (Date.now() - Number(at) < HIDDEN_MESSAGE_TTL_MS) {
        state.hiddenMessages.set(key, Number(at));
      }
    }
  } catch (_) { /* belum ada berkas: mulai kosong */ }
}

function scheduleSave() {
  if (!persistEnabled() || saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const sets = (map) => Object.fromEntries(
        [...map.entries()].map(([uid, s]) => [uid, [...s].slice(-LIST_MAX)]));
      const payload = JSON.stringify({
        blocks: sets(state.blocks),
        personalMutes: sets(state.personalMutes),
        globalMutes: Object.fromEntries(state.globalMutes),
        muteCounts: Object.fromEntries(state.muteCounts),
        reports: state.reports.slice(-REPORTS_MAX),
        reportQueue: state.reportQueue.slice(-REPORTS_MAX),
        reportSeq: state.reportSeq,
        chatBans: Object.fromEntries(state.chatBans),
        hiddenSenders: Object.fromEntries(state.hiddenSenders),
        hiddenMessages: Object.fromEntries(
          [...state.hiddenMessages.entries()].slice(-HIDDEN_MESSAGES_MAX))
      });
      const file = stateFile();
      fs.mkdir(path.dirname(file), { recursive: true }, () => {
        fs.writeFile(file + '.tmp', payload, () => {
          fs.rename(file + '.tmp', file, () => {});
        });
      });
    } catch (_) { /* berkas gagal != chat gagal */ }
  }, 500);
  if (saveTimer.unref) saveTimer.unref();
}

function setFor(map, uid) {
  let s = map.get(uid);
  if (!s) { s = new Set(); map.set(uid, s); }
  return s;
}
function addToList(map, uid, target) {
  const s = setFor(map, uid);
  if (!s.has(target) && s.size >= LIST_MAX) s.delete(s.values().next().value);
  const had = s.has(target);
  s.add(target);
  scheduleSave();
  return !had;
}
function removeFromList(map, uid, target) {
  const s = map.get(uid);
  const had = !!(s && s.delete(target));
  if (had) scheduleSave();
  return had;
}

function blockUser(uid, target) {
  ensureLoaded();
  uid = Number(uid); target = Number(target);
  if (!uid || !target || uid === target) return false;
  return addToList(state.blocks, uid, target);
}
function unblockUser(uid, target) {
  ensureLoaded();
  return removeFromList(state.blocks, Number(uid), Number(target));
}
function isBlocked(uid, target) {
  ensureLoaded();
  const s = state.blocks.get(Number(uid));
  return !!(s && s.has(Number(target)));
}
function muteForUser(uid, target) {
  ensureLoaded();
  uid = Number(uid); target = Number(target);
  if (!uid || !target || uid === target) return false;
  return addToList(state.personalMutes, uid, target);
}
function unmuteForUser(uid, target) {
  ensureLoaded();
  return removeFromList(state.personalMutes, Number(uid), Number(target));
}
function isMutedForUser(uid, target) {
  ensureLoaded();
  const s = state.personalMutes.get(Number(uid));
  return !!(s && s.has(Number(target)));
}

/**
 * Apakah pesan sender disembunyikan dari recipient? Block menyembunyikan
 * semua jalur (dunia/grup/DM/replay); mute pribadi menyembunyikan
 * dunia/grup saja, DM tetap lewat. Pesan sendiri tidak pernah disembunyikan.
 */
function isHidden(recipientUid, senderUid, channelType, now = Date.now()) {
  const recipient = Number(recipientUid);
  const sender = Number(senderUid);
  if (!recipient || !sender || recipient === sender || !enabled()) return false;
  ensureLoaded();
  if ((state.hiddenSenders.get(sender) || 0) > now) return true;
  if (isBlocked(recipient, sender)) return true;
  if (Number(channelType) !== CHANNEL_WHISPER && isMutedForUser(recipient, sender)) return true;
  return false;
}

// --- mute global + strike ----------------------------------------------------

function muteBaseMs(env = process.env) {
  const n = Number(env.FF22_CHAT_MUTE_BASE_MS);
  return Number.isFinite(n) && n > 0 ? n : 5 * 60 * 1000;
}
function muteUser(uid, durationMs, now = Date.now(), env = process.env) {
  ensureLoaded();
  uid = Number(uid);
  if (!uid) return 0;
  const count = state.muteCounts.get(uid) || 0;
  const base = durationMs != null ? Number(durationMs) : muteBaseMs(env);
  const duration = Math.min(base * Math.pow(2, count), 60 * 60 * 1000);
  const until = now + duration;
  if (until > (state.globalMutes.get(uid) || 0)) state.globalMutes.set(uid, until);
  state.muteCounts.set(uid, count + 1);
  scheduleSave();
  return state.globalMutes.get(uid);
}
function unmuteUser(uid) {
  ensureLoaded();
  const had = state.globalMutes.delete(Number(uid));
  if (had) scheduleSave();
  return had;
}
function mutedUntil(uid, now = Date.now()) {
  ensureLoaded();
  const until = state.globalMutes.get(Number(uid)) || 0;
  if (until <= now) {
    if (until) { state.globalMutes.delete(Number(uid)); scheduleSave(); }
    return 0;
  }
  return until;
}
function isMuted(uid, now = Date.now()) {
  return mutedUntil(uid, now) > now || chatBannedUntil(uid, now) > now;
}

function addStrike(uid, now, env) {
  const list = (state.strikes.get(uid) || []).filter((t) => now - t < STRIKE_WINDOW_MS);
  list.push(now);
  if (list.length >= STRIKE_LIMIT) {
    state.strikes.delete(uid);
    return { strikes: list.length, muteUntil: muteUser(uid, null, now, env) };
  }
  state.strikes.set(uid, list);
  return { strikes: list.length, muteUntil: 0 };
}

// --- report: antrean prioritas + tindakan otomatis segera -------------------

function messageHash(text) {
  const norm = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

// Sembunyikan pesan terlapor dari pengiriman/replay berikutnya. Klien
// melaporkan teks seperti yang tampil (sudah tersensor "***") atau teks
// asli; kedua bentuk di-hash. Bentuk tersensor yang hanya "***" tidak
// disimpan agar tidak menyembunyikan semua pesan tersensor target.
function hideReportedMessage(target, message, now) {
  const raw = String(message || '').trim();
  if (!target || !raw) return false;
  const keys = [messageHash(raw)];
  const censored = censorText(raw).text;
  if (censored !== raw && censored.length > CENSOR.length) keys.push(messageHash(censored));
  for (const key of keys) {
    if (state.hiddenMessages.size >= HIDDEN_MESSAGES_MAX
        && !state.hiddenMessages.has(`${target}:${key}`)) {
      state.hiddenMessages.delete(state.hiddenMessages.keys().next().value);
    }
    state.hiddenMessages.set(`${target}:${key}`, now);
  }
  return true;
}

function isMessageHidden(senderUid, content, now = Date.now()) {
  const sender = Number(senderUid);
  if (!sender || !content || !enabled()) return false;
  ensureLoaded();
  for (const key of [messageHash(content), messageHash(censorText(String(content)).text)]) {
    const at = state.hiddenMessages.get(`${sender}:${key}`);
    if (at && now - at < HIDDEN_MESSAGE_TTL_MS) return true;
  }
  return false;
}

function chatBannedUntil(uid, now = Date.now()) {
  ensureLoaded();
  const until = state.chatBans.get(Number(uid)) || 0;
  if (until <= now) {
    if (until) { state.chatBans.delete(Number(uid)); scheduleSave(); }
    return 0;
  }
  return until;
}
function banChatUser(uid, durationMs = CHAT_BAN_MS, now = Date.now()) {
  ensureLoaded();
  uid = Number(uid);
  if (!uid) return 0;
  const count = state.muteCounts.get(uid) || 0;
  const duration = Math.min(durationMs * Math.pow(2, Math.min(count, 2)), 7 * CHAT_BAN_MS);
  const until = now + duration;
  if (until > (state.chatBans.get(uid) || 0)) state.chatBans.set(uid, until);
  state.muteCounts.set(uid, count + 1);
  state.hiddenSenders.set(uid, state.chatBans.get(uid));
  scheduleSave();
  return state.chatBans.get(uid);
}
function unbanChatUser(uid) {
  ensureLoaded();
  const had = state.chatBans.delete(Number(uid));
  state.hiddenSenders.delete(Number(uid));
  if (had) scheduleSave();
  return had;
}

// Skor risiko 0-100: bukti kategori sensor (maks 60) + ada pesan (10)
// + pelapor berbeda (8/orang, maks 40) + riwayat mute target (5x, maks
// 15). Pelapor berkredibilitas rendah (sering melapor tanpa bukti)
// skornya dipotong separuh.
const EVIDENCE_WEIGHT = { porn: 40, profanity: 25, insult: 25, link: 20, phone: 15, spam: 15 };
function riskScore(categories, hasMessage, distinctReporters, priorMutes, lowCredibility) {
  let evidence = 0;
  for (const c of categories || []) evidence += EVIDENCE_WEIGHT[c] || 0;
  evidence = Math.min(evidence, 60);
  let score = evidence + (hasMessage ? 10 : 0)
    + Math.min(distinctReporters, 5) * 8
    + Math.min(priorMutes || 0, 3) * 5;
  if (lowCredibility) score = Math.floor(score / 2);
  return { score: Math.min(100, score), evidence };
}
function priorityFor(risk) {
  if (risk >= 85) return 'critical';
  if (risk >= 70) return 'high';
  if (risk >= 40) return 'medium';
  return 'low';
}

/** Antrean prioritas report untuk host: risiko tertinggi dulu. */
function pendingReports(limit = 50) {
  ensureLoaded();
  return state.reportQueue.slice()
    .sort((a, b) => (b.risk - a.risk) || (a.at - b.at))
    .slice(0, Math.max(0, limit))
    .map((r) => Object.assign({}, r));
}

/**
 * Satu report masuk -> langsung ditangani otomatis saat itu juga:
 * pesan disembunyikan, skor risiko + prioritas dihitung, strike/mute/
 * ban chat sementara diterapkan bila bukti cukup kuat, lalu tercatat
 * di antrean prioritas. Tanpa isi pesan di mana pun.
 */
function report(reporterUid, targetUid, reason, message, now = Date.now(), env = process.env) {
  ensureLoaded();
  const reporter = Number(reporterUid);
  const target = Number(targetUid);
  const result = {
    accepted: false, duplicate: false, rateLimited: false, reports: 0,
    risk: 0, priority: 'low', action: 'none', messageHidden: false,
    autoMuted: false, chatBanned: false, muteUntil: 0, banUntil: 0
  };
  if (!enabled(env) || !reporter || !target || reporter === target) return result;

  // Anti banjir report palsu: batas per pelapor per jam.
  state.reporterHistory = state.reporterHistory
    .filter((r) => now - r.at < REPORT_WINDOW_MS);
  const mine = state.reporterHistory.filter((r) => r.reporter === reporter);
  if (mine.length >= REPORTER_HOURLY_MAX) { result.rateLimited = true; return result; }
  const lowCredibility = mine.filter((r) => !r.evidence).length >= REPORTER_NO_EVIDENCE_MAX;

  const recent = state.reports.filter((r) => r.target === target && now - r.at < REPORT_WINDOW_MS);
  result.reports = new Set(recent.map((r) => r.reporter)).size;
  if (recent.some((r) => r.reporter === reporter && now - r.at < REPORT_DEDUPE_MS)) {
    result.duplicate = true;
    return result;
  }

  const scanned = censorText(message || '');
  const hasMessage = !!String(message || '').trim();
  state.reports.push({
    reporter, target, reason: Number(reason) || 0, at: now,
    categories: scanned.categories,
    msgLen: String(message || '').length,
    msgHash: hasMessage ? messageHash(message) : ''
  });
  while (state.reports.length > REPORTS_MAX) state.reports.shift();
  const distinct = new Set(
    state.reports.filter((r) => r.target === target && now - r.at < REPORT_WINDOW_MS)
      .map((r) => r.reporter)).size;
  result.reports = distinct;
  result.accepted = true;
  result.messageHidden = hideReportedMessage(target, message, now);

  const { score, evidence } = riskScore(
    scanned.categories, hasMessage, distinct,
    state.muteCounts.get(target) || 0, lowCredibility);
  result.risk = score;
  result.priority = priorityFor(score);
  state.reporterHistory.push({ reporter, at: now, evidence: evidence > 0 });
  while (state.reporterHistory.length > 1000) state.reporterHistory.shift();

  // Tindakan otomatis segera. Mute/ban butuh bukti kategori, kecuali
  // sinyal komunitas sangat kuat (>=5 pelapor berbeda + ada pesan):
  // report bersih dari sedikit orang tidak bisa membungkam siapa pun.
  const badEvidence = scanned.categories.some(
    (c) => c === 'porn' || c === 'profanity' || c === 'insult');
  if (score >= 85 && evidence > 0 && !lowCredibility) {
    result.banUntil = banChatUser(target, CHAT_BAN_MS, now);
    result.chatBanned = true;
    result.action = 'chat-ban';
  } else if ((score >= 70 && evidence > 0)
      || (distinct >= REPORT_LIMIT && evidence > 0)
      || (distinct >= 5 && hasMessage)) {
    if (!isMuted(target, now)) {
      const mins = score >= 70 ? 60 : 10;
      result.muteUntil = muteUser(target, mins * 60 * 1000, now, env);
      result.autoMuted = true;
      state.hiddenSenders.set(target, result.muteUntil);
    } else {
      result.muteUntil = mutedUntil(target, now);
    }
    result.action = 'mute';
  } else if (badEvidence && score >= 40) {
    const s = addStrike(target, now, env);
    result.muteUntil = s.muteUntil;
    result.autoMuted = !!s.muteUntil;
    if (s.muteUntil) state.hiddenSenders.set(target, s.muteUntil);
    result.action = s.muteUntil ? 'mute' : 'strike';
  } else {
    result.action = result.messageHidden ? 'hide-message' : 'queued';
  }

  state.reportSeq += 1;
  state.reportQueue.push({
    id: state.reportSeq, reporter, target, reason: Number(reason) || 0,
    at: now, risk: result.risk, priority: result.priority,
    action: result.action, categories: scanned.categories,
    msgLen: String(message || '').length,
    msgHash: hasMessage ? messageHash(message) : '',
    reporters: distinct
  });
  while (state.reportQueue.length > REPORTS_MAX) state.reportQueue.shift();
  scheduleSave();
  return result;
}

// --- perintah chat -------------------------------------------------------------

const COMMAND_RE = /^\/(block|unblock|mute|unmute|report|blokir|lapor)\s+(\d{1,20})(?:\s+([\s\S]*))?$/i;

/**
 * Perintah moderasi dari chat. Mengembalikan null bila bukan perintah;
 * bila perintah, pesan tidak boleh disiarkan pemanggil.
 */
function handleCommand(uid, content, now = Date.now(), env = process.env) {
  const m = COMMAND_RE.exec(String(content || '').trim());
  if (!m) return null;
  const verb = m[1].toLowerCase();
  const target = Number(m[2]);
  const rest = (m[3] || '').trim();
  const out = { handled: true, action: verb, targetId: target, ok: false };
  if (!enabled(env) || !Number(uid) || !target || target === Number(uid)) {
    out.action = 'invalid';
    return out;
  }
  if (verb === 'block' || verb === 'blokir') out.ok = blockUser(uid, target) || isBlocked(uid, target);
  else if (verb === 'unblock') out.ok = unblockUser(uid, target);
  else if (verb === 'mute') out.ok = muteForUser(uid, target) || isMutedForUser(uid, target);
  else if (verb === 'unmute') out.ok = unmuteForUser(uid, target);
  else if (verb === 'report' || verb === 'lapor') {
    const res = report(uid, target, 0, rest, now, env);
    out.ok = res.accepted || res.duplicate;
    out.reports = res.reports;
    out.risk = res.risk;
    out.priority = res.priority;
    out.reportAction = res.action;
    out.autoMuted = res.autoMuted;
    out.chatBanned = res.chatBanned;
    out.muteUntil = res.muteUntil;
    out.banUntil = res.banUntil;
  }
  return out;
}

// --- keputusan per pesan -------------------------------------------------------

/**
 * Satu pesan player yang akan direlay. opts: { uid, content, channel,
 * peerId, isRecruit, now, env }. Hasil: { action: 'allow'|'censor'|'block',
 * content (tersensor bila lolos), categories, reason, strikes, muteUntil,
 * retryAfterMs }. Pemanggil wajib memakai content hasil dan membuang
 * pesan bila action='block' (tanpa echo/riwayat/mirror).
 */
function moderateMessage(opts = {}) {
  const env = opts.env || process.env;
  const now = opts.now != null ? Number(opts.now) : Date.now();
  const uid = Number(opts.uid);
  const raw = String(opts.content == null ? '' : opts.content);
  const decision = {
    action: 'allow', content: raw, categories: [], reason: null,
    strikes: 0, muteUntil: 0, retryAfterMs: 0
  };
  if (!enabled(env) || !uid) return decision;
  ensureLoaded();

  const banUntil = chatBannedUntil(uid, now);
  if (banUntil > now) {
    decision.action = 'block';
    decision.reason = 'chat-banned';
    decision.muteUntil = banUntil;
    decision.retryAfterMs = banUntil - now;
    decision.content = '';
    return decision;
  }
  const until = mutedUntil(uid, now);
  if (until > now) {
    decision.action = 'block';
    decision.reason = 'muted';
    decision.muteUntil = until;
    decision.retryAfterMs = until - now;
    decision.content = '';
    return decision;
  }

  // Rate limit jendela geser per pengirim (semua kanal chat gabungan).
  const rateMax = Math.max(1, Number(env.FF22_CHAT_RATE_MAX) || 8);
  const rateWindow = Math.max(1000, Number(env.FF22_CHAT_RATE_WINDOW_MS) || 10000);
  const attempts = (state.attempts.get(uid) || []).filter((t) => now - t < rateWindow);
  attempts.push(now);
  state.attempts.set(uid, attempts);
  if (attempts.length > rateMax) {
    const s = addStrike(uid, now, env);
    decision.action = 'block';
    decision.reason = 'rate-limit';
    decision.categories = ['spam'];
    decision.strikes = s.strikes;
    decision.muteUntil = s.muteUntil;
    decision.retryAfterMs = rateWindow - (now - attempts[0]);
    decision.content = '';
    return decision;
  }

  // Spam duplikat: isi sama berulang (rekrut dikecualikan, tombol
  // Rekrut memang mengirim posting yang sama).
  if (!opts.isRecruit && raw.trim()) {
    const key = raw.trim().toLowerCase();
    const dups = (state.duplicates.get(uid) || [])
      .filter((d) => now - d.at < DUPLICATE_WINDOW_MS);
    dups.push({ key, at: now });
    state.duplicates.set(uid, dups.slice(-50));
    if (dups.filter((d) => d.key === key).length >= DUPLICATE_LIMIT) {
      const s = addStrike(uid, now, env);
      decision.action = 'block';
      decision.reason = 'spam-duplicate';
      decision.categories = ['spam'];
      decision.strikes = s.strikes;
      decision.muteUntil = s.muteUntil;
      decision.content = '';
      return decision;
    }
  }

  const scanned = censorText(raw);
  decision.categories = scanned.categories;
  if (!scanned.hits.length) return decision;
  decision.content = scanned.text;

  const badHits = scanned.hits.filter((h) => h.categories.some(
    (c) => c === 'porn' || c === 'profanity' || c === 'insult'));
  const censoredChars = scanned.hits.reduce((n, h) => n + (h.end - h.start), 0);
  const pornLink = scanned.categories.includes('porn')
    && scanned.categories.includes('link');
  const excessive = badHits.length >= 3
    || (badHits.length >= 2 && raw.length > 0 && censoredChars / raw.length > 0.6);
  if (pornLink || excessive) {
    const s = addStrike(uid, now, env);
    decision.action = 'block';
    decision.reason = pornLink ? 'porn-link' : 'excessive';
    decision.strikes = s.strikes;
    decision.muteUntil = s.muteUntil;
    decision.content = '';
    return decision;
  }

  decision.action = 'censor';
  if (badHits.length) {
    const s = addStrike(uid, now, env);
    decision.strikes = s.strikes;
    decision.muteUntil = s.muteUntil;
  }
  return decision;
}

function stats(now = Date.now()) {
  ensureLoaded();
  return {
    blocks: [...state.blocks.values()].reduce((n, s) => n + s.size, 0),
    personalMutes: [...state.personalMutes.values()].reduce((n, s) => n + s.size, 0),
    globalMutes: [...state.globalMutes.values()].filter((u) => u > now).length,
    chatBans: [...state.chatBans.values()].filter((u) => u > now).length,
    reports: state.reports.length,
    queuedReports: state.reportQueue.length,
    hiddenMessages: state.hiddenMessages.size
  };
}

function resetForTests() {
  state.loaded = true; // jangan muat berkas lama di tengah tes
  state.blocks.clear();
  state.personalMutes.clear();
  state.globalMutes.clear();
  state.muteCounts.clear();
  state.reports = [];
  state.reportQueue = [];
  state.reportSeq = 0;
  state.reporterHistory = [];
  state.hiddenMessages.clear();
  state.hiddenSenders.clear();
  state.chatBans.clear();
  state.strikes.clear();
  state.attempts.clear();
  state.duplicates.clear();
}

module.exports = {
  CENSOR,
  censorText,
  moderateMessage,
  handleCommand,
  report,
  pendingReports,
  isMessageHidden,
  banChatUser,
  unbanChatUser,
  chatBannedUntil,
  blockUser,
  unblockUser,
  isBlocked,
  muteForUser,
  unmuteForUser,
  isMutedForUser,
  isHidden,
  muteUser,
  unmuteUser,
  isMuted,
  mutedUntil,
  stats,
  resetForTests,
  enabled
};

'use strict';

/**
 * Moderasi teks chat FF22LAN Social (murni, tanpa I/O, bisa dites unit).
 *
 * Aturan Kas: hasil sensor PERSIS "***" per span yang kena, berapa pun
 * panjang aslinya (kata kotor, link, maupun nomor HP).
 *
 * - porn / ancaman / ejekan berat  -> blocked (pesan ditolak, tidak disimpan)
 * - kata kotor / ejekan / bully    -> disensor "***"
 * - link / email / nomor HP        -> disensor "***"
 * - flood karakter/token berulang  -> blocked (spam)
 *
 * Deteksi tahan obfuskasi umum: leet (4nj1ng, b4ngs4t), huruf berulang
 * (anjiiing), dan pemisah antarhuruf (a.n.j.i.n.g, a n j i n g).
 * Batas kata dijaga supaya kata polos yang mengandung potongan kasar
 * (masuk, kelas, babinsa, detail, cuma) tidak ikut tersensor.
 * Akhiran Indonesia (nya/lah/kah/ku/mu) ikut tersensor bersama katanya.
 *
 * moderateText() tidak pernah mengembalikan/melog isi asli selain teks
 * hasil sensor; pemanggil hanya boleh melog kategori + jumlahnya.
 */

export const CENSOR = '***';

// Kategori yang memblokir pesan (tidak disimpan sama sekali).
const PORN = [
  'video porno', 'foto bugil', 'sex chat', 'chat sex', 'open bo', 'jasa bo',
  'porno', 'porn', 'bokep', 'hentai', 'onlyfans', 'ngentot', 'memek', 'pepek',
  'kontol', 'peler', 'titit', 'toket', 'tetek', 'jembut', 'coli', 'masturbasi',
  'bugil', 'telanjang', 'sange', 'horny', 'blowjob', 'handjob', 'pussy',
  'dick', 'cock', 'nudes', 'nude', 'pelacur', 'lonte', 'perek', 'sundal',
  'jablay', 'mesum', 'cabul', 'erotis', 'seks', 'sex', 'xxx'
];
const SEVERE = [ // ancaman / dorongan bunuh diri / slur berat
  'bunuh diri', 'kill yourself', 'mati aja', 'mati saja', 'bunuh kau',
  'bunuh kamu', 'ku bunuh', 'kubunuh', 'mampus', 'kys',
  'nigger', 'nigga', 'faggot'
];
// Kategori yang disensor "***" (pesan tetap terkirim).
const PROFANITY = [
  'motherfucker', 'bajingan', 'brengsek', 'bangsat', 'kampret', 'keparat',
  'sialan', 'anjing', 'anjir', 'anjay', 'jancok', 'jancuk', 'laknat',
  'setan', 'taik', 'babi', 'monyet', 'asu', 'asw', 'tai',
  'fucking', 'fuck', 'shit', 'bitch', 'bastard', 'asshole', 'damn'
];
const BULLY = [
  'tidak berguna', 'nggak berguna', 'gak berguna', 'tidak tahu diri',
  'otak udang', 'anak haram', 'haram jadah', 'kurang ajar', 'dasar miskin',
  'goblok', 'tolol', 'idiot', 'bego', 'dungu', 'bodoh', 'cupu', 'sampah',
  'pecundang', 'pengecut', 'jelek', 'gendut', 'cacat', 'autis'
];

const LEET = {
  a: 'a4@', b: 'b8', e: 'e3', g: 'g9', i: 'i1!|', l: 'l1', o: 'o0',
  s: 's5$', t: 't7', z: 'z2'
};
const SEP = '(?:[\\s._\\-*~]{0,2})'; // pemisah antarhuruf: a.n.j.i.n.g

function termPattern(term) {
  return term.split(' ').map((word) =>
    [...word].map((ch) => '[' + (LEET[ch] || ch) + ']+').join(SEP)
  ).join('(?:[\\s._\\-]+)');
}
function categoryRegex(terms) {
  const alt = [...terms].sort((a, b) => b.length - a.length)
    .map(termPattern).join('|');
  // Akhiran -nya/-lah/-kah/-ku/-mu ikut kena; batas kata anti false-positive.
  return new RegExp('(?<![a-z0-9])(?:' + alt + ')(?:nya|lah|kah|ku|mu)?(?![a-z0-9])', 'gi');
}

const TLD = 'com|net|org|id|io|gg|me|co|xyz|site|online|top|info|biz|app|dev|link|click|store|shop|tv|cc|ly|gl|to|pro|vip|live|fun';
const LINK_PATTERNS = [
  /\b(?:https?|hxxps?|ftp):\/\/[^\s]+/gi,
  /\bwww\.[^\s]+/gi,
  new RegExp('(?<![\\w@.\\-])(?:[a-z0-9-]+\\.)+(?:' + TLD + ')(?:/[^\\s]*)?(?![\\w-])', 'gi'),
  new RegExp('\\b[a-z0-9-]+\\s*(?:\\[\\.\\]|\\(\\.\\)|\\{\\.\\})\\s*(?:' + TLD + ')(?:/[^\\s]*)?', 'gi'),
  new RegExp('\\b[a-z0-9-]+\\s+dot\\s+(?:' + TLD + ')\\b', 'gi'),
  new RegExp('\\b[a-z0-9-]{2,}\\s\\.\\s(?:' + TLD + ')\\b', 'gi'),
  /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi // email = PII, sensor juga
];
const PHONE_PATTERNS = [
  // Indonesia: +62 / 62 / 0 lalu 8xx, pemisah spasi/titik/strip bebas.
  /(?<![\d+])(?:\+62|62|0)[\s.\-]?8(?:[\s.\-]?\d){7,11}(?!\d)/g,
  /\(\s*0?8\d{2,3}\s*\)(?:[\s.\-]?\d){6,10}(?!\d)/g,
  // Internasional umum: +<kode negara> diikuti 8-13 digit berpemisah.
  /(?<!\d)\+\d{1,3}(?:[\s.\-]?\d){7,12}(?!\d)/g
];
const SPAM_PATTERNS = [
  /(.)\1{15,}/g,                    // flood satu karakter 16+
  /\b(\S{1,12})(?:\s+\1){7,}/gi     // token sama diulang 8x+
];

const RULES = [
  { category: 'porn', blocked: true, priority: 0, regexes: [categoryRegex(PORN)] },
  { category: 'bullying', blocked: true, priority: 1, regexes: [categoryRegex(SEVERE)] },
  { category: 'profanity', blocked: false, priority: 2, regexes: [categoryRegex(PROFANITY)] },
  { category: 'bullying', blocked: false, priority: 3, regexes: [categoryRegex(BULLY)] },
  { category: 'link', blocked: false, priority: 4, regexes: LINK_PATTERNS, trimTail: true },
  { category: 'phone', blocked: false, priority: 5, regexes: PHONE_PATTERNS },
  { category: 'spam', blocked: true, priority: 6, regexes: SPAM_PATTERNS }
];

export function moderateText(input) {
  const text = String(input == null ? '' : input);
  const spans = [];
  for (const rule of RULES) {
    for (const re of rule.regexes) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        let end = m.index + m[0].length;
        if (rule.trimTail) { // tanda baca akhir kalimat bukan bagian link
          while (end > m.index && '.,!?;:'.includes(text[end - 1])) end--;
        }
        if (end > m.index) {
          spans.push({ start: m.index, end, category: rule.category,
            blocked: rule.blocked, priority: rule.priority });
        }
        if (m[0].length === 0) re.lastIndex++;
      }
    }
  }
  if (!spans.length) {
    return { text, blocked: false, blockCategory: null, censored: false, categories: {} };
  }
  // Gabung span tumpang tindih (mis. link berisi kata porn, HP format
  // internasional yang juga kena pola Indonesia) jadi satu "***".
  spans.sort((a, b) => a.start - b.start || a.priority - b.priority
    || (b.end - b.start) - (a.end - a.start));
  const merged = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start < last.end) {
      last.end = Math.max(last.end, s.end);
      if (s.priority < last.priority) { last.category = s.category; last.priority = s.priority; }
      last.blocked = last.blocked || s.blocked;
      if (s.blocked && !last.blockCategory) last.blockCategory = s.category;
    } else {
      merged.push({ ...s, blockCategory: s.blocked ? s.category : null });
    }
  }
  const categories = {};
  let blocked = false;
  let blockCategory = null;
  let out = '';
  let pos = 0;
  for (const s of merged) {
    categories[s.category] = (categories[s.category] || 0) + 1;
    if (s.blocked) { blocked = true; blockCategory = blockCategory || s.blockCategory || s.category; }
    out += text.slice(pos, s.start) + CENSOR;
    pos = s.end;
  }
  out += text.slice(pos);
  return { text: out, blocked, blockCategory, censored: true, categories };
}

// Ringkasan kategori untuk log: hanya nama+jumlah, tanpa isi pesan.
export function categorySummary(categories) {
  return Object.entries(categories || {})
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => k + ':' + v).join(',');
}

// Tes statis dashboard publik agregat + tes logika sanitasi klien.
// Jalankan: node --test dashboard-draft/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  sanitizeStats, demoStats, STATS_ENDPOINT, MAX_HISTORY_POINTS,
} from "../public/dashboard.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const html = read("public/index.html");
const css = read("public/dashboard.css");
const js = read("public/dashboard.js");
const contract = read("CONTRACT.md");
const schema = JSON.parse(read("public-stats.schema.json"));
const example = JSON.parse(read("example-response.json"));

const CONTRACT_KEYS = [
  "schema_version", "generated_at", "status", "online_5m_avg",
  "chat_last_1h", "chat_last_24h", "load_percent", "latency_p50_ms",
  "latency_p95_ms", "error_rate_percent_1h", "requests_per_minute_5m_avg",
  "uptime_percent_30d", "accounts_total", "accounts", "history",
];
const ACCOUNT_KEYS = ["nickname", "uid", "guild", "guild_name", "guild_tag", "online",
  "replay_count", "maps_downloaded", "backsound_owned"];
const POINT_KEYS = ["t", "online", "chat_count", "load_percent", "latency_p95_ms"];

test("semua berkas draf ada", () => {
  for (const rel of [
    "README.md", "CONTRACT.md", "public-stats.schema.json",
    "example-response.json", "public/index.html", "public/dashboard.css",
    "public/dashboard.js", "test/dashboard-static.test.mjs",
  ]) assert.ok(existsSync(join(root, rel)), rel);
});

test("aset publik tanpa field pribadi selain nama/ID/guild akun", () => {
  // v2.49 (permintaan Kas): nickname/uid/guild/online akun BOLEH tampil;
  // email/telepon/password/token/profile_id/public key tetap terlarang.
  const forbidden = [
    /\bemail\b/i, /\bphone\b/i, /\bpassword\b/i, /\btoken\b/i,
    /\bprofile[_-]?id\b/i, /\bpublic[_-]?key\b/i,
    /\bauthorization\b/i, /\bcookie\b/i, /\bmessage[_-]?(text|body|content)\b/i,
    /\bip[_-]?address\b/i, /\bremote[_-]?addr\b/i, /\bavatar\b/i, /\bbio\b/i,
  ];
  for (const [name, text] of [["index.html", html], ["dashboard.css", css], ["dashboard.js", js]]) {
    for (const re of forbidden) assert.doesNotMatch(text, re, `${name}: ${re}`);
  }
});

test("aset publik tanpa sumber daya eksternal dan tanpa sink XSS", () => {
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(css, /https?:\/\/|@import|url\(/);
  // Satu-satunya URL di JS adalah namespace SVG (bukan permintaan jaringan).
  assert.doesNotMatch(js.replaceAll("http://www.w3.org/2000/svg", ""), /https?:\/\//);
  for (const re of [
    /innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/,
    /\beval\s*\(/, /new Function/, /localStorage/, /sessionStorage/,
  ]) assert.doesNotMatch(js, re, String(re));
  assert.match(js, /textContent/);
  assert.match(js, /createElementNS/);
});

test("halaman: CSP ketat, tanpa skrip/gaya inline, bahasa Indonesia", () => {
  assert.match(html, /<html lang="id">/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /script-src 'self'/);
  assert.match(html, /connect-src 'self'/);
  assert.doesNotMatch(html, /<style[\s>]/);
  assert.doesNotMatch(html, /\son\w+\s*=/);
  assert.doesNotMatch(html, /\sstyle\s*=/);
  for (const tag of html.match(/<script[^>]*>/g) ?? []) {
    assert.match(tag, /src="\.\/dashboard\.js"/, tag);
  }
});

test("semua id yang dipakai JS ada di HTML", () => {
  const ids = new Set();
  for (const m of js.matchAll(/getElementById\("([^"]+)"\)/g)) ids.add(m[1]);
  for (const m of js.matchAll(/setText\("([^"]+)"/g)) ids.add(m[1]);
  assert.ok(ids.size >= 10);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), id);
});

test("klien: endpoint tetap, tanpa kredensial, demo berlabel, refresh 60 dtk", () => {
  assert.equal(STATS_ENDPOINT, "/v1/public/stats");
  assert.match(js, /credentials:\s*"omit"/);
  assert.match(js, /referrerPolicy:\s*"no-referrer"/);
  assert.match(js, /AbortController/);
  assert.match(js, /60_000/);
  assert.match(js, /get\("demo"\) === "1"/);
  assert.match(html, /Mode demo: angka di bawah adalah data contoh/);
  // Endpoint tidak boleh bisa diganti lewat parameter query.
  assert.doesNotMatch(js, /searchParams\.get\("(url|endpoint|api)"\)/i);
});

test("kontrak memuat aturan privasi, cache, dan checklist integrasi", () => {
  for (const needle of [
    "GET /v1/public/stats", "additionalProperties: false",
    "Cache-Control: public, max-age=30, s-maxage=60",
    "Tanpa parameter query", "differencing",
    "null` bila < 5", "Kelipatan 5", "Kelipatan 10 ms",
    "tidak** dipecah global vs DM", "Checklist penerimaan integrasi",
    "Content-Security-Policy", "credentials: \"omit\"",
  ]) assert.ok(contract.includes(needle), needle);
});

test("skema: field persis kontrak dan menolak field ekstra", () => {
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties).sort(), [...CONTRACT_KEYS].sort());
  assert.deepEqual([...schema.required].sort(), [...CONTRACT_KEYS].sort());
  const point = schema.$defs.historyPoint;
  assert.equal(point.additionalProperties, false);
  assert.deepEqual(Object.keys(point.properties).sort(), [...POINT_KEYS].sort());
  assert.deepEqual(schema.properties.status.enum,
    ["operational", "degraded", "maintenance", "down"]);
  assert.equal(schema.properties.history.maxItems, MAX_HISTORY_POINTS);
  assert.equal(schema.properties.load_percent.multipleOf, 5);
});

test("contoh respons sesuai kontrak dan aturan presisi", () => {
  assert.deepEqual(Object.keys(example).sort(), [...CONTRACT_KEYS].sort());
  assert.equal(example.schema_version, 1);
  for (const key of ["online_5m_avg", "chat_last_1h", "chat_last_24h"]) {
    assert.ok(example[key] === null || example[key] >= 5, key);
  }
  assert.equal(example.load_percent % 5, 0);
  assert.equal(example.latency_p50_ms % 10, 0);
  assert.equal(example.latency_p95_ms % 10, 0);
  assert.equal(example.requests_per_minute_5m_avg % 10, 0);
  for (const p of example.history) {
    assert.deepEqual(Object.keys(p).sort(), [...POINT_KEYS].sort());
    assert.ok(p.online === null || p.online >= 5);
    assert.ok(p.chat_count === null || p.chat_count >= 5);
    if (p.load_percent !== null) assert.equal(p.load_percent % 5, 0);
    if (p.latency_p95_ms !== null) assert.equal(p.latency_p95_ms % 10, 0);
  }
  // Contoh harus lolos sanitasi klien tanpa berubah makna.
  assert.equal(example.accounts_total, 128);
  assert.ok(example.accounts.length <= 100);
  for (const account of example.accounts) {
    assert.deepEqual(Object.keys(account).sort(), [...ACCOUNT_KEYS].sort());
  }
  const clean = sanitizeStats(example);
  assert.equal(clean.accounts_total, example.accounts_total);
  assert.deepEqual(clean.accounts, example.accounts);
  assert.equal(clean.online_5m_avg, example.online_5m_avg);
  assert.equal(clean.history.length, example.history.length);
});

const base = () => structuredClone(example);

test("sanitasi membuang field pribadi dan nilai rahasia apa pun", () => {
  const dirty = base();
  dirty.user_id = "RAHASIA-1";
  dirty.nickname = "RAHASIA-2";
  dirty.message_text = "RAHASIA-3";
  dirty.remote_addr = "RAHASIA-4";
  dirty.history[0].sender = "RAHASIA-5";
  dirty.accounts[0].email = "RAHASIA-6";
  dirty.accounts[0].bio = "RAHASIA-7";
  dirty.accounts[0].profile_id = "RAHASIA-8";
  dirty.accounts.push({ nickname: "Rusak", uid: "bukan-angka", online: true });
  const clean = sanitizeStats(dirty);
  assert.deepEqual(Object.keys(clean).sort(), [...CONTRACT_KEYS].sort());
  assert.deepEqual(Object.keys(clean.history[0]).sort(), [...POINT_KEYS].sort());
  assert.equal(clean.accounts.length, example.accounts.length);
  assert.deepEqual(Object.keys(clean.accounts[0]).sort(), [...ACCOUNT_KEYS].sort());
  assert.doesNotMatch(JSON.stringify(clean), /RAHASIA/);
});

test("sanitasi menampilkan nilai kecil real-time apa adanya", () => {
  const raw = base();
  raw.online_5m_avg = 3;
  raw.chat_last_1h = 4;
  raw.load_percent = 37;
  raw.latency_p95_ms = 237;
  raw.requests_per_minute_5m_avg = 7;
  raw.error_rate_percent_1h = 0.26;
  raw.history = [{
    t: "2026-12-19T12:00:00Z", online: 2, chat_count: 1,
    load_percent: 33, latency_p95_ms: 104,
  }];
  const clean = sanitizeStats(raw);
  assert.equal(clean.online_5m_avg, 3);
  assert.equal(clean.chat_last_1h, 4);
  assert.equal(clean.load_percent, 37);
  assert.equal(clean.latency_p95_ms, 237);
  assert.equal(clean.requests_per_minute_5m_avg, 7);
  assert.equal(clean.error_rate_percent_1h, 0.3);
  assert.equal(clean.history[0].online, 2);
  assert.equal(clean.history[0].chat_count, 1);
  assert.equal(clean.history[0].load_percent, 33);
  assert.equal(clean.history[0].latency_p95_ms, 104);
});

test("sanitasi menolak respons tidak layak dan tipe yang salah", () => {
  assert.equal(sanitizeStats(null), null);
  assert.equal(sanitizeStats("operational"), null);
  assert.equal(sanitizeStats({ ...base(), schema_version: 2 }), null);
  assert.equal(sanitizeStats({ ...base(), generated_at: "bukan-tanggal" }), null);
  assert.equal(sanitizeStats({ ...base(), status: "<script>" }).status, "unknown");
  const typed = sanitizeStats({ ...base(), online_5m_avg: "128", load_percent: 500 });
  assert.equal(typed.online_5m_avg, null);
  assert.equal(typed.load_percent, null);
});

test("riwayat diurutkan, didedupe, dan dibatasi 72 titik", () => {
  const raw = base();
  raw.history = [];
  for (let i = 99; i >= 0; i -= 1) {
    raw.history.push({
      t: new Date(Date.UTC(2026, 11, 19, 0, i * 5)).toISOString(),
      online: 50, chat_count: 20, load_percent: 40, latency_p95_ms: 200,
    });
  }
  raw.history.push({ ...raw.history[0] }); // duplikat waktu
  raw.history.push({ t: "rusak", online: 50, chat_count: 20, load_percent: 40, latency_p95_ms: 200 });
  const clean = sanitizeStats(raw);
  assert.equal(clean.history.length, MAX_HISTORY_POINTS);
  const times = clean.history.map((p) => p.t);
  assert.deepEqual(times, [...times].sort());
  assert.equal(new Set(times).size, times.length);
});

test("data demo lolos sanitasi", () => {
  const demo = demoStats(new Date("2026-12-19T12:37:00Z"));
  assert.equal(demo.status, "operational");
  assert.equal(demo.accounts_total, 3);
  assert.equal(demo.accounts.length, 3);
  assert.equal(demo.accounts[0].guild_name, "Guild Contoh");
  assert.equal(demo.history.length, MAX_HISTORY_POINTS);
  for (const p of demo.history) {
    assert.ok(p.online === null || p.online >= 5);
    assert.ok(p.chat_count === null || p.chat_count >= 5);
    if (p.load_percent !== null) assert.equal(p.load_percent % 5, 0);
  }
});

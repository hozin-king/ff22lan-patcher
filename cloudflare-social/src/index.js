'use strict';

import { moderateText, categorySummary } from './moderation.js';
import { computeReportRisk, reporterWeight, reporterRestricted } from './report-risk.js';
import { handlePublicStats, recordRequestMetric } from './public-stats.js';
import { DASHBOARD_HTML, DASHBOARD_CSS, DASHBOARD_JS } from './dashboard-assets.js';

/**
 * FF22LAN Social — Cloudflare Worker + D1 (belum deploy).
 *
 * Cakupan terbatas sesuai Kas: profil/bio, tambah teman + daftar
 * teman, chat DM + chat global, leaderboard teman, event
 * download-cache (klien cache offline, update saat online),
 * presence heartbeat + lobby jarak jauh undangan teman (v2.48),
 * guild lengkap + dashboard akun terdaftar (v2.49),
 * settings sync upload/download per akun (v2.49.1),
 * cloud sync replay metadata + map + backsound per akun (v2.49.2).
 * Se-lobby saja di sisi game; backend ini tidak membuka match
 * publik dan tidak mewajibkan port match.
 *
 * Keamanan:
 * - Auth tanda tangan profil Ed25519: challenge nonce sekali pakai
 *   (5 menit) -> sesi token acak 1 jam, di D1 hanya hash SHA-256.
 *   Private key tidak pernah dikirim/disimpan/dilog.
 * - Anti spoof: uid sesi harus sama dengan uid aksi; public key
 *   profil terikat saat pertama daftar, ganti key ditolak. Profil
 *   lama boleh migrasi ke uid baru (8-9 digit) yang belum dipakai:
 *   semua referensi uid lama pindah dalam satu batch, hanya sesudah
 *   tanda tangan Ed25519 untuk uid baru terbukti di /verify.
 * - Anti replay: nonce challenge + nonce sync server sekali pakai,
 *   timestamp sync maks 5 menit.
 * - Rate limit per IP+profil per menit di D1.
 * - Moderasi chat (src/moderation.js): porn/ancaman/spam flood
 *   diblokir, kata kotor/ejekan/bully/link/nomor HP disensor
 *   persis "***"; spam duplikat + burst rate limit; report/block/
 *   mute pribadi + mute/ban sistem (moderator HMAC / otomatis).
 *   Report langsung ditangani: pesan disembunyikan seketika, masuk
 *   antrean prioritas berskor risiko (kategori + pelapor unik
 *   berbobot kepercayaan + koroborasi sensor + riwayat target),
 *   auto mute/ban sementara hanya bila gerbang bukti kuat lolos;
 *   pelapor terbukti sering palsu tidak bisa menyembunyikan pesan
 *   sendirian dan report massal serentak didiskon. Log ringkas:
 *   hanya uid/aksi/kategori/jumlah, TIDAK PERNAH isi pesan, nomor,
 *   link, atau catatan laporan.
 * - Validasi ketat ukuran/tipe; token/secret tidak pernah di log
 *   atau respons. Sync server-ke-server (game host) memakai HMAC
 *   FF22_SOCIAL_SYNC_SECRET (wrangler secret, bukan di repo/APK).
 */

const SESSION_TTL_MS = 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_BODY = 32 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra }
  });
}
function err(status, code) { return json({ ok: false, error: code }, status); }
function now() { return Date.now(); }
// UID 8-9 digit: 10000000..999999999 (mis. 12345678 Kas).
function validUid(v) { return Number.isSafeInteger(v) && v >= 10000000 && v <= 999999999; }
function cleanText(v, max) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}
function b64ToBytes(s) {
  const bin = atob(String(s || '').replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function bytesToHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function sha256Hex(text) {
  return bytesToHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}
function timingSafeEqual(a, b) {
  const x = String(a || ''); const y = String(b || '');
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}
function randomToken() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return bytesToHex(b.buffer);
}

async function rateLimit(env, bucket, limit, windowMs = 60000) {
  const windowStart = Math.floor(now() / windowMs) * windowMs;
  const key = bucket + ':' + windowStart;
  const row = await env.DB.prepare(
    'INSERT INTO rate_limits(bucket, window_start, count) VALUES(?,?,1) '
    + 'ON CONFLICT(bucket) DO UPDATE SET count = count + 1 RETURNING count')
    .bind(key, windowStart).first();
  return Number(row.count) <= limit;
}

async function readJson(req) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_BODY) return null;
  const text = await req.text();
  if (text.length > MAX_BODY) return null;
  try { return JSON.parse(text || '{}'); } catch (_) { return null; }
}

async function sessionAuth(req, env) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    'SELECT uid, profile_id, expires_at, last_seen_at FROM sessions WHERE token_hash = ?')
    .bind(tokenHash).first();
  if (!row || Number(row.expires_at) < now()) return null;
  // Aktivitas untuk agregat online dashboard: maks 1 tulis/menit/sesi,
  // hanya timestamp di baris sesi sendiri; gagal tidak menggagalkan auth.
  if (Number(row.last_seen_at || 0) < now() - 60000) {
    try {
      await env.DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?')
        .bind(now(), tokenHash).run();
    } catch (_) { /* abaikan */ }
  }
  return { uid: Number(row.uid), profileId: row.profile_id };
}

// Sync game host: HMAC-SHA256(secret, timestamp.nonce.bodyHash),
// header x-ff22-sync: timestamp.nonce.signatureHex
async function syncAuth(req, env, rawBody) {
  const secret = env.FF22_SOCIAL_SYNC_SECRET || '';
  if (!secret) return false;
  const parts = String(req.headers.get('x-ff22-sync') || '').split('.');
  if (parts.length !== 3) return false;
  const [ts, nonce, sig] = parts;
  if (!/^\d+$/.test(ts) || Math.abs(now() - Number(ts)) > 5 * 60 * 1000) return false;
  if (!/^[a-f0-9]{32,64}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(sig)) return false;
  const key = await crypto.subtle.importKey('raw',
    new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bodyHash = await sha256Hex(rawBody || '');
  const mac = await crypto.subtle.sign('HMAC', key,
    new TextEncoder().encode(`${ts}.${nonce}.${bodyHash}`));
  if (!timingSafeEqual(bytesToHex(mac), sig)) return false;
  const seen = await env.DB.prepare(
    'SELECT nonce FROM sync_nonces WHERE nonce = ?').bind(nonce).first();
  if (seen) return false;
  await env.DB.prepare('INSERT INTO sync_nonces(nonce, expires_at) VALUES(?,?)')
    .bind(nonce, now() + CHALLENGE_TTL_MS).run();
  return true;
}

// Manifest event: bila payload.events ada, aset wajib https + sha256 hex
// supaya klien bisa verifikasi unduhan cache offline sebelum dipakai.
function validEventPayload(payload) {
  if (payload.events === undefined) return true;
  if (!Array.isArray(payload.events) || payload.events.length > 100) return false;
  for (const e of payload.events) {
    if (!e || typeof e !== 'object') return false;
    if (e.assets === undefined) continue;
    if (!Array.isArray(e.assets) || e.assets.length > 50) return false;
    for (const a of e.assets) {
      if (!a || typeof a.url !== 'string' || !a.url.startsWith('https://')) return false;
      if (!/^[a-f0-9]{64}$/.test(a.sha256 || '')) return false;
      if (!Number.isSafeInteger(a.size) || a.size < 0) return false;
    }
  }
  return true;
}

function publicProfile(row) {
  if (!row) return null;
  return {
    uid: Number(row.uid), nickname: row.nickname || '', bio: row.bio || '',
    level: Number(row.level || 1), ranking_points: Number(row.ranking_points || 0),
    head_pic: Number(row.head_pic || 0), banner_id: Number(row.banner_id || 0),
    updated_at: Number(row.updated_at || 0),
    // Guild publik (nama/tag/peran saja); null bila belum bergabung
    // atau kueri pemanggil tidak ikut mengambilnya.
    guild: row.guild_name ? {
      id: Number(row.guild_id), name: row.guild_name,
      tag: row.guild_tag || '', role: row.guild_role || 'member'
    } : null
  };
}

// Potongan SQL guild untuk profil beralias p (profil publik/teman/dll).
const PROFILE_GUILD_COLS = ', gm.guild_id AS guild_id, gm.role AS guild_role, '
  + 'g.name AS guild_name, g.tag AS guild_tag ';
const PROFILE_GUILD_JOIN = ' LEFT JOIN guild_members gm ON gm.uid = p.uid '
  + 'LEFT JOIN guilds g ON g.id = gm.guild_id ';

// --- Moderasi: log ringkas, sanksi, blokir ---
const REPORT_REASONS = ['porn', 'profanity', 'bullying', 'spam', 'link', 'phone', 'other'];
const AUTO_MUTE_THRESHOLD = 5;        // pelanggaran diblokir dalam 10 menit
const AUTO_MUTE_WINDOW_MS = 10 * 60 * 1000;
const AUTO_MUTE_MS = 15 * 60 * 1000; // mute sistem otomatis 15 menit
const MOD_LOG_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

// Log ringkas TANPA isi sensitif: pemanggil hanya boleh mengisi
// uid/aksi/kategori/kind/id pesan + detail kode/ringkasan kategori.
async function logModeration(env, e) {
  // Pertahanan berlapis: detail/kategori hanya kode + angka ringkas,
  // karakter lain dibuang supaya isi sensitif tidak bisa bocor ke log
  // walau pemanggil keliru mengisinya.
  const code = (v, max) => String(v || '').replace(/[^a-zA-Z0-9:+,._-]/g, '').slice(0, max);
  const entry = {
    actor_uid: e.actor ?? null, target_uid: e.target ?? null,
    action: code(e.action, 40), category: code(e.category, 60),
    kind: code(e.kind, 20),
    message_id: e.messageId ?? null, detail: code(e.detail, 160)
  };
  console.log(JSON.stringify({ event: 'moderation', ...entry }));
  try {
    await env.DB.prepare(
      'INSERT INTO moderation_log(actor_uid, target_uid, action, category, kind, message_id, detail, created_at) '
      + 'VALUES(?,?,?,?,?,?,?,?)')
      .bind(entry.actor_uid, entry.target_uid, entry.action, entry.category,
        entry.kind, entry.message_id, entry.detail, now()).run();
    await env.DB.prepare('DELETE FROM moderation_log WHERE created_at < ?')
      .bind(now() - MOD_LOG_RETENTION_MS).run();
  } catch (_) { /* log gagal tidak boleh menggagalkan aksi pengguna */ }
}

async function activeSanction(env, uid) {
  const row = await env.DB.prepare(
    'SELECT muted_until, banned_until, reason_category, source FROM user_sanctions WHERE uid = ?')
    .bind(uid).first();
  if (!row) return null;
  return (Number(row.muted_until) > now() || Number(row.banned_until || 0) > now())
    ? row : null;
}

async function upsertSanction(env, uid, mutedUntil, category, source, bannedUntil = 0) {
  await env.DB.prepare(
    'INSERT INTO user_sanctions(uid, muted_until, banned_until, reason_category, source, created_at, updated_at) '
    + 'VALUES(?,?,?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET '
    + 'muted_until = MAX(user_sanctions.muted_until, excluded.muted_until), '
    + 'banned_until = MAX(user_sanctions.banned_until, excluded.banned_until), '
    + 'reason_category = excluded.reason_category, source = excluded.source, '
    + 'updated_at = excluded.updated_at')
    .bind(uid, mutedUntil, bannedUntil, category || '', source, now(), now()).run();
  const row = await env.DB.prepare(
    'SELECT muted_until, banned_until FROM user_sanctions WHERE uid = ?').bind(uid).first();
  return { mutedUntil: Number(row.muted_until), bannedUntil: Number(row.banned_until || 0) };
}

// Pelanggaran yang diblokir berulang -> mute sistem otomatis.
async function escalateViolations(env, uid, category) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM moderation_log WHERE actor_uid = ? "
    + "AND action IN ('content_blocked','spam_blocked') AND created_at > ?")
    .bind(uid, now() - AUTO_MUTE_WINDOW_MS).first();
  if (Number(row && row.c || 0) < AUTO_MUTE_THRESHOLD) return null;
  const { mutedUntil } = await upsertSanction(env, uid, now() + AUTO_MUTE_MS, category, 'auto');
  await logModeration(env, { target: uid, action: 'auto_mute', category,
    detail: 'violations:' + Number(row.c) });
  return mutedUntil;
}

// --- Report otomatis: skor risiko, sembunyikan, sanksi sementara ---
function parseCategorySummary(summary) {
  const out = {};
  for (const part of String(summary || '').split(',')) {
    const [k, v] = part.split(':');
    if (k && Number(v) > 0) out[k] = Number(v);
  }
  return out;
}

async function reporterHistory(env, uid) {
  const row = await env.DB.prepare(
    "SELECT SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) AS resolved, "
    + "SUM(CASE WHEN status = 'dismissed' THEN 1 ELSE 0 END) AS dismissed "
    + 'FROM chat_reports WHERE reporter_uid = ? AND created_at > ?')
    .bind(uid, now() - 90 * 24 * 60 * 60 * 1000).first();
  return { resolved: Number(row && row.resolved || 0),
    dismissed: Number(row && row.dismissed || 0) };
}

async function targetHistory(env, uid) {
  const since = now() - 30 * 24 * 60 * 60 * 1000;
  const log = await env.DB.prepare(
    "SELECT SUM(CASE WHEN action IN ('content_blocked','spam_blocked') THEN 1 ELSE 0 END) AS blocked, "
    + "SUM(CASE WHEN action = 'censored' THEN 1 ELSE 0 END) AS censored, "
    + "SUM(CASE WHEN action IN ('auto_mute','auto_ban','moderator_mute','moderator_ban') THEN 1 ELSE 0 END) AS sanctions "
    + 'FROM moderation_log WHERE (actor_uid = ? OR target_uid = ?) AND created_at > ?')
    .bind(uid, uid, since).first();
  const rep = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM chat_reports WHERE target_uid = ? AND status = 'resolved'")
    .bind(uid).first();
  return {
    blocked: Number(log && log.blocked || 0),
    censored: Number(log && log.censored || 0),
    sanctions: Number(log && log.sanctions || 0),
    resolvedReports: Number(rep && rep.c || 0)
  };
}

/**
 * Tangani kelompok report pending (pesan sama, atau target sama untuk
 * report tanpa pesan) secepatnya sesudah report masuk:
 * 1) skor risiko + prioritas antrean diperbarui untuk seluruh kelompok;
 * 2) pesan langsung disembunyikan, kecuali satu-satunya pelapor
 *    terbukti sering palsu (anti report palsu);
 * 3) auto mute/ban sementara bila gerbang bukti kuat lolos, tanpa
 *    memperpanjang sanksi aktif yang setara berulang-ulang.
 * Log hanya kode/hitungan. Mengembalikan ringkasan untuk respons.
 */
async function handleReportGroup(env, { targetUid, messageId, messageCategories }) {
  const group = messageId != null
    ? await env.DB.prepare(
        "SELECT id, reporter_uid, reason, reporter_weight, created_at FROM chat_reports "
        + "WHERE message_id = ? AND status = 'pending'").bind(messageId).all()
    : await env.DB.prepare(
        "SELECT id, reporter_uid, reason, reporter_weight, created_at FROM chat_reports "
        + "WHERE target_uid = ? AND message_id IS NULL AND status = 'pending' "
        + 'AND created_at > ?').bind(targetUid, now() - 24 * 60 * 60 * 1000).all();
  const rows = group.results || [];
  // Pelapor unik: bobot tertinggi per pelapor (report dobel tidak menumpuk).
  const byReporter = new Map();
  for (const r of rows) {
    const prev = byReporter.get(r.reporter_uid);
    if (!prev || Number(r.reporter_weight) > Number(prev.reporter_weight)) {
      byReporter.set(r.reporter_uid, r);
    }
  }
  const reporters = [...byReporter.values()].map((r) => ({
    weight: Number(r.reporter_weight), createdAt: Number(r.created_at)
  }));
  const risk = computeReportRisk({
    reasons: rows.map((r) => r.reason),
    reporters,
    messageCategories: parseCategorySummary(messageCategories),
    targetHistory: await targetHistory(env, targetUid)
  });

  // Sembunyikan langsung bila ada pelapor yang tidak terbukti palsu.
  let hidden = false;
  if (messageId != null) {
    const msg = await env.DB.prepare(
      'SELECT hidden_at FROM chat_messages WHERE id = ?').bind(messageId).first();
    hidden = !!(msg && msg.hidden_at);
    const credible = reporters.some((r) => r.weight > 0.2);
    if (!hidden && credible) {
      await env.DB.prepare(
        'UPDATE chat_messages SET hidden_at = ?, hidden_reason = ? WHERE id = ?')
        .bind(now(), risk.topReason, messageId).run();
      hidden = true;
      await logModeration(env, { target: targetUid, action: 'message_hidden',
        category: risk.topReason, messageId,
        detail: 'risk:' + risk.score + ',reporters:' + risk.uniqueReporters });
    }
  }

  // Sanksi otomatis sementara, hanya naik kelas / sanksi baru.
  let applied = 'none';
  if (risk.autoAction !== 'none') {
    const active = await activeSanction(env, targetUid);
    const alreadyBanned = active && Number(active.banned_until || 0) > now();
    const alreadyMuted = active && Number(active.muted_until) > now();
    const until = now() + risk.durationMinutes * 60000;
    if (risk.autoAction === 'ban' && !alreadyBanned) {
      await upsertSanction(env, targetUid, until, risk.topReason, 'auto', until);
      applied = 'ban';
    } else if (risk.autoAction === 'mute' && !alreadyMuted && !alreadyBanned) {
      await upsertSanction(env, targetUid, until, risk.topReason, 'auto');
      applied = 'mute';
    }
    if (applied !== 'none') {
      await logModeration(env, { target: targetUid, action: 'auto_' + applied,
        category: risk.topReason, messageId,
        detail: risk.detail + ',minutes:' + risk.durationMinutes });
    }
  }

  const autoAction = applied !== 'none' ? applied
    : (risk.autoAction !== 'none' ? risk.autoAction : (hidden ? 'hide' : 'none'));
  for (const r of rows) {
    await env.DB.prepare(
      'UPDATE chat_reports SET risk_score = ?, priority = ?, auto_action = ?, handled_at = ? '
      + 'WHERE id = ?')
      .bind(risk.score, risk.priority, autoAction, now(), r.id).run();
  }
  return { risk, hidden, autoAction };
}

async function blockRelation(env, a, b) {
  const row = await env.DB.prepare(
    'SELECT blocker_uid FROM user_blocks WHERE (blocker_uid = ? AND blocked_uid = ?) '
    + 'OR (blocker_uid = ? AND blocked_uid = ?) LIMIT 1').bind(a, b, b, a).first();
  return !!row;
}

function mergeCategories(a, b) {
  const out = { ...(a || {}) };
  for (const [k, v] of Object.entries(b || {})) out[k] = (out[k] || 0) + v;
  return out;
}

// Kirim chat global/DM dengan moderasi + anti-spam. Sensor persis "***".
async function handleChatPost(env, uid, kind, body) {
  if (!(await rateLimit(env, 'chat-burst:' + uid, 8, 10000))) return err(429, 'rate_limited');
  if (!(await rateLimit(env, 'chat:' + kind + ':' + uid, kind === 'global' ? 20 : 30))) {
    return err(429, 'rate_limited');
  }
  const content = cleanText(body && body.content, 240);
  if (!content) return err(400, 'invalid');
  let toUid = null;
  if (kind === 'dm') {
    if (!validUid(body.to_uid) || body.to_uid === uid) return err(400, 'invalid');
    toUid = body.to_uid;
  }
  const sanction = await activeSanction(env, uid);
  if (sanction && Number(sanction.banned_until || 0) > now()) {
    return json({ ok: false, error: 'banned',
      banned_until: Number(sanction.banned_until) }, 403);
  }
  if (sanction) {
    return json({ ok: false, error: 'muted', muted_until: Number(sanction.muted_until) }, 403);
  }
  if (kind === 'dm' && await blockRelation(env, uid, toUid)) {
    return err(403, 'dm_unavailable'); // tidak membocorkan siapa memblokir siapa
  }
  const mod = moderateText(content);
  if (mod.blocked) { // porn/ancaman/flood: ditolak, isi tidak disimpan/dilog
    await logModeration(env, { actor: uid, target: toUid,
      action: mod.blockCategory === 'spam' ? 'spam_blocked' : 'content_blocked',
      category: mod.blockCategory, kind, detail: categorySummary(mod.categories) });
    const mutedUntil = await escalateViolations(env, uid, mod.blockCategory);
    return json({ ok: false, error: 'content_blocked', category: mod.blockCategory,
      ...(mutedUntil ? { muted_until: mutedUntil } : {}) }, 422);
  }
  // Spam duplikat: teks sama (sesudah sensor) 3x dalam 60 detik ditolak.
  // Pesan yang isinya tinggal "***" dikecualikan (kata aslinya bisa beda).
  const meaningful = mod.text.replace(/\*\*\*/g, '').replace(/[\s\p{P}]/gu, '');
  if (meaningful.length >= 3) {
    const dup = await env.DB.prepare(
      'SELECT COUNT(*) AS c FROM chat_messages WHERE from_uid = ? AND content = ? AND created_at > ?')
      .bind(uid, mod.text, now() - 60000).first();
    if (Number(dup && dup.c || 0) >= 2) {
      await logModeration(env, { actor: uid, target: toUid, action: 'spam_blocked',
        category: 'spam', kind, detail: 'duplicate' });
      const mutedUntil = await escalateViolations(env, uid, 'spam');
      return json({ ok: false, error: 'spam_duplicate',
        ...(mutedUntil ? { muted_until: mutedUntil } : {}) }, 429);
    }
  }
  const summary = categorySummary(mod.categories);
  const res = await env.DB.prepare(
    'INSERT INTO chat_messages(kind, from_uid, to_uid, content, created_at, moderation_categories) '
    + 'VALUES(?,?,?,?,?,?)')
    .bind(kind, uid, toUid, mod.text, now(), summary).run();
  const id = res.meta && res.meta.last_row_id;
  if (mod.censored) {
    await logModeration(env, { actor: uid, target: toUid, action: 'censored',
      category: Object.keys(mod.categories).sort().join('+'), kind,
      messageId: id, detail: summary });
  }
  return json({ ok: true, id, content: mod.text, moderated: mod.censored,
    categories: Object.keys(mod.categories).sort() });
}

// --- Lobby jarak jauh + presence (v2.48) ---
const PRESENCE_ONLINE_MS = 60 * 1000;      // online bila heartbeat < 60 detik
const LOBBY_INVITE_TTL_MS = 120 * 1000;    // invite kedaluwarsa 120 detik
const LOBBY_STALE_MS = 30 * 60 * 1000;     // lobby open diam >30 menit = closed
const GROUP_CAPACITY = { solo: 1, duo: 2, trio: 3, quad: 4, penta: 5,
  hexa: 6, octa: 8, dozen: 12 };

// Log ringkas lobby: hanya aksi + uid, tanpa isi/identitas lain.
function logLobby(action, uid) {
  console.log(JSON.stringify({ event: 'lobby', action, uid }));
}

// Mode diterima sebagai angka enum maupun nama pendek; disimpan TEXT,
// dikembalikan dengan tipe aslinya (angka tetap angka).
function validMode(v) {
  return (Number.isSafeInteger(v) && v >= 0 && v <= 999999)
    || (typeof v === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(v));
}
function modeOut(v) {
  const s = String(v == null ? '0' : v);
  return /^-?\d+$/.test(s) ? Number(s) : s;
}
// Angka = enum tcp.GroupMode klien 1.70 (SOLO0 DUAL1 TRIPLE2 QUAD3
// PENTA4 HEXA5 OCTA7 DOZEN11), BUKAN jumlah anggota.
const GROUP_MODE_ENUM_CAPACITY = { 0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 7: 8, 11: 12 };
function lobbyCapacity(groupMode) {
  const s = String(groupMode == null ? '' : groupMode).toLowerCase();
  if (GROUP_CAPACITY[s]) return GROUP_CAPACITY[s];
  const n = Number(s);
  return GROUP_MODE_ENUM_CAPACITY[n] || 4; // default quad
}
function parseMapIds(text) {
  try {
    const v = JSON.parse(text || '[]');
    return Array.isArray(v) ? v.filter((x) => Number.isSafeInteger(x)) : [];
  } catch (_) { return []; }
}
function validLobbyId(v) {
  return typeof v === 'string' && v.length >= 1 && v.length <= 64
    && /^[A-Za-z0-9-]+$/.test(v);
}

async function setPresence(env, uid, state, lobbyId) {
  await env.DB.prepare(
    'INSERT INTO presence(uid, state, lobby_id, updated_at) VALUES(?,?,?,?) '
    + 'ON CONFLICT(uid) DO UPDATE SET state = excluded.state, '
    + 'lobby_id = excluded.lobby_id, updated_at = excluded.updated_at')
    .bind(uid, state, lobbyId || null, now()).run();
}

// Presence menunjuk lobby ini dibersihkan (leave/close); state lobby
// kembali idle, state match dibiarkan (match mungkin masih jalan).
async function clearPresenceLobby(env, lobbyId, uid = null) {
  const sql = "UPDATE presence SET lobby_id = NULL, "
    + "state = CASE WHEN state = 'lobby' THEN 'idle' ELSE state END "
    + 'WHERE lobby_id = ?' + (uid == null ? '' : ' AND uid = ?');
  const stmt = env.DB.prepare(sql);
  await (uid == null ? stmt.bind(lobbyId) : stmt.bind(lobbyId, uid)).run();
}

async function closeLobby(env, lobbyId) {
  await env.DB.batch([
    env.DB.prepare("UPDATE lobbies SET state = 'closed', updated_at = ? "
      + "WHERE id = ? AND state = 'open'").bind(now(), lobbyId),
    env.DB.prepare("UPDATE lobby_invites SET status = 'cancelled' "
      + "WHERE lobby_id = ? AND status = 'pending'").bind(lobbyId)
  ]);
  await clearPresenceLobby(env, lobbyId);
}

// Ambil lobby + kedaluwarsa malas: open yang updated_at-nya >30 menit
// lalu dianggap (dan ditandai) closed saat dibaca/dipakai.
async function getLobby(env, lobbyId) {
  if (!validLobbyId(lobbyId)) return null;
  const row = await env.DB.prepare('SELECT * FROM lobbies WHERE id = ?')
    .bind(lobbyId).first();
  if (!row) return null;
  if (row.state === 'open' && Number(row.updated_at) < now() - LOBBY_STALE_MS) {
    await closeLobby(env, row.id);
    return { ...row, state: 'closed' };
  }
  return row;
}

async function lobbyMember(env, lobbyId, uid) {
  return env.DB.prepare(
    'SELECT uid, ready, joined_at, last_seen_at FROM lobby_members '
    + 'WHERE lobby_id = ? AND uid = ?').bind(lobbyId, uid).first();
}

async function pendingInvite(env, lobbyId, toUid) {
  return env.DB.prepare(
    "SELECT * FROM lobby_invites WHERE lobby_id = ? AND to_uid = ? "
    + "AND status = 'pending' AND expires_at > ? ORDER BY id DESC LIMIT 1")
    .bind(lobbyId, toUid, now()).first();
}

async function touchLobby(env, lobbyId) {
  await env.DB.prepare('UPDATE lobbies SET updated_at = ? WHERE id = ?')
    .bind(now(), lobbyId).run();
}

// Gabung ke roster dengan cek kapasitas atomik (INSERT ... WHERE
// count < kapasitas). true bila sesudahnya uid benar-benar member.
async function addLobbyMember(env, lobby, uid, ready) {
  await env.DB.prepare(
    'INSERT OR IGNORE INTO lobby_members(lobby_id, uid, ready, joined_at, last_seen_at) '
    + 'SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM lobby_members WHERE lobby_id = ?) < ?')
    .bind(lobby.id, uid, ready ? 1 : 0, now(), now(), lobby.id,
      lobbyCapacity(lobby.group_mode)).run();
  return !!(await lobbyMember(env, lobby.id, uid));
}

async function lobbyObject(env, row) {
  const members = await env.DB.prepare(
    'SELECT m.uid, m.ready, m.joined_at, m.last_seen_at, p.nickname, '
    + 'p.level, p.head_pic, p.banner_id, pr.updated_at AS presence_at '
    + 'FROM lobby_members m LEFT JOIN profiles p ON p.uid = m.uid '
    + 'LEFT JOIN presence pr ON pr.uid = m.uid '
    + 'WHERE m.lobby_id = ? ORDER BY m.joined_at ASC, m.uid ASC')
    .bind(row.id).all();
  return {
    id: row.id, host_uid: Number(row.host_uid),
    game_mode: modeOut(row.game_mode), match_mode: modeOut(row.match_mode),
    group_mode: modeOut(row.group_mode), map_ids: parseMapIds(row.map_ids),
    state: row.state, created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
    started_at: row.started_at == null ? null : Number(row.started_at),
    members: (members.results || []).map((m) => ({
      uid: Number(m.uid), nickname: m.nickname || '',
      level: Number(m.level || 1), head_pic: Number(m.head_pic || 0),
      banner_id: Number(m.banner_id || 0), ready: !!Number(m.ready),
      online: Math.max(Number(m.presence_at || 0), Number(m.last_seen_at || 0))
        > now() - PRESENCE_ONLINE_MS,
      joined_at: Number(m.joined_at)
    }))
  };
}

// --- Guild (v2.49) ---
const GUILD_CAPACITY = 50;
const GUILD_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GUILD_JOIN_EXP = 10; // exp guild tiap anggota baru bergabung

function logGuild(action, uid, guildId) {
  console.log(JSON.stringify({ event: 'guild', action, uid, guild_id: guildId }));
}
function guildObject(row) {
  if (!row) return null;
  return {
    id: Number(row.id), name: row.name || '', tag: row.tag || '',
    description: row.description || '',
    leader_uid: Number(row.leader_uid),
    leader_nickname: row.leader_nickname || '',
    level: Number(row.level || 1), exp: Number(row.exp || 0),
    member_count: Number(row.member_count || 0),
    capacity: GUILD_CAPACITY,
    created_at: Number(row.created_at || 0),
    updated_at: Number(row.updated_at || 0)
  };
}
const GUILD_SELECT = 'SELECT g.*, lp.nickname AS leader_nickname, '
  + '(SELECT COUNT(*) FROM guild_members m WHERE m.guild_id = g.id) '
  + 'AS member_count FROM guilds g '
  + 'LEFT JOIN profiles lp ON lp.uid = g.leader_uid ';
async function guildById(env, guildId) {
  if (!Number.isSafeInteger(guildId) || guildId <= 0) return null;
  return env.DB.prepare(GUILD_SELECT + 'WHERE g.id = ?').bind(guildId).first();
}
// Keanggotaan saya (satu akun satu guild: uid unik di guild_members).
async function myGuild(env, uid) {
  const row = await env.DB.prepare(
    'SELECT gm.guild_id, gm.role, gm.joined_at, gm.contribution '
    + 'FROM guild_members gm WHERE gm.uid = ?').bind(uid).first();
  if (!row) return null;
  const guild = await guildById(env, Number(row.guild_id));
  if (!guild) return null; // baris yatim: anggap tidak punya guild
  return { guild, role: row.role, joined_at: Number(row.joined_at),
    contribution: Number(row.contribution || 0) };
}
async function guildMemberRow(env, guildId, uid) {
  return env.DB.prepare(
    'SELECT guild_id, uid, role, joined_at, contribution FROM guild_members '
    + 'WHERE guild_id = ? AND uid = ?').bind(guildId, uid).first();
}
async function guildMembersList(env, guildId) {
  const rows = await env.DB.prepare(
    'SELECT m.uid, m.role, m.joined_at, m.contribution, p.nickname, '
    + 'p.level, p.head_pic, p.banner_id, pr.updated_at AS presence_at, '
    + '(SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.uid = m.uid '
    + 'AND s.expires_at > ?) AS session_at '
    + 'FROM guild_members m LEFT JOIN profiles p ON p.uid = m.uid '
    + 'LEFT JOIN presence pr ON pr.uid = m.uid WHERE m.guild_id = ? '
    + "ORDER BY CASE m.role WHEN 'leader' THEN 0 WHEN 'officer' THEN 1 "
    + 'ELSE 2 END, m.joined_at ASC, m.uid ASC LIMIT ?')
    .bind(now(), guildId, GUILD_CAPACITY).all();
  return (rows.results || []).map((m) => ({
    uid: Number(m.uid), nickname: m.nickname || '',
    level: Number(m.level || 1), head_pic: Number(m.head_pic || 0),
    banner_id: Number(m.banner_id || 0), role: m.role,
    contribution: Number(m.contribution || 0),
    online: Math.max(Number(m.presence_at || 0), Number(m.session_at || 0))
      > now() - PRESENCE_ONLINE_MS,
    joined_at: Number(m.joined_at)
  }));
}
async function guildApplicationsList(env, guildId) {
  const rows = await env.DB.prepare(
    'SELECT a.id, a.uid, a.message, a.created_at, p.nickname, p.level '
    + 'FROM guild_applications a LEFT JOIN profiles p ON p.uid = a.uid '
    + "WHERE a.guild_id = ? AND a.status = 'pending' "
    + 'ORDER BY a.created_at ASC, a.id ASC LIMIT 100').bind(guildId).all();
  return (rows.results || []).map((a) => ({
    id: Number(a.id), uid: Number(a.uid), nickname: a.nickname || '',
    level: Number(a.level || 1), message: a.message || '',
    created_at: Number(a.created_at)
  }));
}
async function nicknameOf(env, uid) {
  const row = await env.DB.prepare(
    'SELECT nickname FROM profiles WHERE uid = ?').bind(uid).first();
  return (row && row.nickname) || ('UID ' + uid);
}
async function guildNewsInsert(env, guildId, authorUid, kind, content) {
  await env.DB.prepare(
    'INSERT INTO guild_announcements(guild_id, author_uid, kind, content, created_at) '
    + 'VALUES(?,?,?,?,?)').bind(guildId, authorUid, kind, content, now()).run();
}
// Gabung atomik: hanya bila belum anggota guild mana pun dan belum penuh.
async function addGuildMember(env, guildId, uid, role = 'member') {
  await env.DB.prepare(
    'INSERT OR IGNORE INTO guild_members(guild_id, uid, role, joined_at, contribution) '
    + 'SELECT ?,?,?,?,0 WHERE NOT EXISTS '
    + '(SELECT 1 FROM guild_members WHERE uid = ?) '
    + 'AND (SELECT COUNT(*) FROM guild_members WHERE guild_id = ?) < ?')
    .bind(guildId, uid, role, now(), uid, guildId, GUILD_CAPACITY).run();
  const row = await guildMemberRow(env, guildId, uid);
  return !!row;
}
// Sesudah bergabung: aplikasi/invite pending lain batal, exp naik,
// berita sistem masuk umpan news guild.
async function afterGuildJoin(env, guildId, uid) {
  await env.DB.batch([
    env.DB.prepare("UPDATE guild_applications SET status = 'cancelled', "
      + "decided_at = ? WHERE uid = ? AND status = 'pending'")
      .bind(now(), uid),
    env.DB.prepare("UPDATE guild_invites SET status = 'cancelled', "
      + "decided_at = ? WHERE to_uid = ? AND status = 'pending'")
      .bind(now(), uid),
    env.DB.prepare('UPDATE guilds SET exp = exp + ?, '
      + 'level = 1 + ((exp + ?) / 100), updated_at = ? WHERE id = ?')
      .bind(GUILD_JOIN_EXP, GUILD_JOIN_EXP, now(), guildId)
  ]);
  await guildNewsInsert(env, guildId, uid, 'system',
    (await nicknameOf(env, uid)) + ' bergabung ke guild.');
}
async function disbandGuild(env, guildId) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM guild_announcements WHERE guild_id = ?')
      .bind(guildId),
    env.DB.prepare('DELETE FROM guild_applications WHERE guild_id = ?')
      .bind(guildId),
    env.DB.prepare('DELETE FROM guild_invites WHERE guild_id = ?')
      .bind(guildId),
    env.DB.prepare('DELETE FROM guild_members WHERE guild_id = ?')
      .bind(guildId),
    env.DB.prepare('DELETE FROM guilds WHERE id = ?').bind(guildId)
  ]);
}
// Moderasi teks guild: porn/ancaman/flood ditolak 422 (tidak disimpan),
// sisanya disensor "***" persis pola profil/chat.
async function moderateGuildText(env, uid, text, kind) {
  const mod = moderateText(text);
  if (!mod.blocked) return { text: mod.text };
  await logModeration(env, { actor: uid, action: 'content_blocked',
    category: mod.blockCategory, kind,
    detail: categorySummary(mod.categories) });
  const mutedUntil = await escalateViolations(env, uid, mod.blockCategory);
  return { response: json({ ok: false, error: 'content_blocked',
    category: mod.blockCategory,
    ...(mutedUntil ? { muted_until: mutedUntil } : {}) }, 422) };
}
function validGuildName(v) {
  // Bintang diizinkan supaya nama hasil sensor "***" tetap bisa disimpan.
  return typeof v === 'string' && v.length >= 3 && v.length <= 24
    && /^[\p{L}\p{N}*][\p{L}\p{N} _.\-*]*$/u.test(v);
}
function validGuildTag(v) {
  return v === '' || (typeof v === 'string' && v.length >= 2
    && v.length <= 6 && /^[A-Za-z0-9]+$/.test(v));
}
const isGuildStaff = (role) => role === 'leader' || role === 'officer';


// --- Settings sync (v2.49.1): upload/download pengaturan akun ---
// uid SELALU dari sesi; uid di body diabaikan (anti-spoof). Settings
// disimpan utuh sebagai JSON di account_settings, satu baris/akun.
const SETTINGS_MAX_BYTES = 64 * 1024;         // settings_json maks 64KB
const SETTINGS_MAX_BODY = SETTINGS_MAX_BYTES + 4096; // + bungkus body/label
const SETTINGS_MAX_DEPTH = 32;
const SETTINGS_DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}
// Rekursif: kunci berbahaya di kedalaman mana pun ditolak, angka
// wajib finite (1e999 -> Infinity dari JSON.parse), kedalaman wajar.
function validSettingsValue(v, depth) {
  if (depth > SETTINGS_MAX_DEPTH) return false;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every((x) => validSettingsValue(x, depth + 1));
  if (isPlainObject(v)) {
    return Object.entries(v).every(([k, x]) =>
      !SETTINGS_DANGEROUS_KEYS.has(k) && validSettingsValue(x, depth + 1));
  }
  return false;
}

// --- Cloud sync (v2.49.2): replay metadata, map, backsound ---
// uid SELALU dari sesi; uid di body diabaikan (anti-spoof), pola
// sama dengan settings sync. Sync map/backsound = upsert per id
// (bukan ganti-total): baris yang tidak disebut tidak berubah,
// jadi perangkat lama tidak menghapus status perangkat baru.
const REPLAY_MAX_BYTES = 64 * 1024;           // metadata_json maks 64KB
const REPLAY_MAX_BODY = REPLAY_MAX_BYTES + 4096;
const REPLAY_MAX_PER_ACCOUNT = 200;           // lebih: terlama dibuang
const SYNC_MAX_ITEMS = 200;                   // entri per permintaan sync
const SYNC_MAX_ROWS_PER_ACCOUNT = 1000;       // baris map/backsound/akun

// ID match/map/item: integer >= 0 atau string aman 1-128 char,
// dinormalisasi ke teks supaya 42 dan "42" baris yang sama.
function validSyncId(v) {
  if (Number.isSafeInteger(v) && v >= 0) return String(v);
  if (typeof v === 'string'
      && /^[A-Za-z0-9][A-Za-z0-9._:\-]{0,127}$/.test(v)) return v;
  return null;
}
// Flag downloaded/owned: boolean atau 0/1 saja, selain itu -1.
function validFlag(v) {
  if (v === true || v === 1) return 1;
  if (v === false || v === 0) return 0;
  return -1;
}
// Baca body JSON dengan batas byte eksplisit (di atas MAX_BODY
// umum untuk replay/settings). Balik {ok, body} atau
// {ok:false, status, code}; body boleh null/skalar JSON sah,
// validasi bentuk urusan pemanggil.
async function readJsonCapped(req, maxBytes) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > maxBytes) return { ok: false, status: 413, code: 'payload_too_large' };
  const raw = await req.text();
  if (new TextEncoder().encode(raw).length > maxBytes) {
    return { ok: false, status: 413, code: 'payload_too_large' };
  }
  try { return { ok: true, body: JSON.parse(raw || '{}') }; } catch (_) {
    return { ok: false, status: 400, code: 'invalid' };
  }
}

const DASHBOARD_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; "
    + "img-src 'self' data:; connect-src 'self'; base-uri 'none'; "
    + "form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'public, max-age=300'
};

function dashboardAsset(req, body, contentType) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: { ...DASHBOARD_HEADERS, 'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store', allow: 'GET, HEAD' }
    });
  }
  return new Response(req.method === 'HEAD' ? null : body, {
    status: 200,
    headers: { ...DASHBOARD_HEADERS, 'content-type': contentType }
  });
}

// Migrasi UID aman: HANYA dipanggil dari /v1/auth/verify sesudah
// tanda tangan Ed25519 profil lama (profile_id + public_key sama)
// terbukti untuk uid baru yang belum dipakai profil lain. Semua
// referensi uid lama pindah dalam satu batch D1 (atomik: gagal di
// tengah = tidak ada yang berpindah). profiles paling dulu supaya
// balapan pendaftaran uid baru menggagalkan seluruh batch sebelum
// baris apa pun tersentuh.
async function migrateUid(env, profileId, oldUid, newUid) {
  const p = (sql, ...binds) => env.DB.prepare(sql).bind(...binds);
  const move = (table, col) => p(
    `UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`, newUid, oldUid);
  const dropOrphan = (table, cols) => p(
    `DELETE FROM ${table} WHERE ${cols.map((c) => c + ' = ?').join(' OR ')}`,
    ...cols.map(() => newUid));
  await env.DB.batch([
    p('UPDATE profiles SET uid = ?, updated_at = ? '
      + 'WHERE profile_id = ? AND uid = ?', newUid, now(), profileId, oldUid),
    // Baris yatim yang menunjuk uid baru padahal profilnya belum ada
    // (sanksi titipan moderator, presence, relasi, sesi/challenge
    // profil lain, pesan mengaku dari uid itu) bukan milik pemilik
    // baru: dibuang supaya tidak diwarisi dan tidak konflik PK.
    // Pengecualian: DM ke uid baru dipertahankan, memang ditujukan
    // ke ID itu; lobby yatim ber-host uid baru cukup ditutup.
    p('DELETE FROM sessions WHERE uid = ? AND profile_id != ?',
      newUid, profileId),
    p('DELETE FROM auth_challenges WHERE uid = ? AND profile_id != ?',
      newUid, profileId),
    dropOrphan('friend_requests', ['from_uid', 'to_uid']),
    dropOrphan('friendships', ['uid', 'friend_uid']),
    dropOrphan('user_blocks', ['blocker_uid', 'blocked_uid']),
    dropOrphan('personal_mutes', ['muter_uid', 'muted_uid']),
    dropOrphan('lobby_invites', ['from_uid', 'to_uid']),
    dropOrphan('chat_reports', ['reporter_uid', 'target_uid']),
    dropOrphan('moderation_log', ['actor_uid', 'target_uid']),
    p('DELETE FROM user_sanctions WHERE uid = ?', newUid),
    p('DELETE FROM presence WHERE uid = ?', newUid),
    p('DELETE FROM account_settings WHERE uid = ?', newUid),
    p('DELETE FROM account_replays WHERE uid = ?', newUid),
    p('DELETE FROM account_maps WHERE uid = ?', newUid),
    p('DELETE FROM account_backsound WHERE uid = ?', newUid),
    p('DELETE FROM lobby_members WHERE uid = ?', newUid),
    // Guild yatim ber-leader uid baru (profilnya belum ada) dibubarkan
    // beserta isinya; keanggotaan/aplikasi/invite/pengumuman yatim
    // atas nama uid baru dibuang supaya tidak diwarisi pemilik baru.
    p('DELETE FROM guild_announcements WHERE guild_id IN '
      + '(SELECT id FROM guilds WHERE leader_uid = ?)', newUid),
    p('DELETE FROM guild_applications WHERE guild_id IN '
      + '(SELECT id FROM guilds WHERE leader_uid = ?)', newUid),
    p('DELETE FROM guild_invites WHERE guild_id IN '
      + '(SELECT id FROM guilds WHERE leader_uid = ?)', newUid),
    p('DELETE FROM guild_members WHERE guild_id IN '
      + '(SELECT id FROM guilds WHERE leader_uid = ?)', newUid),
    p('DELETE FROM guilds WHERE leader_uid = ?', newUid),
    p('DELETE FROM guild_members WHERE uid = ?', newUid),
    dropOrphan('guild_applications', ['uid']),
    dropOrphan('guild_invites', ['from_uid', 'to_uid']),
    p('DELETE FROM guild_announcements WHERE author_uid = ?', newUid),
    p('DELETE FROM chat_messages WHERE from_uid = ?', newUid),
    p("UPDATE lobbies SET state = 'closed', updated_at = ? "
      + "WHERE host_uid = ? AND state != 'closed'", now(), newUid),
    // Pindahkan semua referensi uid lama ke uid baru.
    p('UPDATE sessions SET uid = ? WHERE uid = ? AND profile_id = ?',
      newUid, oldUid, profileId),
    move('friend_requests', 'from_uid'),
    move('friend_requests', 'to_uid'),
    move('friendships', 'uid'),
    move('friendships', 'friend_uid'),
    move('chat_messages', 'from_uid'),
    move('chat_messages', 'to_uid'),
    move('chat_reports', 'reporter_uid'),
    move('chat_reports', 'target_uid'),
    move('user_blocks', 'blocker_uid'),
    move('user_blocks', 'blocked_uid'),
    move('personal_mutes', 'muter_uid'),
    move('personal_mutes', 'muted_uid'),
    move('user_sanctions', 'uid'),
    move('moderation_log', 'actor_uid'),
    move('moderation_log', 'target_uid'),
    move('presence', 'uid'),
    move('account_settings', 'uid'),
    move('account_replays', 'uid'),
    move('account_maps', 'uid'),
    move('account_backsound', 'uid'),
    move('lobbies', 'host_uid'),
    move('lobby_members', 'uid'),
    move('lobby_invites', 'from_uid'),
    move('lobby_invites', 'to_uid'),
    move('guilds', 'leader_uid'),
    move('guild_members', 'uid'),
    move('guild_applications', 'uid'),
    move('guild_applications', 'decided_by'),
    move('guild_invites', 'from_uid'),
    move('guild_invites', 'to_uid'),
    move('guild_announcements', 'author_uid'),
    p('UPDATE auth_challenges SET uid = ? WHERE uid = ? AND profile_id = ?',
      newUid, oldUid, profileId),
    // Relasi ke diri sendiri yang mungkin terbentuk (mis. dulu
    // memblokir uid barunya sendiri) tidak ada gunanya.
    p('DELETE FROM friend_requests WHERE from_uid = ? AND to_uid = ?',
      newUid, newUid),
    p('DELETE FROM friendships WHERE uid = ? AND friend_uid = ?',
      newUid, newUid),
    p('DELETE FROM user_blocks WHERE blocker_uid = ? AND blocked_uid = ?',
      newUid, newUid),
    p('DELETE FROM personal_mutes WHERE muter_uid = ? AND muted_uid = ?',
      newUid, newUid)
  ]);
}

async function handleRequest(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;
    const ip = req.headers.get('cf-connecting-ip') || 'local';
    try {
      // Dashboard real-time agregat: root / dan /status (kontrak dashboard-draft/CONTRACT.md):
      // tanpa auth, tanpa membaca sesi/cookie, tanpa rate-limit IP di D1.
      if (path === '/' || path === '/status' || path === '/status/') {
        return dashboardAsset(req, DASHBOARD_HTML, 'text/html; charset=utf-8');
      }
      if (path === '/dashboard.css' || path === '/status/dashboard.css') {
        return dashboardAsset(req, DASHBOARD_CSS, 'text/css; charset=utf-8');
      }
      if (path === '/dashboard.js' || path === '/status/dashboard.js') {
        return dashboardAsset(req, DASHBOARD_JS, 'text/javascript; charset=utf-8');
      }
      if (path === '/v1/public/stats') {
        return handlePublicStats(req, env);
      }

      if (!(await rateLimit(env, 'ip:' + ip, 240))) return err(429, 'rate_limited');

      if (path === '/v1/health' && req.method === 'GET') {
        return json({ ok: true, service: 'ff22-social', version: '2.49.2' });
      }

      // --- Auth tanda tangan profil ---
      if (path === '/v1/auth/challenge' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !UUID.test(body.profile_id || '') || !validUid(body.uid)
            || typeof body.public_key !== 'string' || body.public_key.length > 256) {
          return err(400, 'invalid');
        }
        try { // Ed25519 SPKI = 44 byte
          if (b64ToBytes(body.public_key).length !== 44) return err(400, 'invalid');
        } catch (_) { return err(400, 'invalid'); }
        if (!(await rateLimit(env, 'challenge:' + body.profile_id, 10))) {
          return err(429, 'rate_limited');
        }
        const existing = await env.DB.prepare(
          'SELECT uid, public_key FROM profiles WHERE profile_id = ?')
          .bind(body.profile_id).first();
        if (existing && existing.public_key !== body.public_key) {
          return err(403, 'profile_key_mismatch');
        }
        if (!existing || Number(existing.uid) !== body.uid) {
          // Pendaftaran baru, atau profil lama yang mau migrasi ke uid
          // baru: uid tujuan wajib belum dipakai profil lain. Migrasi
          // sendiri baru terjadi di /verify sesudah tanda tangan
          // terbukti; challenge ini hanya mengizinkan kasusnya.
          const uidTaken = await env.DB.prepare(
            'SELECT profile_id FROM profiles WHERE uid = ?').bind(body.uid).first();
          if (uidTaken) return err(403, 'uid_taken');
          // Profil TIDAK dibuat/diubah di sini: pengikatan uid<->public
          // key dan migrasi uid hanya sesudah tanda tangan terbukti di
          // /verify (anti squat/migrasi tanpa key).
        }
        const nonce = randomToken();
        await env.DB.prepare(
          'INSERT INTO auth_challenges(nonce, profile_id, uid, public_key, expires_at) VALUES(?,?,?,?,?)')
          .bind(nonce, body.profile_id, body.uid, body.public_key, now() + CHALLENGE_TTL_MS).run();
        return json({ ok: true, nonce, expires_in_ms: CHALLENGE_TTL_MS,
          sign: `ff22-social-v1\n${nonce}\n${body.profile_id}\n${body.uid}` });
      }

      if (path === '/v1/auth/verify' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !UUID.test(body.profile_id || '') || !validUid(body.uid)
            || !/^[a-f0-9]{64}$/.test(body.nonce || '')
            || typeof body.signature !== 'string' || body.signature.length > 256) {
          return err(400, 'invalid');
        }
        const ch = await env.DB.prepare(
          'SELECT expires_at, used_at, public_key FROM auth_challenges WHERE nonce = ? AND profile_id = ? AND uid = ?')
          .bind(body.nonce, body.profile_id, body.uid).first();
        if (!ch || ch.used_at || Number(ch.expires_at) < now()) return err(403, 'challenge_invalid');
        // Profil dicari dari profile_id saja: uid boleh beda dari uid
        // tersimpan (kasus migrasi), asal public key-nya sama dan
        // tanda tangan untuk uid baru terbukti di bawah.
        const profile = await env.DB.prepare(
          'SELECT uid, public_key FROM profiles WHERE profile_id = ?')
          .bind(body.profile_id).first();
        if (profile && profile.public_key !== ch.public_key) {
          return err(403, 'profile_key_mismatch');
        }
        const boundKey = profile ? profile.public_key : ch.public_key;
        let verified = false;
        try {
          const key = await crypto.subtle.importKey('spki',
            b64ToBytes(boundKey), { name: 'Ed25519' }, false, ['verify']);
          verified = await crypto.subtle.verify('Ed25519', key,
            b64ToBytes(body.signature),
            new TextEncoder().encode(
              `ff22-social-v1\n${body.nonce}\n${body.profile_id}\n${body.uid}`));
        } catch (_) { verified = false; }
        if (!verified) return err(403, 'signature_invalid');
        // Tanda tangan terbukti. Migrasi uid hanya bila uid tujuan
        // masih bebas; dicek ulang di sini karena bisa saja diambil
        // profil lain sesudah challenge diterbitkan.
        const oldUid = profile ? Number(profile.uid) : null;
        if (oldUid !== null && oldUid !== body.uid) {
          const uidTaken = await env.DB.prepare(
            'SELECT profile_id FROM profiles WHERE uid = ?').bind(body.uid).first();
          if (uidTaken) return err(403, 'uid_taken');
        }
        await env.DB.prepare(
          'UPDATE auth_challenges SET used_at = ? WHERE nonce = ?')
          .bind(now(), body.nonce).run();
        if (!profile) { // ikat profil baru hanya sesudah bukti tanda tangan
          try {
            await env.DB.prepare(
              'INSERT INTO profiles(uid, profile_id, public_key, updated_at, created_at) VALUES(?,?,?,?,?)')
              .bind(body.uid, body.profile_id, boundKey, now(), now()).run();
          } catch (_) { return err(403, 'uid_taken'); }
        } else if (oldUid !== body.uid) {
          try {
            await migrateUid(env, body.profile_id, oldUid, body.uid);
          } catch (e) {
            // Balapan: uid tujuan diambil profil lain di tengah jalan
            // (batch atomik, tidak ada referensi yang berpindah).
            const uidTaken = await env.DB.prepare(
              'SELECT profile_id FROM profiles WHERE uid = ?')
              .bind(body.uid).first();
            if (uidTaken && uidTaken.profile_id !== body.profile_id) {
              return err(403, 'uid_taken');
            }
            throw e;
          }
        }
        const token = randomToken();
        await env.DB.prepare(
          'INSERT INTO sessions(token_hash, uid, profile_id, expires_at, created_at, last_seen_at) VALUES(?,?,?,?,?,?)')
          .bind(await sha256Hex(token), body.uid, body.profile_id,
            now() + SESSION_TTL_MS, now(), now()).run();
        return json({ ok: true, token, expires_in_ms: SESSION_TTL_MS });
      }

      // --- Event download-cache: publik baca, admin tulis ---
      if (path === '/v1/events' && req.method === 'GET') {
        const row = await env.DB.prepare(
          'SELECT version, payload, updated_at FROM events ORDER BY version DESC LIMIT 1')
          .first();
        if (!row) return json({ ok: true, version: 0, payload: null });
        const etag = `"ev-${row.version}"`;
        if (req.headers.get('if-none-match') === etag) {
          return new Response(null, { status: 304, headers: { etag } });
        }
        let payload = null;
        try { payload = JSON.parse(row.payload); } catch (_) { payload = null; }
        return json({ ok: true, version: Number(row.version), payload,
          updated_at: Number(row.updated_at) }, 200,
          { etag, 'cache-control': 'public, max-age=60, stale-while-revalidate=300' });
      }
      if (path === '/v1/events' && req.method === 'POST') {
        const raw = await req.text();
        if (raw.length > MAX_BODY || !(await syncAuth(req, env, raw))) {
          return err(403, 'sync_auth_required');
        }
        let body; try { body = JSON.parse(raw); } catch (_) { return err(400, 'invalid'); }
        if (!Number.isSafeInteger(body.version) || body.version <= 0
            || body.payload == null || typeof body.payload !== 'object'
            || Array.isArray(body.payload)) return err(400, 'invalid');
        if (!validEventPayload(body.payload)) return err(400, 'invalid');
        const cur = await env.DB.prepare(
          'SELECT MAX(version) AS v FROM events').first();
        if (body.version <= Number(cur && cur.v || 0)) return err(409, 'version_not_newer');
        await env.DB.prepare(
          'INSERT INTO events(version, payload, updated_at) VALUES(?,?,?) '
          + 'ON CONFLICT(version) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at')
          .bind(body.version, JSON.stringify(body.payload).slice(0, MAX_BODY), now()).run();
        return json({ ok: true, version: body.version });
      }

      // Sync poin otoritatif dari game host (HMAC): monoton naik saja.
      if (path === '/v1/sync/points' && req.method === 'POST') {
        const raw = await req.text();
        if (raw.length > MAX_BODY || !(await syncAuth(req, env, raw))) {
          return err(403, 'sync_auth_required');
        }
        let body; try { body = JSON.parse(raw); } catch (_) { return err(400, 'invalid'); }
        if (!validUid(body.uid)
            || !Number.isSafeInteger(body.ranking_points)
            || body.ranking_points < 0 || body.ranking_points > 999999999) {
          return err(400, 'invalid');
        }
        await env.DB.prepare(
          'UPDATE profiles SET ranking_points = MAX(ranking_points, ?), updated_at = ? WHERE uid = ?')
          .bind(body.ranking_points, now(), body.uid).run();
        return json({ ok: true });
      }

      // --- Moderator (HMAC sync yang sama): antrean report + aksi ---
      if (path === '/v1/moderation/reports' && req.method === 'GET') {
        if (!(await syncAuth(req, env, ''))) return err(403, 'sync_auth_required');
        const status = url.searchParams.get('status') || 'pending';
        if (!['pending', 'resolved', 'dismissed', 'all'].includes(status)) {
          return err(400, 'invalid');
        }
        // Antrean prioritas: risiko tertinggi dulu, lalu yang paling
        // lama menunggu. Isi yang tampil hanya versi tersensor "***".
        const cols = 'SELECT r.id, r.reporter_uid, r.target_uid, r.message_id, r.reason, '
          + 'r.note_censored, r.status, r.created_at, r.risk_score, r.priority, '
          + 'r.reporter_weight, r.auto_action, r.handled_at, '
          + 'm.content AS message_censored, m.moderation_categories, m.hidden_at, '
          + '(SELECT COUNT(DISTINCT r2.reporter_uid) FROM chat_reports r2 '
          + "WHERE r2.status = 'pending' AND ((r.message_id IS NOT NULL "
          + 'AND r2.message_id = r.message_id) OR (r.message_id IS NULL '
          + 'AND r2.message_id IS NULL AND r2.target_uid = r.target_uid))) '
          + 'AS unique_reporters FROM chat_reports r '
          + 'LEFT JOIN chat_messages m ON m.id = r.message_id ';
        const rows = status === 'all'
          ? await env.DB.prepare(cols
              + 'ORDER BY r.risk_score DESC, r.created_at ASC, r.id ASC LIMIT 50').all()
          : await env.DB.prepare(cols
              + 'WHERE r.status = ? ORDER BY r.risk_score DESC, r.created_at ASC, r.id ASC LIMIT 50')
              .bind(status).all();
        return json({ ok: true, reports: rows.results || [] });
      }
      if (path === '/v1/moderation/action' && req.method === 'POST') {
        const raw = await req.text();
        if (raw.length > MAX_BODY || !(await syncAuth(req, env, raw))) {
          return err(403, 'sync_auth_required');
        }
        let body; try { body = JSON.parse(raw); } catch (_) { return err(400, 'invalid'); }
        if (!['mute', 'unmute', 'ban', 'unban', 'resolve', 'dismiss', 'restore']
            .includes(body.action)) {
          return err(400, 'invalid');
        }
        let targetUid = validUid(body.target_uid) ? body.target_uid : null;
        let reportMessageId = null;
        if (body.report_id != null) {
          if (!Number.isSafeInteger(body.report_id) || body.report_id <= 0) {
            return err(400, 'invalid');
          }
          const rep = await env.DB.prepare(
            'SELECT target_uid, message_id FROM chat_reports WHERE id = ?')
            .bind(body.report_id).first();
          if (!rep) return err(404, 'not_found');
          targetUid = targetUid || Number(rep.target_uid);
          reportMessageId = rep.message_id == null ? null : Number(rep.message_id);
        }
        if (['resolve', 'dismiss', 'restore'].includes(body.action)
            && body.report_id == null) {
          return err(400, 'invalid');
        }
        if (['mute', 'unmute', 'ban', 'unban'].includes(body.action) && !targetUid) {
          return err(400, 'invalid');
        }
        const category = REPORT_REASONS.includes(body.category) ? body.category : 'other';
        let mutedUntil = null;
        let bannedUntil = null;
        if (body.action === 'mute' || body.action === 'ban') {
          const minutes = body.duration_minutes == null
            ? (body.action === 'ban' ? 1440 : 60)
            : Math.trunc(Number(body.duration_minutes));
          if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 10080) {
            return err(400, 'invalid');
          }
          const until = now() + minutes * 60000;
          const sanction = await upsertSanction(env, targetUid, until,
            category, 'moderator', body.action === 'ban' ? until : 0);
          mutedUntil = sanction.mutedUntil;
          bannedUntil = body.action === 'ban' ? sanction.bannedUntil : null;
        }
        if (body.action === 'unmute' || body.action === 'unban') {
          // unmute tidak membatalkan ban dan sebaliknya.
          await env.DB.prepare(
            'UPDATE user_sanctions SET '
            + (body.action === 'unmute' ? 'muted_until = 0' : 'banned_until = 0, muted_until = 0')
            + ' WHERE uid = ?').bind(targetUid).run();
        }
        let restored = false;
        if (body.action === 'restore') {
          // Report terbukti tidak berdasar: pulihkan pesan dan tutup
          // seluruh report pending untuk pesan itu sebagai dismissed
          // (riwayat itu menurunkan bobot pelapor palsu berikutnya).
          if (reportMessageId != null) {
            await env.DB.prepare(
              'UPDATE chat_messages SET hidden_at = NULL, hidden_reason = \'\' WHERE id = ?')
              .bind(reportMessageId).run();
            await env.DB.prepare(
              "UPDATE chat_reports SET status = 'dismissed', resolved_at = ? "
              + "WHERE message_id = ? AND status = 'pending'")
              .bind(now(), reportMessageId).run();
            restored = true;
          } else {
            await env.DB.prepare(
              "UPDATE chat_reports SET status = 'dismissed', resolved_at = ? WHERE id = ?")
              .bind(now(), body.report_id).run();
          }
        } else if (body.report_id != null
            && !['unmute', 'unban'].includes(body.action)) {
          await env.DB.prepare(
            'UPDATE chat_reports SET status = ?, resolved_at = ? WHERE id = ?')
            .bind(body.action === 'dismiss' ? 'dismissed' : 'resolved',
              now(), body.report_id).run();
          // Dismiss report terakhir yang pending memulihkan pesan;
          // resolve/mute/ban membiarkannya tetap tersembunyi.
          if (body.action === 'dismiss' && reportMessageId != null) {
            const left = await env.DB.prepare(
              "SELECT COUNT(*) AS c FROM chat_reports WHERE message_id = ? AND status = 'pending'")
              .bind(reportMessageId).first();
            if (Number(left && left.c || 0) === 0) {
              await env.DB.prepare(
                'UPDATE chat_messages SET hidden_at = NULL, hidden_reason = \'\' WHERE id = ?')
                .bind(reportMessageId).run();
              restored = true;
            }
          }
        }
        await logModeration(env, { target: targetUid,
          action: 'moderator_' + body.action, category,
          messageId: reportMessageId,
          detail: (body.report_id != null ? 'report:' + body.report_id : '')
            + (restored ? ',restored:1' : '') });
        return json({ ok: true,
          ...(mutedUntil ? { muted_until: mutedUntil } : {}),
          ...(bannedUntil ? { banned_until: bannedUntil } : {}),
          ...(restored ? { restored: true } : {}) });
      }

      // Semua rute berikut wajib sesi profil.
      const session = await sessionAuth(req, env);
      if (!session) return err(401, 'session_required');
      if (!(await rateLimit(env, 'uid:' + session.uid, 120))) return err(429, 'rate_limited');
      const uid = session.uid;

      // Ban sementara: tulis profil/teman/chat ditolak; baca, report,
      // block/mute pribadi, status moderasi, dan logout tetap boleh
      // (pengguna terbanned tetap bisa melapor dan melihat statusnya).
      if (req.method === 'POST'
          && ['/v1/profile', '/v1/friends/request', '/v1/friends/confirm',
            '/v1/lobby/create', '/v1/lobby/invite', '/v1/lobby/accept',
            '/v1/lobby/join', '/v1/lobby/ready', '/v1/lobby/start',
            '/v1/guild/create', '/v1/guild/update', '/v1/guild/apply',
            '/v1/guild/invite', '/v1/guild/invite/accept',
            '/v1/guild/application/accept', '/v1/guild/kick',
            '/v1/guild/promote', '/v1/guild/demote',
            '/v1/guild/transfer-leader', '/v1/guild/announcement',
            '/v1/guild/disband']
            .includes(path)) {
        const sanction = await activeSanction(env, uid);
        if (sanction && Number(sanction.banned_until || 0) > now()) {
          return json({ ok: false, error: 'banned',
            banned_until: Number(sanction.banned_until) }, 403);
        }
      }

      if (path === '/v1/profile' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || body.uid !== uid) return err(403, 'uid_mismatch');
        // Nickname/bio ikut moderasi: porn/ancaman ditolak, sisanya "***".
        const nickMod = moderateText(cleanText(body.nickname, 32));
        const bioMod = moderateText(cleanText(body.bio, 160));
        const blockedMod = nickMod.blocked ? nickMod : (bioMod.blocked ? bioMod : null);
        if (blockedMod) {
          await logModeration(env, { actor: uid, action: 'content_blocked',
            category: blockedMod.blockCategory, kind: 'profile',
            detail: categorySummary(mergeCategories(nickMod.categories, bioMod.categories)) });
          const mutedUntil = await escalateViolations(env, uid, blockedMod.blockCategory);
          return json({ ok: false, error: 'content_blocked',
            category: blockedMod.blockCategory,
            ...(mutedUntil ? { muted_until: mutedUntil } : {}) }, 422);
        }
        await env.DB.prepare(
          'UPDATE profiles SET nickname = ?, bio = ?, level = ?, ranking_points = ?, '
          + 'head_pic = ?, banner_id = ?, updated_at = ? WHERE uid = ?')
          .bind(nickMod.text, bioMod.text,
            Math.max(1, Math.min(999, Number(body.level) || 1)),
            Math.max(0, Math.min(999999999, Number(body.ranking_points) || 0)),
            Math.max(0, Math.min(999999999, Math.trunc(Number(body.head_pic)) || 0)),
            Math.max(0, Math.min(999999999, Math.trunc(Number(body.banner_id)) || 0)), now(), uid).run();
        if (nickMod.censored || bioMod.censored) {
          const cats = mergeCategories(nickMod.categories, bioMod.categories);
          await logModeration(env, { actor: uid, action: 'censored',
            category: Object.keys(cats).sort().join('+'), kind: 'profile',
            detail: categorySummary(cats) });
        }
        const row = await env.DB.prepare(
          'SELECT p.*' + PROFILE_GUILD_COLS + 'FROM profiles p'
          + PROFILE_GUILD_JOIN + 'WHERE p.uid = ?').bind(uid).first();
        return json({ ok: true, profile: publicProfile(row) });
      }


      // --- Settings sync: upload/download pengaturan akun sendiri ---
      if (path === '/v1/settings/upload' && req.method === 'POST') {
        if (!(await rateLimit(env, 'settings-upload:' + uid, 30))) {
          return err(429, 'rate_limited');
        }
        const parsed = await readJsonCapped(req, SETTINGS_MAX_BODY);
        if (!parsed.ok) return err(parsed.status, parsed.code);
        const body = parsed.body;
        // body.uid (dan field lain) diabaikan: pemilik = uid sesi.
        if (!isPlainObject(body) || !isPlainObject(body.settings)
            || !validSettingsValue(body.settings, 0)) {
          return err(400, 'invalid_settings');
        }
        if (body.device_label !== undefined
            && typeof body.device_label !== 'string') {
          return err(400, 'invalid');
        }
        const settingsJson = JSON.stringify(body.settings);
        if (new TextEncoder().encode(settingsJson).length > SETTINGS_MAX_BYTES) {
          return err(413, 'payload_too_large');
        }
        const deviceLabel = cleanText(body.device_label, 64);
        const row = await env.DB.prepare(
          'INSERT INTO account_settings(uid, settings_json, version, updated_at, device_label) '
          + 'VALUES(?,?,1,?,?) ON CONFLICT(uid) DO UPDATE SET '
          + 'settings_json = excluded.settings_json, '
          + 'version = account_settings.version + 1, '
          + 'updated_at = excluded.updated_at, '
          + 'device_label = excluded.device_label '
          + 'RETURNING version, updated_at')
          .bind(uid, settingsJson, now(), deviceLabel).first();
        return json({ ok: true, version: Number(row.version),
          updated_at: Number(row.updated_at), device_label: deviceLabel });
      }
      if (path === '/v1/settings/download' && req.method === 'GET') {
        if (!(await rateLimit(env, 'settings-download:' + uid, 60))) {
          return err(429, 'rate_limited');
        }
        const row = await env.DB.prepare(
          'SELECT settings_json, version, updated_at, device_label '
          + 'FROM account_settings WHERE uid = ?').bind(uid).first();
        if (!row) {
          return json({ ok: false, error: 'settings_not_found',
            settings: null, version: 0, updated_at: null }, 404);
        }
        let settings;
        try { settings = JSON.parse(row.settings_json); } catch (_) {
          return err(500, 'internal');
        }
        if (!isPlainObject(settings)) return err(500, 'internal');
        return json({ ok: true, settings, version: Number(row.version),
          updated_at: Number(row.updated_at),
          device_label: row.device_label || '' });
      }
      if (path === '/v1/settings/meta' && req.method === 'GET') {
        if (!(await rateLimit(env, 'settings-meta:' + uid, 60))) {
          return err(429, 'rate_limited');
        }
        const row = await env.DB.prepare(
          'SELECT version, updated_at, device_label, '
          + 'LENGTH(CAST(settings_json AS BLOB)) AS size_bytes '
          + 'FROM account_settings WHERE uid = ?').bind(uid).first();
        if (!row) {
          return json({ ok: true, exists: false, version: 0,
            updated_at: null, device_label: '', size_bytes: 0 });
        }
        return json({ ok: true, exists: true,
          version: Number(row.version),
          updated_at: Number(row.updated_at),
          device_label: row.device_label || '',
          size_bytes: Number(row.size_bytes || 0) });
      }

      // --- Cloud sync: replay metadata akun sendiri ---
      if (path === '/v1/replay/upload' && req.method === 'POST') {
        if (!(await rateLimit(env, 'replay-upload:' + uid, 30))) {
          return err(429, 'rate_limited');
        }
        const parsed = await readJsonCapped(req, REPLAY_MAX_BODY);
        if (!parsed.ok) return err(parsed.status, parsed.code);
        const body = parsed.body;
        const matchId = isPlainObject(body) ? validSyncId(body.match_id) : null;
        // 'list' tertutup rute GET /v1/replay/list: tolak supaya
        // tidak ada replay yang tidak bisa diambil per id.
        if (!matchId || matchId === 'list' || !isPlainObject(body.metadata)
            || !validSettingsValue(body.metadata, 0)) {
          return err(400, 'invalid_replay');
        }
        const metadataJson = JSON.stringify(body.metadata);
        const sizeBytes = new TextEncoder().encode(metadataJson).length;
        if (sizeBytes > REPLAY_MAX_BYTES) return err(413, 'payload_too_large');
        const ts = now();
        const row = await env.DB.prepare(
          'INSERT INTO account_replays(uid, match_id, metadata_json, '
          + 'created_at, updated_at) VALUES(?,?,?,?,?) '
          + 'ON CONFLICT(uid, match_id) DO UPDATE SET '
          + 'metadata_json = excluded.metadata_json, '
          + 'updated_at = excluded.updated_at '
          + 'RETURNING created_at, updated_at')
          .bind(uid, matchId, metadataJson, ts, ts).first();
        // Batas simpan per akun: buang yang paling lama tidak
        // diperbarui di luar REPLAY_MAX_PER_ACCOUNT terbaru.
        await env.DB.prepare(
          'DELETE FROM account_replays WHERE uid = ? AND match_id NOT IN '
          + '(SELECT match_id FROM account_replays WHERE uid = ? '
          + 'ORDER BY updated_at DESC, created_at DESC, match_id DESC LIMIT ?)')
          .bind(uid, uid, REPLAY_MAX_PER_ACCOUNT).run();
        return json({ ok: true, match_id: matchId,
          created_at: Number(row.created_at),
          updated_at: Number(row.updated_at), size_bytes: sizeBytes });
      }
      if (path === '/v1/replay/list' && req.method === 'GET') {
        if (!(await rateLimit(env, 'replay-list:' + uid, 60))) {
          return err(429, 'rate_limited');
        }
        const rawLimit = Number(url.searchParams.get('limit'));
        const limit = Number.isFinite(rawLimit) && rawLimit > 0
          ? Math.min(REPLAY_MAX_PER_ACCOUNT, Math.floor(rawLimit)) : 50;
        const withMetadata = url.searchParams.get('metadata') === '1';
        const rows = await env.DB.prepare(
          'SELECT match_id, created_at, updated_at, '
          + 'LENGTH(CAST(metadata_json AS BLOB)) AS size_bytes'
          + (withMetadata ? ', metadata_json' : '')
          + ' FROM account_replays WHERE uid = ? '
          + 'ORDER BY updated_at DESC, created_at DESC, match_id DESC LIMIT ?')
          .bind(uid, limit).all();
        const total = await env.DB.prepare(
          'SELECT COUNT(*) AS n FROM account_replays WHERE uid = ?')
          .bind(uid).first();
        return json({ ok: true, total: Number(total && total.n || 0),
          replays: (rows.results || []).map((r) => {
            const item = { match_id: r.match_id,
              created_at: Number(r.created_at),
              updated_at: Number(r.updated_at),
              size_bytes: Number(r.size_bytes || 0) };
            if (withMetadata) {
              try { item.metadata = JSON.parse(r.metadata_json); }
              catch (_) { item.metadata = null; }
            }
            return item;
          }) });
      }
      const replayMatch = path.match(/^\/v1\/replay\/([^/]+)$/);
      if (replayMatch && req.method === 'GET') {
        if (!(await rateLimit(env, 'replay-get:' + uid, 60))) {
          return err(429, 'rate_limited');
        }
        let matchId = null;
        try { matchId = validSyncId(decodeURIComponent(replayMatch[1])); }
        catch (_) { matchId = null; }
        if (!matchId) return err(400, 'invalid_replay');
        const row = await env.DB.prepare(
          'SELECT match_id, metadata_json, created_at, updated_at '
          + 'FROM account_replays WHERE uid = ? AND match_id = ?')
          .bind(uid, matchId).first();
        if (!row) return err(404, 'replay_not_found');
        let metadata;
        try { metadata = JSON.parse(row.metadata_json); } catch (_) {
          return err(500, 'internal');
        }
        if (!isPlainObject(metadata)) return err(500, 'internal');
        return json({ ok: true, match_id: row.match_id, metadata,
          created_at: Number(row.created_at),
          updated_at: Number(row.updated_at) });
      }

      // --- Cloud sync: status unduhan map akun sendiri ---
      if (path === '/v1/maps/sync' && req.method === 'POST') {
        if (!(await rateLimit(env, 'maps-sync:' + uid, 30))) {
          return err(429, 'rate_limited');
        }
        const parsed = await readJsonCapped(req, MAX_BODY);
        if (!parsed.ok) return err(parsed.status, parsed.code);
        const body = parsed.body;
        if (!isPlainObject(body) || !Array.isArray(body.maps)
            || body.maps.length > SYNC_MAX_ITEMS) {
          return err(400, 'invalid_maps');
        }
        const entries = new Map(); // dedupe: entri terakhir menang
        for (const m of body.maps) {
          const mapId = isPlainObject(m) ? validSyncId(m.map_id) : null;
          const downloaded = isPlainObject(m) ? validFlag(m.downloaded) : -1;
          if (!mapId || downloaded < 0) return err(400, 'invalid_maps');
          entries.set(mapId, downloaded);
        }
        const ts = now();
        const stmts = [...entries].map(([mapId, downloaded]) =>
          env.DB.prepare(
            'INSERT INTO account_maps(uid, map_id, downloaded, updated_at) '
            + 'VALUES(?,?,?,?) ON CONFLICT(uid, map_id) DO UPDATE SET '
            + 'downloaded = excluded.downloaded, '
            + 'updated_at = excluded.updated_at')
            .bind(uid, mapId, downloaded, ts));
        stmts.push(env.DB.prepare(
          'DELETE FROM account_maps WHERE uid = ? AND map_id NOT IN '
          + '(SELECT map_id FROM account_maps WHERE uid = ? '
          + 'ORDER BY updated_at DESC, map_id DESC LIMIT ?)')
          .bind(uid, uid, SYNC_MAX_ROWS_PER_ACCOUNT));
        await env.DB.batch(stmts);
        const counts = await env.DB.prepare(
          'SELECT COUNT(*) AS total, '
          + 'SUM(CASE WHEN downloaded = 1 THEN 1 ELSE 0 END) AS downloaded '
          + 'FROM account_maps WHERE uid = ?').bind(uid).first();
        return json({ ok: true, synced: entries.size,
          total: Number(counts && counts.total || 0),
          downloaded_count: Number(counts && counts.downloaded || 0) });
      }
      if (path === '/v1/maps' && req.method === 'GET') {
        if (!(await rateLimit(env, 'maps-get:' + uid, 60))) {
          return err(429, 'rate_limited');
        }
        const rows = await env.DB.prepare(
          'SELECT map_id, downloaded, updated_at FROM account_maps '
          + 'WHERE uid = ? ORDER BY map_id LIMIT ?')
          .bind(uid, SYNC_MAX_ROWS_PER_ACCOUNT).all();
        const maps = (rows.results || []).map((r) => ({
          map_id: r.map_id, downloaded: Number(r.downloaded) === 1,
          updated_at: Number(r.updated_at) }));
        return json({ ok: true, maps, total: maps.length,
          downloaded_count: maps.filter((m) => m.downloaded).length });
      }

      // --- Cloud sync: kepemilikan + pilihan backsound akun ---
      if (path === '/v1/backsound/sync' && req.method === 'POST') {
        if (!(await rateLimit(env, 'backsound-sync:' + uid, 30))) {
          return err(429, 'rate_limited');
        }
        const parsed = await readJsonCapped(req, MAX_BODY);
        if (!parsed.ok) return err(parsed.status, parsed.code);
        const body = parsed.body;
        if (!isPlainObject(body) || !Array.isArray(body.items)
            || body.items.length > SYNC_MAX_ITEMS) {
          return err(400, 'invalid_backsound');
        }
        const entries = new Map(); // dedupe: entri terakhir menang
        for (const it of body.items) {
          const itemId = isPlainObject(it) ? validSyncId(it.item_id) : null;
          const owned = isPlainObject(it) ? validFlag(it.owned) : -1;
          if (!itemId || owned < 0) return err(400, 'invalid_backsound');
          entries.set(itemId, owned);
        }
        // selected_id: tidak disebut = pilihan lama dipertahankan,
        // null = pilihan dikosongkan, id = item itu yang dipilih
        // (memilih berarti memiliki, walau items bilang owned 0).
        let selectedId; // undefined = tidak diubah
        if (body.selected_id !== undefined) {
          selectedId = body.selected_id === null
            ? null : validSyncId(body.selected_id);
          if (body.selected_id !== null && !selectedId) {
            return err(400, 'invalid_backsound');
          }
        }
        const ts = now();
        const stmts = [...entries].map(([itemId, owned]) =>
          env.DB.prepare(
            'INSERT INTO account_backsound(uid, item_id, owned, selected, '
            + 'updated_at) VALUES(?,?,?,0,?) '
            + 'ON CONFLICT(uid, item_id) DO UPDATE SET '
            + 'owned = excluded.owned, updated_at = excluded.updated_at')
            .bind(uid, itemId, owned, ts));
        // Item yang jadi tidak dimiliki tidak boleh tetap terpilih.
        stmts.push(env.DB.prepare(
          'UPDATE account_backsound SET selected = 0 '
          + 'WHERE uid = ? AND owned = 0 AND selected = 1').bind(uid));
        if (selectedId !== undefined) {
          stmts.push(env.DB.prepare(
            'UPDATE account_backsound SET selected = 0 '
            + 'WHERE uid = ? AND selected = 1').bind(uid));
          if (selectedId !== null) {
            stmts.push(env.DB.prepare(
              'INSERT INTO account_backsound(uid, item_id, owned, selected, '
              + 'updated_at) VALUES(?,?,1,1,?) '
              + 'ON CONFLICT(uid, item_id) DO UPDATE SET '
              + 'owned = 1, selected = 1, updated_at = excluded.updated_at')
              .bind(uid, selectedId, ts));
          }
        }
        stmts.push(env.DB.prepare(
          'DELETE FROM account_backsound WHERE uid = ? AND item_id NOT IN '
          + '(SELECT item_id FROM account_backsound WHERE uid = ? '
          + 'ORDER BY selected DESC, updated_at DESC, item_id DESC LIMIT ?)')
          .bind(uid, uid, SYNC_MAX_ROWS_PER_ACCOUNT));
        await env.DB.batch(stmts);
        const sel = await env.DB.prepare(
          'SELECT item_id FROM account_backsound '
          + 'WHERE uid = ? AND selected = 1 LIMIT 1').bind(uid).first();
        const counts = await env.DB.prepare(
          'SELECT COUNT(*) AS total, '
          + 'SUM(CASE WHEN owned = 1 THEN 1 ELSE 0 END) AS owned '
          + 'FROM account_backsound WHERE uid = ?').bind(uid).first();
        return json({ ok: true, synced: entries.size,
          selected_id: sel ? sel.item_id : null,
          total: Number(counts && counts.total || 0),
          owned_count: Number(counts && counts.owned || 0) });
      }
      if (path === '/v1/backsound' && req.method === 'GET') {
        if (!(await rateLimit(env, 'backsound-get:' + uid, 60))) {
          return err(429, 'rate_limited');
        }
        const rows = await env.DB.prepare(
          'SELECT item_id, owned, selected, updated_at '
          + 'FROM account_backsound WHERE uid = ? ORDER BY item_id LIMIT ?')
          .bind(uid, SYNC_MAX_ROWS_PER_ACCOUNT).all();
        const items = (rows.results || []).map((r) => ({
          item_id: r.item_id, owned: Number(r.owned) === 1,
          selected: Number(r.selected) === 1,
          updated_at: Number(r.updated_at) }));
        const sel = items.find((i) => i.selected);
        return json({ ok: true, items, total: items.length,
          owned_count: items.filter((i) => i.owned).length,
          selected_id: sel ? sel.item_id : null });
      }

      const profileMatch = path.match(/^\/v1\/profile\/(\d+)$/);
      if (profileMatch && req.method === 'GET') {
        const target = Number(profileMatch[1]);
        if (!validUid(target)) return err(400, 'invalid');
        const row = await env.DB.prepare(
          'SELECT p.*' + PROFILE_GUILD_COLS + 'FROM profiles p'
          + PROFILE_GUILD_JOIN + 'WHERE p.uid = ?').bind(target).first();
        if (!row) return err(404, 'not_found');
        return json({ ok: true, profile: publicProfile(row) });
      }

      if (path === '/v1/friends/request' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !validUid(body.to_uid) || body.to_uid === uid) return err(400, 'invalid');
        const target = await env.DB.prepare('SELECT uid FROM profiles WHERE uid = ?')
          .bind(body.to_uid).first();
        if (!target) return err(404, 'not_found');
        if (await blockRelation(env, uid, body.to_uid)) return err(403, 'unavailable');
        await env.DB.prepare(
          'INSERT OR IGNORE INTO friend_requests(from_uid, to_uid, created_at) VALUES(?,?,?)')
          .bind(uid, body.to_uid, now()).run();
        return json({ ok: true });
      }

      if (path === '/v1/friends/confirm' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !validUid(body.from_uid)) return err(400, 'invalid');
        const reqRow = await env.DB.prepare(
          'SELECT from_uid FROM friend_requests WHERE from_uid = ? AND to_uid = ?')
          .bind(body.from_uid, uid).first();
        if (!reqRow) return err(404, 'request_not_found');
        await env.DB.batch([
          env.DB.prepare('DELETE FROM friend_requests WHERE from_uid = ? AND to_uid = ?')
            .bind(body.from_uid, uid),
          env.DB.prepare('INSERT OR IGNORE INTO friendships(uid, friend_uid, created_at) VALUES(?,?,?)')
            .bind(uid, body.from_uid, now()),
          env.DB.prepare('INSERT OR IGNORE INTO friendships(uid, friend_uid, created_at) VALUES(?,?,?)')
            .bind(body.from_uid, uid, now())
        ]);
        return json({ ok: true });
      }

      if (path === '/v1/friends' && req.method === 'GET') {
        const rows = await env.DB.prepare(
          'SELECT p.*, pr.state AS presence_state, pr.lobby_id AS presence_lobby_id, '
          + 'pr.updated_at AS presence_at' + PROFILE_GUILD_COLS
          + 'FROM friendships f '
          + 'JOIN profiles p ON p.uid = f.friend_uid '
          + 'LEFT JOIN presence pr ON pr.uid = p.uid '
          + PROFILE_GUILD_JOIN
          + 'WHERE f.uid = ? ORDER BY p.nickname LIMIT 200').bind(uid).all();
        const reqs = await env.DB.prepare(
          'SELECT p.*' + PROFILE_GUILD_COLS
          + 'FROM friend_requests r JOIN profiles p ON p.uid = r.from_uid '
          + PROFILE_GUILD_JOIN
          + 'WHERE r.to_uid = ? ORDER BY r.created_at LIMIT 200').bind(uid).all();
        return json({ ok: true,
          friends: (rows.results || []).map((r) => ({
            ...publicProfile(r),
            presence: r.presence_at == null ? null : {
              online: Number(r.presence_at) > now() - PRESENCE_ONLINE_MS,
              state: r.presence_state || 'idle',
              lobby_id: r.presence_lobby_id || null,
              last_seen_at: Number(r.presence_at)
            }
          })),
          requests: (reqs.results || []).map(publicProfile) });
      }

      // --- Presence heartbeat ---
      if (path === '/v1/presence' && req.method === 'POST') {
        if (!(await rateLimit(env, 'presence:' + uid, 60))) {
          return err(429, 'rate_limited');
        }
        const body = await readJson(req);
        if (!body || !['idle', 'online', 'lobby', 'match'].includes(body.state)) {
          return err(400, 'invalid');
        }
        if (body.lobby_id !== undefined && body.lobby_id !== null
            && !validLobbyId(body.lobby_id)) return err(400, 'invalid');
        let lobbyId = null;
        if (body.state === 'idle' || body.state === 'online') {
          lobbyId = null; // idle = tidak di lobby mana pun
        } else if (body.lobby_id !== undefined) {
          // lobby_id hanya disimpan bila benar member lobby itu
          // (anti presence palsu di lobby orang); heartbeat tidak gagal.
          if (body.lobby_id && await getLobby(env, body.lobby_id)
              && await lobbyMember(env, body.lobby_id, uid)) {
            lobbyId = body.lobby_id;
          }
        } else { // tanpa lobby_id: pertahankan yang lama bila masih sah
          const prev = await env.DB.prepare(
            'SELECT lobby_id FROM presence WHERE uid = ?').bind(uid).first();
          if (prev && prev.lobby_id) {
            const prevLobby = await getLobby(env, prev.lobby_id);
            if (prevLobby && prevLobby.state !== 'closed'
                && await lobbyMember(env, prev.lobby_id, uid)) {
              lobbyId = prev.lobby_id;
            }
          }
        }
        await setPresence(env, uid, body.state, lobbyId);
        return json({ ok: true, presence: { uid, state: body.state,
          lobby_id: lobbyId, online: true, last_seen_at: now() } });
      }

      // --- Lobby jarak jauh ---
      if (path === '/v1/lobby/create' && req.method === 'POST') {
        if (!(await rateLimit(env, 'lobby-create:' + uid, 10))) {
          return err(429, 'rate_limited');
        }
        const body = await readJson(req);
        if (!body) return err(400, 'invalid');
        const gameMode = body.game_mode === undefined ? 0 : body.game_mode;
        const matchMode = body.match_mode === undefined ? 0 : body.match_mode;
        const groupMode = body.group_mode === undefined ? 'quad' : body.group_mode;
        const mapIds = body.map_ids === undefined ? [] : body.map_ids;
        if (!validMode(gameMode) || !validMode(matchMode) || !validMode(groupMode)
            || !Array.isArray(mapIds) || mapIds.length > 8
            || mapIds.some((m) => !Number.isSafeInteger(m)
              || m < -2147483648 || m > 2147483647)) {
          return err(400, 'invalid');
        }
        // Lobby open lama milik host ditutup dulu (invite pending batal).
        const old = await env.DB.prepare(
          "SELECT id FROM lobbies WHERE host_uid = ? AND state = 'open'")
          .bind(uid).all();
        for (const r of old.results || []) await closeLobby(env, r.id);
        const id = crypto.randomUUID();
        await env.DB.prepare(
          'INSERT INTO lobbies(id, host_uid, game_mode, match_mode, group_mode, '
          + 'map_ids, state, created_at, updated_at, started_at) '
          + "VALUES(?,?,?,?,?,?,'open',?,?,NULL)")
          .bind(id, uid, String(gameMode), String(matchMode), String(groupMode),
            JSON.stringify(mapIds), now(), now()).run();
        await env.DB.prepare(
          'INSERT INTO lobby_members(lobby_id, uid, ready, joined_at, last_seen_at) '
          + 'VALUES(?,?,1,?,?)').bind(id, uid, now(), now()).run();
        await setPresence(env, uid, 'lobby', id);
        logLobby('create', uid);
        const row = await getLobby(env, id);
        return json({ ok: true, lobby: await lobbyObject(env, row) });
      }

      if (path === '/v1/lobby/invite' && req.method === 'POST') {
        if (!(await rateLimit(env, 'lobby-invite:' + uid, 20))) {
          return err(429, 'rate_limited');
        }
        const body = await readJson(req);
        if (!body || !validLobbyId(body.lobby_id)
            || !validUid(body.to_uid) || body.to_uid === uid) {
          return err(400, 'invalid');
        }
        const lobby = await getLobby(env, body.lobby_id);
        if (!lobby) return err(404, 'not_found');
        if (!(await lobbyMember(env, lobby.id, uid))) return err(403, 'not_member');
        if (lobby.state !== 'open') return err(409, 'lobby_closed');
        const target = await env.DB.prepare('SELECT uid FROM profiles WHERE uid = ?')
          .bind(body.to_uid).first();
        if (!target) return err(404, 'not_found');
        if (await blockRelation(env, uid, body.to_uid)) return err(403, 'unavailable');
        if (await lobbyMember(env, lobby.id, body.to_uid)) {
          return err(409, 'already_member');
        }
        // Invite pending yang sudah lewat ditandai expired supaya
        // invite baru bisa dibuat; yang masih hidup dikembalikan apa
        // adanya (idempoten, satu pending per lobby+target).
        await env.DB.prepare(
          "UPDATE lobby_invites SET status = 'expired' WHERE lobby_id = ? "
          + "AND to_uid = ? AND status = 'pending' AND expires_at <= ?")
          .bind(lobby.id, body.to_uid, now()).run();
        const existing = await pendingInvite(env, lobby.id, body.to_uid);
        if (existing) {
          return json({ ok: true, invite_id: Number(existing.id),
            expires_at: Number(existing.expires_at) });
        }
        const expiresAt = now() + LOBBY_INVITE_TTL_MS;
        let inviteId;
        try {
          const res = await env.DB.prepare(
            'INSERT INTO lobby_invites(lobby_id, from_uid, to_uid, status, '
            + "created_at, expires_at) VALUES(?,?,?,'pending',?,?)")
            .bind(lobby.id, uid, body.to_uid, now(), expiresAt).run();
          inviteId = res.meta && res.meta.last_row_id;
        } catch (_) { // balapan invite bersamaan: ambil pending yang menang
          const winner = await pendingInvite(env, lobby.id, body.to_uid);
          if (!winner) return err(409, 'invite_conflict');
          return json({ ok: true, invite_id: Number(winner.id),
            expires_at: Number(winner.expires_at) });
        }
        await touchLobby(env, lobby.id);
        logLobby('invite', uid);
        return json({ ok: true, invite_id: Number(inviteId), expires_at: expiresAt });
      }

      if (path === '/v1/lobby/invites' && req.method === 'GET') {
        const rows = await env.DB.prepare(
          'SELECT i.id, i.lobby_id, i.from_uid, i.created_at, i.expires_at, '
          + 'p.nickname AS from_nickname, l.game_mode, l.match_mode, '
          + 'l.group_mode, l.map_ids FROM lobby_invites i '
          + 'JOIN lobbies l ON l.id = i.lobby_id '
          + 'LEFT JOIN profiles p ON p.uid = i.from_uid '
          + "WHERE i.to_uid = ? AND i.status = 'pending' AND i.expires_at > ? "
          + "AND l.state = 'open' ORDER BY i.created_at ASC, i.id ASC LIMIT 50")
          .bind(uid, now()).all();
        return json({ ok: true, invites: (rows.results || []).map((r) => ({
          id: Number(r.id), lobby_id: r.lobby_id,
          from_uid: Number(r.from_uid), from_nickname: r.from_nickname || '',
          game_mode: modeOut(r.game_mode), match_mode: modeOut(r.match_mode),
          group_mode: modeOut(r.group_mode), map_ids: parseMapIds(r.map_ids),
          created_at: Number(r.created_at), expires_at: Number(r.expires_at)
        })) });
      }

      if (path === '/v1/lobby/accept' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !Number.isSafeInteger(body.invite_id) || body.invite_id <= 0) {
          return err(400, 'invalid');
        }
        const invite = await env.DB.prepare(
          'SELECT * FROM lobby_invites WHERE id = ? AND to_uid = ?')
          .bind(body.invite_id, uid).first();
        if (!invite) return err(404, 'not_found');
        if (invite.status === 'expired' || Number(invite.expires_at) <= now()) {
          if (invite.status === 'pending') {
            await env.DB.prepare(
              "UPDATE lobby_invites SET status = 'expired' WHERE id = ?")
              .bind(invite.id).run();
          }
          return err(410, 'invite_expired');
        }
        if (invite.status !== 'pending') return err(409, 'invite_not_pending');
        const lobby = await getLobby(env, invite.lobby_id);
        if (!lobby || lobby.state !== 'open') return err(409, 'lobby_closed');
        if (await blockRelation(env, uid, Number(lobby.host_uid))) {
          return err(403, 'unavailable');
        }
        if (!(await lobbyMember(env, lobby.id, uid))
            && !(await addLobbyMember(env, lobby, uid, false))) {
          return err(409, 'lobby_full'); // invite tetap pending, bisa coba lagi
        }
        await env.DB.prepare(
          "UPDATE lobby_invites SET status = 'accepted' WHERE id = ?")
          .bind(invite.id).run();
        await touchLobby(env, lobby.id);
        await setPresence(env, uid, 'lobby', lobby.id);
        logLobby('accept', uid);
        return json({ ok: true, lobby: await lobbyObject(env, await getLobby(env, lobby.id)) });
      }

      if (path === '/v1/lobby/decline' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !Number.isSafeInteger(body.invite_id) || body.invite_id <= 0) {
          return err(400, 'invalid');
        }
        const invite = await env.DB.prepare(
          'SELECT id, status, expires_at FROM lobby_invites WHERE id = ? AND to_uid = ?')
          .bind(body.invite_id, uid).first();
        if (!invite) return err(404, 'not_found');
        if (invite.status === 'pending') {
          await env.DB.prepare('UPDATE lobby_invites SET status = ? WHERE id = ?')
            .bind(Number(invite.expires_at) <= now() ? 'expired' : 'declined',
              invite.id).run();
        }
        return json({ ok: true });
      }

      if (path === '/v1/lobby/join' && req.method === 'POST') {
        if (!(await rateLimit(env, 'lobby-join:' + uid, 30))) {
          return err(429, 'rate_limited');
        }
        const body = await readJson(req);
        if (!body || !validLobbyId(body.lobby_id)) return err(400, 'invalid');
        const lobby = await getLobby(env, body.lobby_id);
        if (!lobby) return err(404, 'not_found');
        if (await lobbyMember(env, lobby.id, uid)) {
          return json({ ok: true, lobby: await lobbyObject(env, lobby) });
        }
        // Join langsung hanya teman host atau pemegang invite pending.
        const friend = await env.DB.prepare(
          'SELECT uid FROM friendships WHERE (uid = ? AND friend_uid = ?) '
          + 'OR (uid = ? AND friend_uid = ?) LIMIT 1')
          .bind(uid, Number(lobby.host_uid), Number(lobby.host_uid), uid).first();
        const invite = await pendingInvite(env, lobby.id, uid);
        if (!friend && !invite) return err(403, 'forbidden');
        if (await blockRelation(env, uid, Number(lobby.host_uid))) {
          return err(403, 'unavailable');
        }
        if (lobby.state !== 'open') return err(409, 'lobby_closed');
        if (!(await addLobbyMember(env, lobby, uid, false))) {
          return err(409, 'lobby_full');
        }
        if (invite) {
          await env.DB.prepare(
            "UPDATE lobby_invites SET status = 'accepted' WHERE id = ?")
            .bind(invite.id).run();
        }
        await touchLobby(env, lobby.id);
        await setPresence(env, uid, 'lobby', lobby.id);
        logLobby('join', uid);
        return json({ ok: true, lobby: await lobbyObject(env, await getLobby(env, lobby.id)) });
      }

      if (path === '/v1/lobby/leave' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !validLobbyId(body.lobby_id)) return err(400, 'invalid');
        const lobby = await getLobby(env, body.lobby_id);
        if (!lobby) return err(404, 'not_found');
        if (!(await lobbyMember(env, lobby.id, uid))) return err(403, 'not_member');
        await env.DB.prepare(
          'DELETE FROM lobby_members WHERE lobby_id = ? AND uid = ?')
          .bind(lobby.id, uid).run();
        let closed = lobby.state === 'closed';
        if (Number(lobby.host_uid) === uid && lobby.state !== 'closed') {
          // Host keluar = lobby closed + invite pending dibatalkan
          // (closeLobby hanya menutup yang open; started ditutup manual).
          if (lobby.state === 'started') {
            await env.DB.batch([
              env.DB.prepare("UPDATE lobbies SET state = 'closed', updated_at = ? "
                + 'WHERE id = ?').bind(now(), lobby.id),
              env.DB.prepare("UPDATE lobby_invites SET status = 'cancelled' "
                + "WHERE lobby_id = ? AND status = 'pending'").bind(lobby.id)
            ]);
            await clearPresenceLobby(env, lobby.id);
          } else {
            await closeLobby(env, lobby.id);
          }
          closed = true;
        } else {
          await clearPresenceLobby(env, lobby.id, uid);
          if (lobby.state === 'open') await touchLobby(env, lobby.id);
        }
        logLobby('leave', uid);
        return json({ ok: true, closed });
      }

      if (path === '/v1/lobby/ready' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !validLobbyId(body.lobby_id)
            || !(typeof body.ready === 'boolean' || body.ready === 0 || body.ready === 1)) {
          return err(400, 'invalid');
        }
        const lobby = await getLobby(env, body.lobby_id);
        if (!lobby) return err(404, 'not_found');
        if (!(await lobbyMember(env, lobby.id, uid))) return err(403, 'not_member');
        if (lobby.state !== 'open') return err(409, 'lobby_closed');
        await env.DB.prepare(
          'UPDATE lobby_members SET ready = ?, last_seen_at = ? '
          + 'WHERE lobby_id = ? AND uid = ?')
          .bind(body.ready ? 1 : 0, now(), lobby.id, uid).run();
        await touchLobby(env, lobby.id);
        return json({ ok: true, lobby: await lobbyObject(env, await getLobby(env, lobby.id)) });
      }

      if (path === '/v1/lobby/start' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !validLobbyId(body.lobby_id)) return err(400, 'invalid');
        const lobby = await getLobby(env, body.lobby_id);
        if (!lobby) return err(404, 'not_found');
        if (Number(lobby.host_uid) !== uid) return err(403, 'not_host');
        if (lobby.state === 'closed') return err(409, 'lobby_closed');
        if (lobby.state === 'open') {
          await env.DB.batch([
            env.DB.prepare("UPDATE lobbies SET state = 'started', started_at = ?, "
              + 'updated_at = ? WHERE id = ?').bind(now(), now(), lobby.id),
            env.DB.prepare("UPDATE lobby_invites SET status = 'cancelled' "
              + "WHERE lobby_id = ? AND status = 'pending'").bind(lobby.id)
          ]);
          // Semua member presence-nya jadi match di lobby ini.
          await env.DB.prepare(
            "INSERT INTO presence(uid, state, lobby_id, updated_at) "
            + "SELECT uid, 'match', lobby_id, ? FROM lobby_members WHERE lobby_id = ? "
            + 'ON CONFLICT(uid) DO UPDATE SET state = excluded.state, '
            + 'lobby_id = excluded.lobby_id, updated_at = excluded.updated_at')
            .bind(now(), lobby.id).run();
          logLobby('start', uid);
        }
        return json({ ok: true, lobby: await lobbyObject(env, await getLobby(env, lobby.id)) });
      }

      if (path === '/v1/lobby/state' && req.method === 'GET') {
        const lobbyId = url.searchParams.get('lobby_id') || '';
        const lobby = await getLobby(env, lobbyId);
        // Member atau invitee pending saja; selain itu 404 tanpa bocor
        // (tidak membedakan lobby tidak ada vs tidak berhak).
        const member = lobby ? await lobbyMember(env, lobby.id, uid) : null;
        const invite = lobby && !member
          ? await pendingInvite(env, lobby.id, uid) : null;
        if (!lobby || (!member && !invite)) return err(404, 'not_found');
        if (member && lobby.state === 'open') {
          // Poll member = lobby masih hidup; tulis dibatasi 1x/menit.
          if (Number(member.last_seen_at || 0) < now() - 30000) {
            await env.DB.prepare(
              'UPDATE lobby_members SET last_seen_at = ? WHERE lobby_id = ? AND uid = ?')
              .bind(now(), lobby.id, uid).run();
          }
          if (Number(lobby.updated_at) < now() - 60000) {
            await touchLobby(env, lobby.id);
            lobby.updated_at = now();
          }
        }
        return json({ ok: true, lobby: await lobbyObject(env, lobby) });
      }

      // --- Guild ---
      // Anti-spoof: uid pelaku SELALU dari sesi; uid di body diabaikan.
      if (path === '/v1/guild' || path.startsWith('/v1/guild/')) {
        const mine = await myGuild(env, uid);

        if (path === '/v1/guild' && req.method === 'GET') {
          if (!mine) {
            const apps = await env.DB.prepare(
              'SELECT a.id, a.guild_id, a.message, a.created_at, '
              + 'g.name AS guild_name, g.tag AS guild_tag '
              + 'FROM guild_applications a JOIN guilds g ON g.id = a.guild_id '
              + "WHERE a.uid = ? AND a.status = 'pending' "
              + 'ORDER BY a.created_at ASC LIMIT 50').bind(uid).all();
            return json({ ok: true, guild: null, role: null, members: [],
              applications: [],
              my_applications: (apps.results || []).map((a) => ({
                id: Number(a.id), guild_id: Number(a.guild_id),
                guild_name: a.guild_name, guild_tag: a.guild_tag || '',
                message: a.message || '', created_at: Number(a.created_at)
              })) });
          }
          return json({ ok: true, guild: guildObject(mine.guild),
            role: mine.role,
            members: await guildMembersList(env, Number(mine.guild.id)),
            applications: isGuildStaff(mine.role)
              ? await guildApplicationsList(env, Number(mine.guild.id)) : [],
            my_applications: [] });
        }

        if (path === '/v1/guild/list' && req.method === 'GET') {
          const q = cleanText(url.searchParams.get('q') || '', 32)
            .replace(/[%_\\]/g, '');
          const rows = await env.DB.prepare(
            GUILD_SELECT
            + (q ? 'WHERE g.name LIKE ? OR g.tag LIKE ? ' : '')
            + 'ORDER BY member_count DESC, g.level DESC, g.exp DESC, '
            + 'g.created_at ASC LIMIT 50')
            .bind(...(q ? ['%' + q + '%', '%' + q + '%'] : [])).all();
          const pending = await env.DB.prepare(
            "SELECT guild_id FROM guild_applications WHERE uid = ? "
            + "AND status = 'pending'").bind(uid).all();
          const pendingIds = new Set(
            (pending.results || []).map((r) => Number(r.guild_id)));
          return json({ ok: true, guilds: (rows.results || []).map((g) => ({
            ...guildObject(g),
            joined: !!(mine && Number(mine.guild.id) === Number(g.id)),
            pending_application: pendingIds.has(Number(g.id))
          })) });
        }

        if (path === '/v1/guild/invites' && req.method === 'GET') {
          const rows = await env.DB.prepare(
            'SELECT i.id, i.guild_id, i.from_uid, i.created_at, i.expires_at, '
            + 'g.name AS guild_name, g.tag AS guild_tag, '
            + 'g.level AS guild_level, p.nickname AS from_nickname, '
            + '(SELECT COUNT(*) FROM guild_members m WHERE m.guild_id = g.id) '
            + 'AS member_count FROM guild_invites i '
            + 'JOIN guilds g ON g.id = i.guild_id '
            + 'LEFT JOIN profiles p ON p.uid = i.from_uid '
            + "WHERE i.to_uid = ? AND i.status = 'pending' AND i.expires_at > ? "
            + 'ORDER BY i.created_at ASC, i.id ASC LIMIT 50')
            .bind(uid, now()).all();
          return json({ ok: true, invites: (rows.results || []).map((r) => ({
            id: Number(r.id), guild_id: Number(r.guild_id),
            guild_name: r.guild_name, guild_tag: r.guild_tag || '',
            guild_level: Number(r.guild_level || 1),
            member_count: Number(r.member_count || 0),
            capacity: GUILD_CAPACITY,
            from_uid: Number(r.from_uid),
            from_nickname: r.from_nickname || '',
            created_at: Number(r.created_at),
            expires_at: Number(r.expires_at)
          })) });
        }

        if (path === '/v1/guild/applications' && req.method === 'GET') {
          if (!mine) return err(403, 'not_member');
          if (!isGuildStaff(mine.role)) return err(403, 'forbidden');
          return json({ ok: true,
            applications: await guildApplicationsList(env, Number(mine.guild.id)) });
        }

        if (path === '/v1/guild/news' && req.method === 'GET') {
          if (!mine) return json({ ok: true, guild: null, news: [] });
          const rows = await env.DB.prepare(
            'SELECT a.id, a.author_uid, a.kind, a.content, a.created_at, '
            + 'p.nickname AS author_nickname FROM guild_announcements a '
            + 'LEFT JOIN profiles p ON p.uid = a.author_uid '
            + 'WHERE a.guild_id = ? ORDER BY a.id DESC LIMIT 50')
            .bind(Number(mine.guild.id)).all();
          return json({ ok: true, guild: guildObject(mine.guild),
            news: (rows.results || []).map((a) => ({
              id: Number(a.id), author_uid: Number(a.author_uid),
              author_nickname: a.author_nickname || '', kind: a.kind,
              content: a.content, created_at: Number(a.created_at)
            })) });
        }

        if (req.method !== 'POST') return err(404, 'not_found');
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return err(400, 'invalid');
        }

        if (path === '/v1/guild/create') {
          if (!(await rateLimit(env, 'guild-create:' + uid, 5))) {
            return err(429, 'rate_limited');
          }
          if (mine) return err(409, 'already_in_guild');
          const rawName = cleanText(body.name, 24);
          const rawTag = cleanText(body.tag, 6).toUpperCase();
          const rawDesc = cleanText(body.description, 160);
          if (!validGuildName(rawName) || !validGuildTag(rawTag)) {
            return err(400, 'invalid');
          }
          const nameMod = await moderateGuildText(env, uid, rawName, 'guild');
          if (nameMod.response) return nameMod.response;
          const descMod = await moderateGuildText(env, uid, rawDesc, 'guild');
          if (descMod.response) return descMod.response;
          const tagMod = await moderateGuildText(env, uid, rawTag, 'guild');
          if (tagMod.response) return tagMod.response;
          if (tagMod.text !== rawTag) return err(400, 'invalid');
          if (!validGuildName(nameMod.text)) return err(400, 'invalid');
          const taken = await env.DB.prepare(
            'SELECT id FROM guilds WHERE name = ? COLLATE NOCASE')
            .bind(nameMod.text).first();
          if (taken) return err(409, 'guild_name_taken');
          let guildId;
          try {
            const res = await env.DB.prepare(
              'INSERT INTO guilds(name, tag, description, leader_uid, level, '
              + 'exp, created_at, updated_at) VALUES(?,?,?,?,1,0,?,?)')
              .bind(nameMod.text, rawTag, descMod.text, uid, now(), now()).run();
            guildId = Number(res.meta && res.meta.last_row_id);
          } catch (_) { return err(409, 'guild_name_taken'); }
          if (!guildId || !(await addGuildMember(env, guildId, uid, 'leader'))) {
            // Balapan: sudah masuk guild lain di tengah jalan; guild
            // yang baru dibuat tidak boleh tertinggal tanpa leader.
            await disbandGuild(env, guildId);
            return err(409, 'already_in_guild');
          }
          await env.DB.batch([
            env.DB.prepare("UPDATE guild_applications SET status = 'cancelled', "
              + "decided_at = ? WHERE uid = ? AND status = 'pending'")
              .bind(now(), uid),
            env.DB.prepare("UPDATE guild_invites SET status = 'cancelled', "
              + "decided_at = ? WHERE to_uid = ? AND status = 'pending'")
              .bind(now(), uid)
          ]);
          await guildNewsInsert(env, guildId, uid, 'system',
            'Guild ' + nameMod.text + ' didirikan oleh '
            + (await nicknameOf(env, uid)) + '.');
          logGuild('create', uid, guildId);
          const created = await myGuild(env, uid);
          return json({ ok: true, guild: guildObject(created.guild),
            role: 'leader',
            members: await guildMembersList(env, guildId) });
        }

        if (path === '/v1/guild/update') {
          if (!mine) return err(403, 'not_member');
          if (!isGuildStaff(mine.role)) return err(403, 'forbidden');
          const guildId = Number(mine.guild.id);
          const sets = [];
          const binds = [];
          if (body.name !== undefined) {
            const rawName = cleanText(body.name, 24);
            if (!validGuildName(rawName)) return err(400, 'invalid');
            const nameMod = await moderateGuildText(env, uid, rawName, 'guild');
            if (nameMod.response) return nameMod.response;
            if (!validGuildName(nameMod.text)) return err(400, 'invalid');
            const taken = await env.DB.prepare(
              'SELECT id FROM guilds WHERE name = ? COLLATE NOCASE AND id != ?')
              .bind(nameMod.text, guildId).first();
            if (taken) return err(409, 'guild_name_taken');
            sets.push('name = ?'); binds.push(nameMod.text);
          }
          if (body.tag !== undefined) {
            const rawTag = cleanText(body.tag, 6).toUpperCase();
            if (!validGuildTag(rawTag)) return err(400, 'invalid');
            const tagMod = await moderateGuildText(env, uid, rawTag, 'guild');
            if (tagMod.response) return tagMod.response;
            if (tagMod.text !== rawTag) return err(400, 'invalid');
            sets.push('tag = ?'); binds.push(rawTag);
          }
          if (body.description !== undefined) {
            const descMod = await moderateGuildText(env, uid,
              cleanText(body.description, 160), 'guild');
            if (descMod.response) return descMod.response;
            sets.push('description = ?'); binds.push(descMod.text);
          }
          if (!sets.length) return err(400, 'invalid');
          try {
            await env.DB.prepare(
              'UPDATE guilds SET ' + sets.join(', ')
              + ', updated_at = ? WHERE id = ?')
              .bind(...binds, now(), guildId).run();
          } catch (_) { return err(409, 'guild_name_taken'); }
          logGuild('update', uid, guildId);
          return json({ ok: true,
            guild: guildObject(await guildById(env, guildId)) });
        }

        if (path === '/v1/guild/apply') {
          if (!(await rateLimit(env, 'guild-apply:' + uid, 10))) {
            return err(429, 'rate_limited');
          }
          if (mine) return err(409, 'already_in_guild');
          if (!Number.isSafeInteger(body.guild_id) || body.guild_id <= 0) {
            return err(400, 'invalid');
          }
          const guild = await guildById(env, body.guild_id);
          if (!guild) return err(404, 'not_found');
          if (Number(guild.member_count) >= GUILD_CAPACITY) {
            return err(409, 'guild_full');
          }
          if (await blockRelation(env, uid, Number(guild.leader_uid))) {
            return err(403, 'unavailable');
          }
          const msgMod = await moderateGuildText(env, uid,
            cleanText(body.message, 120), 'guild');
          if (msgMod.response) return msgMod.response;
          const existing = await env.DB.prepare(
            "SELECT id FROM guild_applications WHERE guild_id = ? AND uid = ? "
            + "AND status = 'pending'").bind(guild.id, uid).first();
          if (existing) {
            return json({ ok: true, application_id: Number(existing.id),
              guild_id: Number(guild.id), duplicate: true });
          }
          let applicationId;
          try {
            const res = await env.DB.prepare(
              'INSERT INTO guild_applications(guild_id, uid, message, status, '
              + "created_at) VALUES(?,?,?,'pending',?)")
              .bind(guild.id, uid, msgMod.text, now()).run();
            applicationId = Number(res.meta && res.meta.last_row_id);
          } catch (_) {
            const winner = await env.DB.prepare(
              "SELECT id FROM guild_applications WHERE guild_id = ? AND uid = ? "
              + "AND status = 'pending'").bind(guild.id, uid).first();
            if (!winner) return err(409, 'application_conflict');
            applicationId = Number(winner.id);
          }
          logGuild('apply', uid, Number(guild.id));
          return json({ ok: true, application_id: applicationId,
            guild_id: Number(guild.id) });
        }

        if (path === '/v1/guild/invite') {
          if (!(await rateLimit(env, 'guild-invite:' + uid, 20))) {
            return err(429, 'rate_limited');
          }
          if (!mine) return err(403, 'not_member');
          if (!isGuildStaff(mine.role)) return err(403, 'forbidden');
          if (!validUid(body.to_uid) || body.to_uid === uid) {
            return err(400, 'invalid');
          }
          if (body.guild_id !== undefined
              && Number(body.guild_id) !== Number(mine.guild.id)) {
            return err(403, 'forbidden');
          }
          const guildId = Number(mine.guild.id);
          if (Number(mine.guild.member_count) >= GUILD_CAPACITY) {
            return err(409, 'guild_full');
          }
          const target = await env.DB.prepare(
            'SELECT uid FROM profiles WHERE uid = ?').bind(body.to_uid).first();
          if (!target) return err(404, 'not_found');
          if (await blockRelation(env, uid, body.to_uid)) {
            return err(403, 'unavailable');
          }
          const targetGuild = await env.DB.prepare(
            'SELECT guild_id FROM guild_members WHERE uid = ?')
            .bind(body.to_uid).first();
          if (targetGuild) return err(409, 'already_in_guild');
          const existing = await env.DB.prepare(
            "SELECT id, expires_at FROM guild_invites WHERE guild_id = ? "
            + "AND to_uid = ? AND status = 'pending'")
            .bind(guildId, body.to_uid).first();
          if (existing && Number(existing.expires_at) > now()) {
            return json({ ok: true, invite_id: Number(existing.id),
              guild_id: guildId, expires_at: Number(existing.expires_at),
              duplicate: true });
          }
          if (existing) { // pending kedaluwarsa: tandai, buat baru
            await env.DB.prepare(
              "UPDATE guild_invites SET status = 'expired', decided_at = ? "
              + 'WHERE id = ?').bind(now(), existing.id).run();
          }
          const expiresAt = now() + GUILD_INVITE_TTL_MS;
          let inviteId;
          try {
            const res = await env.DB.prepare(
              'INSERT INTO guild_invites(guild_id, from_uid, to_uid, status, '
              + "created_at, expires_at) VALUES(?,?,?,'pending',?,?)")
              .bind(guildId, uid, body.to_uid, now(), expiresAt).run();
            inviteId = Number(res.meta && res.meta.last_row_id);
          } catch (_) {
            const winner = await env.DB.prepare(
              "SELECT id, expires_at FROM guild_invites WHERE guild_id = ? "
              + "AND to_uid = ? AND status = 'pending'")
              .bind(guildId, body.to_uid).first();
            if (!winner) return err(409, 'invite_conflict');
            return json({ ok: true, invite_id: Number(winner.id),
              guild_id: guildId, expires_at: Number(winner.expires_at) });
          }
          logGuild('invite', uid, guildId);
          return json({ ok: true, invite_id: inviteId, guild_id: guildId,
            expires_at: expiresAt });
        }

        if (path === '/v1/guild/invite/accept'
            || path === '/v1/guild/invite/decline') {
          if (!Number.isSafeInteger(body.invite_id) || body.invite_id <= 0) {
            return err(400, 'invalid');
          }
          const invite = await env.DB.prepare(
            'SELECT * FROM guild_invites WHERE id = ? AND to_uid = ?')
            .bind(body.invite_id, uid).first();
          if (!invite) return err(404, 'not_found');
          if (path.endsWith('/decline')) {
            if (invite.status === 'pending') {
              await env.DB.prepare(
                'UPDATE guild_invites SET status = ?, decided_at = ? WHERE id = ?')
                .bind(Number(invite.expires_at) <= now() ? 'expired' : 'declined',
                  now(), invite.id).run();
            }
            return json({ ok: true });
          }
          if (invite.status === 'expired'
              || Number(invite.expires_at) <= now()) {
            if (invite.status === 'pending') {
              await env.DB.prepare(
                "UPDATE guild_invites SET status = 'expired', decided_at = ? "
                + 'WHERE id = ?').bind(now(), invite.id).run();
            }
            return err(410, 'invite_expired');
          }
          if (invite.status !== 'pending') return err(409, 'invite_not_pending');
          if (mine) return err(409, 'already_in_guild');
          const guild = await guildById(env, Number(invite.guild_id));
          if (!guild) return err(404, 'not_found');
          if (!(await addGuildMember(env, Number(guild.id), uid))) {
            const nowMine = await myGuild(env, uid);
            return err(409, nowMine ? 'already_in_guild' : 'guild_full');
          }
          await env.DB.prepare(
            "UPDATE guild_invites SET status = 'accepted', decided_at = ? "
            + 'WHERE id = ?').bind(now(), invite.id).run();
          await afterGuildJoin(env, Number(guild.id), uid);
          logGuild('invite_accept', uid, Number(guild.id));
          const joined = await myGuild(env, uid);
          return json({ ok: true, guild: guildObject(joined.guild),
            role: joined.role,
            members: await guildMembersList(env, Number(guild.id)) });
        }

        if (path === '/v1/guild/application/accept'
            || path === '/v1/guild/application/decline') {
          if (!Number.isSafeInteger(body.application_id)
              || body.application_id <= 0) return err(400, 'invalid');
          if (!mine) return err(403, 'not_member');
          if (!isGuildStaff(mine.role)) return err(403, 'forbidden');
          const application = await env.DB.prepare(
            'SELECT * FROM guild_applications WHERE id = ? AND guild_id = ?')
            .bind(body.application_id, Number(mine.guild.id)).first();
          if (!application) return err(404, 'not_found');
          if (application.status !== 'pending') {
            return err(409, 'application_not_pending');
          }
          if (path.endsWith('/decline')) {
            await env.DB.prepare(
              "UPDATE guild_applications SET status = 'declined', "
              + 'decided_at = ?, decided_by = ? WHERE id = ?')
              .bind(now(), uid, application.id).run();
            logGuild('application_decline', uid, Number(mine.guild.id));
            return json({ ok: true });
          }
          const applicantUid = Number(application.uid);
          const applicantGuild = await env.DB.prepare(
            'SELECT guild_id FROM guild_members WHERE uid = ?')
            .bind(applicantUid).first();
          if (applicantGuild) {
            await env.DB.prepare(
              "UPDATE guild_applications SET status = 'cancelled', "
              + 'decided_at = ?, decided_by = ? WHERE id = ?')
              .bind(now(), uid, application.id).run();
            return err(409, 'already_in_guild');
          }
          if (!(await addGuildMember(env, Number(mine.guild.id), applicantUid))) {
            return err(409, 'guild_full'); // aplikasi tetap pending
          }
          await env.DB.prepare(
            "UPDATE guild_applications SET status = 'accepted', "
            + 'decided_at = ?, decided_by = ? WHERE id = ?')
            .bind(now(), uid, application.id).run();
          await afterGuildJoin(env, Number(mine.guild.id), applicantUid);
          logGuild('application_accept', uid, Number(mine.guild.id));
          return json({ ok: true, guild: guildObject(
              await guildById(env, Number(mine.guild.id))),
            members: await guildMembersList(env, Number(mine.guild.id)) });
        }

        if (path === '/v1/guild/leave' || path === '/v1/guild/disband') {
          if (!mine) return err(403, 'not_member');
          const guildId = Number(mine.guild.id);
          if (path === '/v1/guild/disband') {
            if (mine.role !== 'leader') return err(403, 'forbidden');
            await disbandGuild(env, guildId);
            logGuild('disband', uid, guildId);
            return json({ ok: true, left: true, disbanded: true });
          }
          if (mine.role === 'leader') {
            // Leader keluar: transfer dulu, atau bubarkan. Sendirian
            // di guild = keluar otomatis membubarkan guild kosong.
            if (Number(mine.guild.member_count) > 1 && body.disband !== true) {
              return err(409, 'leader_must_transfer');
            }
            await disbandGuild(env, guildId);
            logGuild('leave_disband', uid, guildId);
            return json({ ok: true, left: true, disbanded: true });
          }
          const name = await nicknameOf(env, uid);
          await env.DB.prepare(
            'DELETE FROM guild_members WHERE guild_id = ? AND uid = ?')
            .bind(guildId, uid).run();
          await guildNewsInsert(env, guildId, uid, 'system',
            name + ' keluar dari guild.');
          logGuild('leave', uid, guildId);
          return json({ ok: true, left: true, disbanded: false });
        }

        if (path === '/v1/guild/kick' || path === '/v1/guild/promote'
            || path === '/v1/guild/demote'
            || path === '/v1/guild/transfer-leader') {
          if (!mine) return err(403, 'not_member');
          // Izin peran dicek sebelum target, supaya member biasa selalu
          // 403 dan tidak bisa menebak keberadaan anggota dari galat.
          if ((path === '/v1/guild/kick' || path === '/v1/guild/promote')
              && !isGuildStaff(mine.role)) return err(403, 'forbidden');
          if ((path === '/v1/guild/demote'
              || path === '/v1/guild/transfer-leader')
              && mine.role !== 'leader') return err(403, 'forbidden');
          const targetUid = body.target_uid;
          if (!validUid(targetUid) || targetUid === uid) {
            return err(400, 'invalid');
          }
          const guildId = Number(mine.guild.id);
          const target = await guildMemberRow(env, guildId, targetUid);
          if (!target) return err(404, 'not_found');

          if (path === '/v1/guild/kick') {
            if (!isGuildStaff(mine.role)) return err(403, 'forbidden');
            if (target.role === 'leader') return err(403, 'forbidden');
            // Officer hanya bisa mengeluarkan member biasa; officer
            // lain hanya bisa dikeluarkan leader.
            if (mine.role === 'officer' && target.role !== 'member') {
              return err(403, 'forbidden');
            }
            const name = await nicknameOf(env, targetUid);
            await env.DB.prepare(
              'DELETE FROM guild_members WHERE guild_id = ? AND uid = ?')
              .bind(guildId, targetUid).run();
            await guildNewsInsert(env, guildId, uid, 'system',
              name + ' dikeluarkan dari guild.');
            logGuild('kick', uid, guildId);
            return json({ ok: true,
              members: await guildMembersList(env, guildId) });
          }
          if (path === '/v1/guild/promote') {
            if (!isGuildStaff(mine.role)) return err(403, 'forbidden');
            if (target.role !== 'member') return err(409, 'invalid_role');
            await env.DB.prepare(
              "UPDATE guild_members SET role = 'officer' "
              + 'WHERE guild_id = ? AND uid = ?')
              .bind(guildId, targetUid).run();
            logGuild('promote', uid, guildId);
            return json({ ok: true,
              members: await guildMembersList(env, guildId) });
          }
          if (path === '/v1/guild/demote') {
            if (mine.role !== 'leader') return err(403, 'forbidden');
            if (target.role !== 'officer') return err(409, 'invalid_role');
            await env.DB.prepare(
              "UPDATE guild_members SET role = 'member' "
              + 'WHERE guild_id = ? AND uid = ?')
              .bind(guildId, targetUid).run();
            logGuild('demote', uid, guildId);
            return json({ ok: true,
              members: await guildMembersList(env, guildId) });
          }
          // transfer-leader: leader lama turun jadi officer.
          if (mine.role !== 'leader') return err(403, 'forbidden');
          await env.DB.batch([
            env.DB.prepare(
              'UPDATE guilds SET leader_uid = ?, updated_at = ? WHERE id = ?')
              .bind(targetUid, now(), guildId),
            env.DB.prepare(
              "UPDATE guild_members SET role = 'officer' "
              + 'WHERE guild_id = ? AND uid = ?').bind(guildId, uid),
            env.DB.prepare(
              "UPDATE guild_members SET role = 'leader' "
              + 'WHERE guild_id = ? AND uid = ?').bind(guildId, targetUid)
          ]);
          await guildNewsInsert(env, guildId, uid, 'system',
            (await nicknameOf(env, targetUid)) + ' menjadi leader guild baru.');
          logGuild('transfer_leader', uid, guildId);
          return json({ ok: true,
            guild: guildObject(await guildById(env, guildId)),
            role: 'officer',
            members: await guildMembersList(env, guildId) });
        }

        if (path === '/v1/guild/announcement') {
          if (!(await rateLimit(env, 'guild-announcement:' + uid, 10))) {
            return err(429, 'rate_limited');
          }
          if (!mine) return err(403, 'not_member');
          if (!isGuildStaff(mine.role)) return err(403, 'forbidden');
          const content = cleanText(body.content, 240);
          if (!content) return err(400, 'invalid');
          const mod = await moderateGuildText(env, uid, content, 'guild');
          if (mod.response) return mod.response;
          const guildId = Number(mine.guild.id);
          const res = await env.DB.prepare(
            'INSERT INTO guild_announcements(guild_id, author_uid, kind, '
            + "content, created_at) VALUES(?,?,'announcement',?,?)")
            .bind(guildId, uid, mod.text, now()).run();
          logGuild('announcement', uid, guildId);
          return json({ ok: true, announcement: {
            id: Number(res.meta && res.meta.last_row_id),
            author_uid: uid, author_nickname: await nicknameOf(env, uid),
            kind: 'announcement', content: mod.text, created_at: now()
          } });
        }

        return err(404, 'not_found');
      }

      if (path === '/v1/chat/global' && req.method === 'POST') {
        return handleChatPost(env, uid, 'global', await readJson(req));
      }
      if (path === '/v1/chat/global' && req.method === 'GET') {
        const since = Math.max(0, Number(url.searchParams.get('since') || 0));
        // Sembunyikan penulis yang kublokir/memblokirku atau kumute pribadi.
        const rows = await env.DB.prepare(
          'SELECT m.id, m.from_uid, m.content, m.created_at, m.moderation_categories, p.nickname '
          + 'FROM chat_messages m LEFT JOIN profiles p ON p.uid = m.from_uid '
          + 'WHERE m.kind = ? AND m.id > ? AND m.hidden_at IS NULL '
          + 'AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE '
          + '(b.blocker_uid = ? AND b.blocked_uid = m.from_uid) '
          + 'OR (b.blocker_uid = m.from_uid AND b.blocked_uid = ?)) '
          + 'AND NOT EXISTS (SELECT 1 FROM personal_mutes pm WHERE pm.muter_uid = ? '
          + 'AND pm.muted_uid = m.from_uid AND (pm.expires_at IS NULL OR pm.expires_at > ?)) '
          + 'ORDER BY m.id DESC LIMIT 50')
          .bind('global', since, uid, uid, uid, now()).all();
        return json({ ok: true, messages: (rows.results || []).reverse() });
      }

      if (path === '/v1/chat/dm' && req.method === 'POST') {
        return handleChatPost(env, uid, 'dm', await readJson(req));
      }
      if (path === '/v1/chat/dm' && req.method === 'GET') {
        const peer = Number(url.searchParams.get('peer') || 0);
        const since = Math.max(0, Number(url.searchParams.get('since') || 0));
        if (!validUid(peer)) return err(400, 'invalid');
        // Pesan peer yang kublokir/kumute pribadi disembunyikan; pesanku tetap.
        const rows = await env.DB.prepare(
          'SELECT m.id, m.from_uid, m.to_uid, m.content, m.created_at, m.moderation_categories '
          + 'FROM chat_messages m WHERE m.kind = ? AND m.id > ? AND m.hidden_at IS NULL '
          + 'AND ((m.from_uid = ? AND m.to_uid = ?) OR (m.from_uid = ? AND m.to_uid = ?)) '
          + 'AND NOT (m.from_uid = ? AND ('
          + 'EXISTS (SELECT 1 FROM user_blocks b WHERE b.blocker_uid = ? AND b.blocked_uid = ?) '
          + 'OR EXISTS (SELECT 1 FROM personal_mutes pm WHERE pm.muter_uid = ? AND pm.muted_uid = ? '
          + 'AND (pm.expires_at IS NULL OR pm.expires_at > ?)))) '
          + 'ORDER BY m.id DESC LIMIT 50')
          .bind('dm', since, uid, peer, peer, uid, peer, uid, peer, uid, peer, now()).all();
        return json({ ok: true, messages: (rows.results || []).reverse() });
      }

      // --- Report / block / mute pribadi ---
      if (path === '/v1/chat/report' && req.method === 'POST') {
        // Anti report massal: burst per menit + kuota per jam per pelapor.
        if (!(await rateLimit(env, 'report:' + uid, 10))) return err(429, 'rate_limited');
        if (!(await rateLimit(env, 'report-hour:' + uid, 30, 60 * 60 * 1000))) {
          return err(429, 'rate_limited');
        }
        const body = await readJson(req);
        if (!body || !REPORT_REASONS.includes(body.reason)) return err(400, 'invalid');
        let targetUid = null;
        let messageId = null;
        let messageCategories = '';
        if (body.message_id != null) {
          if (!Number.isSafeInteger(body.message_id) || body.message_id <= 0) {
            return err(400, 'invalid');
          }
          const msg = await env.DB.prepare(
            'SELECT id, kind, from_uid, to_uid, moderation_categories, hidden_at '
            + 'FROM chat_messages WHERE id = ?')
            .bind(body.message_id).first();
          // DM orang lain tidak bisa dilaporkan/ditebak keberadaannya.
          // Pesan yang sudah tersembunyi tetap bisa dilaporkan pelapor
          // lain (menambah pelapor unik ke skor risiko).
          if (!msg || (msg.kind === 'dm'
              && Number(msg.from_uid) !== uid && Number(msg.to_uid) !== uid)) {
            return err(404, 'not_found');
          }
          messageId = Number(msg.id);
          targetUid = Number(msg.from_uid);
          messageCategories = msg.moderation_categories || '';
          if (body.target_uid != null && body.target_uid !== targetUid) {
            return err(400, 'invalid');
          }
        } else {
          if (!validUid(body.target_uid)) return err(400, 'invalid');
          targetUid = body.target_uid;
          const target = await env.DB.prepare('SELECT uid FROM profiles WHERE uid = ?')
            .bind(targetUid).first();
          if (!target) return err(404, 'not_found');
        }
        if (targetUid === uid) return err(400, 'invalid');
        if (messageId != null) { // idempoten: report pesan sama tidak dobel
          const dup = await env.DB.prepare(
            'SELECT r.id, r.status, m.hidden_at FROM chat_reports r '
            + 'LEFT JOIN chat_messages m ON m.id = r.message_id '
            + 'WHERE r.reporter_uid = ? AND r.message_id = ?')
            .bind(uid, messageId).first();
          if (dup) {
            return json({ ok: true, id: Number(dup.id), status: dup.status,
              duplicate: true, handled: true, message_hidden: !!dup.hidden_at });
          }
        } else { // report target tanpa pesan: satu pending per alasan/24 jam
          const dup = await env.DB.prepare(
            "SELECT id, status FROM chat_reports WHERE reporter_uid = ? "
            + "AND target_uid = ? AND message_id IS NULL AND reason = ? "
            + "AND status = 'pending' AND created_at > ?")
            .bind(uid, targetUid, body.reason, now() - 24 * 60 * 60 * 1000).first();
          if (dup) {
            return json({ ok: true, id: Number(dup.id), status: dup.status,
              duplicate: true, handled: true, message_hidden: false });
          }
        }
        // Bobot kepercayaan pelapor dari riwayat + umur akun.
        const history = await reporterHistory(env, uid);
        const prof = await env.DB.prepare(
          'SELECT created_at FROM profiles WHERE uid = ?').bind(uid).first();
        const accountAgeMs = prof && Number(prof.created_at) > 0
          ? now() - Number(prof.created_at) : null;
        const weight = reporterWeight({ ...history, accountAgeMs });
        const restricted = reporterRestricted(history);
        // Catatan ikut disensor "***"; log hanya kategori + hitungan.
        const note = moderateText(cleanText(body.note, 160)).text;
        const res = await env.DB.prepare(
          'INSERT INTO chat_reports(reporter_uid, target_uid, message_id, reason, '
          + 'note_censored, reporter_weight, created_at) VALUES(?,?,?,?,?,?,?)')
          .bind(uid, targetUid, messageId, body.reason, note, weight, now()).run();
        const id = res.meta && res.meta.last_row_id;
        // Langsung ditangani: skor risiko, antrean prioritas, pesan
        // disembunyikan, auto mute/ban bila bukti kuat.
        const handled = await handleReportGroup(env,
          { targetUid, messageId, messageCategories });
        await logModeration(env, { actor: uid, target: targetUid, action: 'report',
          category: body.reason, messageId,
          detail: 'report:' + id + ',risk:' + handled.risk.score
            + ',priority:' + handled.risk.priority
            + ',reporters:' + handled.risk.uniqueReporters
            + (restricted ? ',restricted:1' : '') });
        // Skor/bobot persis tidak dikembalikan (anti mengutak-atik ambang).
        return json({ ok: true, id, status: 'pending', handled: true,
          message_hidden: handled.hidden, priority: handled.risk.priority });
      }
      if (path === '/v1/chat/reports' && req.method === 'GET') {
        const rows = await env.DB.prepare(
          'SELECT id, target_uid, message_id, reason, status, priority, auto_action, '
          + 'created_at, resolved_at '
          + 'FROM chat_reports WHERE reporter_uid = ? ORDER BY id DESC LIMIT 50')
          .bind(uid).all();
        return json({ ok: true, reports: rows.results || [] });
      }
      if (path === '/v1/chat/moderation' && req.method === 'GET') {
        const sanction = await activeSanction(env, uid);
        const banned = !!(sanction && Number(sanction.banned_until || 0) > now());
        return json({ ok: true,
          muted: !!(sanction && Number(sanction.muted_until) > now()),
          muted_until: sanction && Number(sanction.muted_until) > now()
            ? Number(sanction.muted_until) : null,
          banned, banned_until: banned ? Number(sanction.banned_until) : null,
          reason_category: sanction ? sanction.reason_category : null });
      }
      if ((path === '/v1/chat/block' || path === '/v1/chat/unblock'
          || path === '/v1/chat/mute' || path === '/v1/chat/unmute')
          && req.method === 'POST') {
        if (!(await rateLimit(env, 'mod-action:' + uid, 30))) return err(429, 'rate_limited');
        const body = await readJson(req);
        if (!body || !validUid(body.target_uid) || body.target_uid === uid) {
          return err(400, 'invalid');
        }
        const targetUid = body.target_uid;
        const target = await env.DB.prepare('SELECT uid FROM profiles WHERE uid = ?')
          .bind(targetUid).first();
        if (!target) return err(404, 'not_found');
        if (path === '/v1/chat/block') {
          await env.DB.batch([
            env.DB.prepare('INSERT OR IGNORE INTO user_blocks(blocker_uid, blocked_uid, created_at) VALUES(?,?,?)')
              .bind(uid, targetUid, now()),
            env.DB.prepare('DELETE FROM friendships WHERE (uid = ? AND friend_uid = ?) OR (uid = ? AND friend_uid = ?)')
              .bind(uid, targetUid, targetUid, uid),
            env.DB.prepare('DELETE FROM friend_requests WHERE (from_uid = ? AND to_uid = ?) OR (from_uid = ? AND to_uid = ?)')
              .bind(uid, targetUid, targetUid, uid)
          ]);
          await logModeration(env, { actor: uid, target: targetUid, action: 'block' });
          return json({ ok: true, blocked: true });
        }
        if (path === '/v1/chat/unblock') {
          await env.DB.prepare('DELETE FROM user_blocks WHERE blocker_uid = ? AND blocked_uid = ?')
            .bind(uid, targetUid).run();
          await logModeration(env, { actor: uid, target: targetUid, action: 'unblock' });
          return json({ ok: true, blocked: false });
        }
        if (path === '/v1/chat/mute') {
          let expiresAt = null; // tanpa durasi = sampai unmute manual
          if (body.duration_minutes != null) {
            const minutes = Math.trunc(Number(body.duration_minutes));
            if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 43200) {
              return err(400, 'invalid');
            }
            expiresAt = now() + minutes * 60000;
          }
          await env.DB.prepare(
            'INSERT INTO personal_mutes(muter_uid, muted_uid, expires_at, created_at) VALUES(?,?,?,?) '
            + 'ON CONFLICT(muter_uid, muted_uid) DO UPDATE SET expires_at = excluded.expires_at')
            .bind(uid, targetUid, expiresAt, now()).run();
          await logModeration(env, { actor: uid, target: targetUid, action: 'mute',
            detail: expiresAt ? 'minutes:' + Math.round((expiresAt - now()) / 60000) : 'permanent' });
          return json({ ok: true, muted: true, expires_at: expiresAt });
        }
        await env.DB.prepare('DELETE FROM personal_mutes WHERE muter_uid = ? AND muted_uid = ?')
          .bind(uid, targetUid).run();
        await logModeration(env, { actor: uid, target: targetUid, action: 'unmute' });
        return json({ ok: true, muted: false });
      }
      if (path === '/v1/chat/blocks' && req.method === 'GET') {
        const rows = await env.DB.prepare(
          'SELECT b.blocked_uid AS uid, p.nickname, b.created_at FROM user_blocks b '
          + 'LEFT JOIN profiles p ON p.uid = b.blocked_uid WHERE b.blocker_uid = ? '
          + 'ORDER BY b.created_at DESC LIMIT 200').bind(uid).all();
        return json({ ok: true, blocks: rows.results || [] });
      }
      if (path === '/v1/chat/mutes' && req.method === 'GET') {
        const rows = await env.DB.prepare(
          'SELECT pm.muted_uid AS uid, p.nickname, pm.expires_at, pm.created_at '
          + 'FROM personal_mutes pm LEFT JOIN profiles p ON p.uid = pm.muted_uid '
          + 'WHERE pm.muter_uid = ? AND (pm.expires_at IS NULL OR pm.expires_at > ?) '
          + 'ORDER BY pm.created_at DESC LIMIT 200').bind(uid, now()).all();
        return json({ ok: true, mutes: rows.results || [] });
      }

      if (path === '/v1/leaderboard/friends' && req.method === 'GET') {
        const rows = await env.DB.prepare(
          'SELECT p.*' + PROFILE_GUILD_COLS + 'FROM profiles p'
          + PROFILE_GUILD_JOIN + 'WHERE p.uid = ? OR p.uid IN '
          + '(SELECT friend_uid FROM friendships WHERE uid = ?) '
          + 'ORDER BY p.ranking_points DESC, p.uid ASC LIMIT 200')
          .bind(uid, uid).all();
        return json({ ok: true,
          leaderboard: (rows.results || []).map((r, i) =>
            ({ pos: i + 1, ...publicProfile(r) })) });
      }

      if (path === '/v1/auth/logout' && req.method === 'POST') {
        const token = (req.headers.get('authorization') || '').slice(7);
        await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
          .bind(await sha256Hex(token)).run();
        return json({ ok: true });
      }

      if (path === '/v1/users' && req.method === 'GET') {
        const q = cleanText(url.searchParams.get('search') || '', 32);
        const rows = q
          ? await env.DB.prepare(
              'SELECT p.*' + PROFILE_GUILD_COLS + 'FROM profiles p'
              + PROFILE_GUILD_JOIN
              + 'WHERE p.uid != ? AND p.nickname LIKE ? ORDER BY p.nickname LIMIT 50')
              .bind(uid, '%' + q.replace(/[%_]/g, '') + '%').all()
          : await env.DB.prepare(
              'SELECT p.*' + PROFILE_GUILD_COLS + 'FROM profiles p'
              + PROFILE_GUILD_JOIN
              + 'WHERE p.uid != ? ORDER BY p.updated_at DESC LIMIT 50')
              .bind(uid).all();
        return json({ ok: true, users: (rows.results || []).map(publicProfile) });
      }

      if (path === '/v1/friends/decline' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !validUid(body.from_uid)) return err(400, 'invalid');
        await env.DB.prepare(
          'DELETE FROM friend_requests WHERE from_uid = ? AND to_uid = ?')
          .bind(body.from_uid, uid).run();
        return json({ ok: true });
      }

      if (path === '/v1/friends/remove' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !validUid(body.friend_uid)) return err(400, 'invalid');
        await env.DB.batch([
          env.DB.prepare('DELETE FROM friendships WHERE uid = ? AND friend_uid = ?')
            .bind(uid, body.friend_uid),
          env.DB.prepare('DELETE FROM friendships WHERE uid = ? AND friend_uid = ?')
            .bind(body.friend_uid, uid)
        ]);
        return json({ ok: true });
      }

      return err(404, 'not_found');
    } catch (_) {
      return err(500, 'internal'); // tanpa rincian/secret di respons
    }
}

export default {
  async fetch(req, env, ctx) {
    const startedAt = Date.now();
    const res = await handleRequest(req, env);
    // Counter agregat dashboard: API /v1/* selain stats itu sendiri.
    // Tanpa identitas/alamat/isi; bucket 5 menit saja (public-stats.js).
    const path = new URL(req.url).pathname;
    if (path.startsWith('/v1/') && path !== '/v1/public/stats') {
      const recorded = recordRequestMetric(
        env, startedAt, res.status, Date.now() - startedAt);
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(recorded);
      else await recorded;
    }
    return res;
  }
};

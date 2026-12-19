'use strict';

/**
 * Agregat dashboard real-time root / + /status.
 *
 * Definisi jujur (bukan metrik platform yang tidak tersedia di D1):
 * - online_5m_avg (nama field lama): COUNT(DISTINCT uid) presence/sesi
 *   dengan heartbeat/aktivitas 60 detik terakhir, tanpa tunda.
 *   Bukan daftar siapa yang online.
 * - chat_last_1h/24h: COUNT(*) chat_messages semua kanal digabung sampai
 *   sekarang; isi/pengirim tidak pernah dibaca.
 * - requests/latensi/error: counter agregat per bucket 5 menit
 *   (public_stats_buckets) untuk permintaan API /v1/* selain endpoint
 *   stats ini sendiri. Latensi adalah histogram kasar waktu handler
 *   Worker (bin atas 10/25/50/100/200/400/800/1600/3200/6400 ms);
 *   p50/p95 = bin atas terkecil yang mencapai persentil itu.
 * - load_percent: PROKSI terdefinisi, bukan CPU: permintaan/menit
 *   5 menit berjalan (bucket kini + sisa bucket sebelumnya) dibagi
 *   kapasitas proksi FF22_PUBLIC_STATS_CAPACITY_RPM (bawaan 1000/menit)
 *   x 100, dijepit 0-100.
 * - uptime_percent_30d: null — belum ada monitor uptime eksternal,
 *   angka tidak dikarang.
 * - accounts_total + accounts (v2.49, permintaan eksplisit Kas):
 *   jumlah profil terbaca di D1 dan daftar maks 100 akun terbaru
 *   berisi HANYA nickname, uid, guild (nama/tag atau null), online
 *   boolean (heartbeat/sesi 60 detik terakhir), dan sejak v2.49.2
 *   jumlah cloud sync per akun (replay_count, maps_downloaded,
 *   backsound_owned — hitungan saja, bukan isi/id-nya). Tanpa IP,
 *   email, profile_id, public key, bio, atau isi chat.
 * - history.online: snapshot maksimum online_5m yang tercatat saat
 *   agregat dihitung dalam bucket itu; bucket yang belum pernah
 *   dihitung = null (celah), bukan 0 palsu.
 *
 * Privasi: agregat di atas + daftar akun terbatas sesuai permintaan
 * Kas (nickname/uid/guild/online saja); tanpa isi chat, IP, email,
 * profile_id, public key, parameter query, atau cookie. Cache 5 detik.
 */

export const LATENCY_BINS_MS = [10, 25, 50, 100, 200, 400, 800, 1600, 3200, 6400];
const BUCKET_MS = 5 * 60 * 1000;
const HISTORY_POINTS = 72;
const DEFAULT_CAPACITY_RPM = 1000;

export function capacityRpm(env) {
  const n = Number(env && env.FF22_PUBLIC_STATS_CAPACITY_RPM);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_CAPACITY_RPM;
  return Math.min(100000, Math.max(60, Math.round(n)));
}

export function loadPercent(rpm, capacity) {
  if (!Number.isFinite(rpm) || rpm <= 0) return 0;
  const pct = Math.min(100, (rpm / capacity) * 100);
  return Math.round(pct * 10) / 10;
}

function suppressed(n) {
  return Math.max(0, Math.round(Number(n) || 0));
}

export function percentileFromHist(counts, pct) {
  const total = counts.reduce((a, b) => a + (Number(b) || 0), 0);
  if (total < 1) return null;
  const need = Math.ceil((pct / 100) * total);
  let seen = 0;
  for (let i = 0; i < LATENCY_BINS_MS.length; i++) {
    seen += Number(counts[i]) || 0;
    if (seen >= need) return LATENCY_BINS_MS[i];
  }
  return LATENCY_BINS_MS[LATENCY_BINS_MS.length - 1];
}

function histOf(row) {
  if (!row) return LATENCY_BINS_MS.map(() => 0);
  return LATENCY_BINS_MS.map((_, i) => Number(row['lat_' + i] || 0));
}

function sumHist(rows) {
  const out = LATENCY_BINS_MS.map(() => 0);
  for (const row of rows) {
    const h = histOf(row);
    for (let i = 0; i < out.length; i++) out[i] += h[i];
  }
  return out;
}

/** Catat satu permintaan API ke bucket agregat; gagal = diabaikan. */
export async function recordRequestMetric(env, startedAtMs, status, durationMs) {
  try {
    const bucket = Math.floor(startedAtMs / BUCKET_MS) * BUCKET_MS;
    let bin = LATENCY_BINS_MS.findIndex((b) => durationMs <= b);
    if (bin < 0) bin = LATENCY_BINS_MS.length - 1;
    const col = 'lat_' + bin;
    await env.DB.prepare(
      `INSERT INTO public_stats_buckets(bucket_start, requests, errors, ${col}) `
      + 'VALUES(?,1,?,1) ON CONFLICT(bucket_start) DO UPDATE SET '
      + `requests = requests + 1, errors = errors + excluded.errors, ${col} = ${col} + 1`)
      .bind(bucket, status >= 500 ? 1 : 0).run();
  } catch (_) { /* metrik agregat tidak boleh menggagalkan permintaan */ }
}

export async function computePublicStats(env, nowMs = Date.now()) {
  // Real-time: sampai sekarang (generated_at presisi detik), cache 5 detik.
  const cutoff = Math.floor(nowMs / 1000) * 1000;
  // Bucket 5 menit berjalan adalah titik history terakhir.
  const lastBucket = Math.floor(cutoff / BUCKET_MS) * BUCKET_MS;
  const historyStart = lastBucket - (HISTORY_POINTS - 1) * BUCKET_MS;
  const capacity = capacityRpm(env);
  let failures = 0;
  let groups = 0;

  let online = null;
  groups++;
  try {
    const row = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM ('
      + 'SELECT uid FROM presence WHERE updated_at > ? '
      + 'UNION SELECT uid FROM sessions '
      + 'WHERE last_seen_at > ? AND expires_at > ?)')
      .bind(cutoff - 60000, cutoff - 60000, cutoff).first();
    const rawOnline = Number(row && row.n || 0);
    online = suppressed(rawOnline);
    // Snapshot untuk history bucket berjalan (maksimum, tanpa identitas).
    const snapBucket = lastBucket;
    try {
      await env.DB.prepare(
        'INSERT INTO public_stats_buckets(bucket_start, online_snapshot) VALUES(?,?) '
        + 'ON CONFLICT(bucket_start) DO UPDATE SET '
        + 'online_snapshot = MAX(online_snapshot, excluded.online_snapshot)')
        .bind(snapBucket, rawOnline).run();
      await env.DB.prepare('DELETE FROM public_stats_buckets WHERE bucket_start < ?')
        .bind(nowMs - 31 * 24 * 60 * 60 * 1000).run();
    } catch (_) { /* snapshot/retensi gagal tidak menggagalkan agregat */ }
  } catch (_) { failures++; }

  let chat1h = null;
  let chat24h = null;
  let chatByBucket = new Map();
  groups++;
  try {
    const row = await env.DB.prepare(
      'SELECT SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS h1, '
      + 'COUNT(*) AS h24 FROM chat_messages WHERE created_at >= ? AND created_at <= ?')
      .bind(cutoff - 60 * 60 * 1000, cutoff - 24 * 60 * 60 * 1000, cutoff).first();
    chat1h = suppressed(row && row.h1);
    chat24h = suppressed(row && row.h24);
    const rows = await env.DB.prepare(
      'SELECT (created_at / 300000) * 300000 AS bucket, COUNT(*) AS n '
      + 'FROM chat_messages WHERE created_at >= ? AND created_at < ? GROUP BY bucket')
      .bind(historyStart, cutoff).all();
    for (const r of rows.results || []) chatByBucket.set(Number(r.bucket), Number(r.n));
  } catch (_) { failures++; }

  let buckets = [];
  groups++;
  try {
    const rows = await env.DB.prepare(
      'SELECT * FROM public_stats_buckets WHERE bucket_start >= ? AND bucket_start <= ? '
      + 'ORDER BY bucket_start ASC')
      .bind(historyStart, lastBucket).all();
    buckets = rows.results || [];
  } catch (_) { failures++; }

  // Akun terdaftar (Kas): total profil + maks 100 terbaru dengan
  // guild-nya. Bila tabel guild belum termigrasi, daftar tetap tampil
  // dengan guild null (bukan menggagalkan seluruh dashboard).
  let accountsTotal = null;
  let accounts = [];
  groups++;
  try {
    const onlineExpr = '(EXISTS (SELECT 1 FROM presence pr WHERE pr.uid = p.uid '
      + 'AND pr.updated_at > ?) OR EXISTS (SELECT 1 FROM sessions s '
      + 'WHERE s.uid = p.uid AND s.last_seen_at > ? AND s.expires_at > ?)) '
      + 'AS online ';
    // Jumlah cloud sync per akun (v2.49.2): subquery hitungan saja.
    const cloudExpr = '(SELECT COUNT(*) FROM account_replays ar '
      + 'WHERE ar.uid = p.uid) AS replay_count, '
      + '(SELECT COUNT(*) FROM account_maps am '
      + 'WHERE am.uid = p.uid AND am.downloaded = 1) AS maps_downloaded, '
      + '(SELECT COUNT(*) FROM account_backsound ab '
      + 'WHERE ab.uid = p.uid AND ab.owned = 1) AS backsound_owned, ';
    const zeroCloud = '0 AS replay_count, 0 AS maps_downloaded, '
      + '0 AS backsound_owned, ';
    let rows;
    try {
      rows = await env.DB.prepare(
        'SELECT p.uid, p.nickname, g.name AS guild_name, g.tag AS guild_tag, '
        + cloudExpr + onlineExpr
        + 'FROM profiles p LEFT JOIN guild_members gm ON gm.uid = p.uid '
        + 'LEFT JOIN guilds g ON g.id = gm.guild_id '
        + 'ORDER BY p.created_at DESC, p.updated_at DESC, p.uid DESC LIMIT 100')
        .bind(cutoff - 60000, cutoff - 60000, cutoff).all();
    } catch (_) {
      // Tabel cloud/guild belum termigrasi: daftar tetap tampil,
      // hitungan 0 dan guild null, bukan menggagalkan dashboard.
      try {
        rows = await env.DB.prepare(
          'SELECT p.uid, p.nickname, g.name AS guild_name, g.tag AS guild_tag, '
          + zeroCloud + onlineExpr
          + 'FROM profiles p LEFT JOIN guild_members gm ON gm.uid = p.uid '
          + 'LEFT JOIN guilds g ON g.id = gm.guild_id '
          + 'ORDER BY p.created_at DESC, p.updated_at DESC, p.uid DESC LIMIT 100')
          .bind(cutoff - 60000, cutoff - 60000, cutoff).all();
      } catch (_) {
        rows = await env.DB.prepare(
          'SELECT p.uid, p.nickname, NULL AS guild_name, NULL AS guild_tag, '
          + zeroCloud + onlineExpr
          + 'FROM profiles p '
          + 'ORDER BY p.created_at DESC, p.updated_at DESC, p.uid DESC LIMIT 100')
          .bind(cutoff - 60000, cutoff - 60000, cutoff).all();
      }
    }
    const total = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM profiles').first();
    accountsTotal = suppressed(total && total.n);
    accounts = (rows.results || []).map((r) => ({
      nickname: r.nickname || '',
      uid: Number(r.uid),
      guild: r.guild_name
        ? { name: r.guild_name, tag: r.guild_tag || '' } : null,
      guild_name: r.guild_name || null,
      guild_tag: r.guild_name ? (r.guild_tag || '') : null,
      online: !!Number(r.online),
      replay_count: suppressed(r.replay_count),
      maps_downloaded: suppressed(r.maps_downloaded),
      backsound_owned: suppressed(r.backsound_owned)
    }));
  } catch (_) { failures++; }

  if (failures >= groups) throw new Error('unavailable');

  const byBucket = new Map(buckets.map((r) => [Number(r.bucket_start), r]));
  const lastRow = byBucket.get(lastBucket) || null;
  const prevRow = byBucket.get(lastBucket - BUCKET_MS) || null;
  // 5 menit berjalan: bucket kini penuh + bagian bucket sebelumnya yang
  // masih masuk jendela, supaya beban bergerak sebelum bucket selesai.
  const elapsedFrac = Math.min(1, Math.max(0, (cutoff - lastBucket) / BUCKET_MS));
  const weightedRequests = Number(lastRow && lastRow.requests || 0)
    + Number(prevRow && prevRow.requests || 0) * (1 - elapsedFrac);
  const rpmRaw = weightedRequests / 5;
  const rpm = Math.round(rpmRaw * 10) / 10;
  const load = loadPercent(rpmRaw, capacity);
  const hist = sumHist([prevRow, lastRow].filter(Boolean));
  const latencyP50 = percentileFromHist(hist, 50);
  const latencyP95 = percentileFromHist(hist, 95);

  const hourRows = buckets.filter(
    (r) => Number(r.bucket_start) > lastBucket - 60 * 60 * 1000);
  const hourRequests = hourRows.reduce((a, r) => a + Number(r.requests || 0), 0);
  const hourErrors = hourRows.reduce((a, r) => a + Number(r.errors || 0), 0);
  const errorRate = hourRequests < 1
    ? null
    : Math.round((hourErrors / hourRequests) * 1000) / 10;

  const history = [];
  for (let i = 0; i < HISTORY_POINTS; i++) {
    const t = historyStart + i * BUCKET_MS;
    const row = byBucket.get(t) || null;
    const req = Number(row && row.requests || 0);
    history.push({
      t: new Date(t).toISOString(),
      online: row ? suppressed(row.online_snapshot) : null,
      chat_count: suppressed(chatByBucket.get(t) || 0),
      load_percent: t === lastBucket
        ? load
        : (req > 0 ? loadPercent(req / 5, capacity) : null),
      latency_p95_ms: percentileFromHist(histOf(row), 95)
    });
  }

  const degraded = failures > 0
    || (errorRate !== null && errorRate >= 5)
    || (latencyP95 !== null && latencyP95 >= 2000);

  return {
    schema_version: 1,
    generated_at: new Date(cutoff).toISOString(),
    status: degraded ? 'degraded' : 'operational',
    online_5m_avg: online,
    chat_last_1h: chat1h,
    chat_last_24h: chat24h,
    load_percent: load,
    latency_p50_ms: latencyP50,
    latency_p95_ms: latencyP95,
    error_rate_percent_1h: errorRate,
    requests_per_minute_5m_avg: rpm,
    uptime_percent_30d: null,
    accounts_total: accountsTotal,
    accounts,
    history
  };
}

const STATS_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'public, max-age=5, s-maxage=5, stale-while-revalidate=10',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer'
};

// Cache in-isolate maks 5 detik per env; cache edge dari header di atas
// adalah pertahanan utama. WeakMap supaya env uji yang berbeda tidak
// pernah menerima agregat env lain.
const cacheByEnv = new WeakMap();

async function etagOf(body) {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(body));
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  return '"' + hex.slice(0, 32) + '"';
}

export async function handlePublicStats(req, env) {
  const url = new URL(req.url);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: { ...STATS_HEADERS, 'cache-control': 'no-store', allow: 'GET, HEAD' }
    });
  }
  if (url.search) {
    return new Response(JSON.stringify({ error: 'invalid' }), {
      status: 400,
      headers: { ...STATS_HEADERS, 'cache-control': 'no-store' }
    });
  }
  let entry = cacheByEnv.get(env);
  if (!entry || Date.now() - entry.at >= 5000) {
    let stats;
    try {
      stats = await computePublicStats(env);
    } catch (_) {
      return new Response(JSON.stringify({ error: 'unavailable' }), {
        status: 503,
        headers: { ...STATS_HEADERS, 'cache-control': 'no-store' }
      });
    }
    const body = JSON.stringify(stats);
    entry = { at: Date.now(), body, etag: await etagOf(body) };
    cacheByEnv.set(env, entry);
  }
  const headers = { ...STATS_HEADERS, etag: entry.etag };
  if (req.headers.get('if-none-match') === entry.etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(req.method === 'HEAD' ? null : entry.body,
    { status: 200, headers });
}

// Dashboard publik FF22LAN — angka agregat + akun terdaftar (v2.49,
// permintaan Kas: nama, ID, guild, status online; maks 100 terbaru;
// v2.49.2: + jumlah cloud sync per akun — replay/map/backsound).
// Kontrak: ../CONTRACT.md. Klien memvalidasi daftar-izin dan membuang
// semua field tak dikenal sebelum apa pun ditampilkan.

export const STATS_ENDPOINT = "/v1/public/stats";
export const SUPPRESSION_THRESHOLD = 0;
export const MAX_HISTORY_POINTS = 72;

const STATUSES = ["operational", "degraded", "maintenance", "down"];
const STATUS_LABELS = {
  operational: "Server beroperasi normal",
  degraded: "Server terganggu sebagian",
  maintenance: "Server dalam pemeliharaan",
  down: "Server tidak tersedia",
  unknown: "Status tidak diketahui",
};

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// Hitungan agregat real-time (termasuk 0); tanpa identitas/isi chat.
function suppressedCount(value, max) {
  const n = finiteNumber(value);
  if (n === null || n < 0) return null;
  return Math.min(Math.round(n), max);
}

function roundedTo(value, step, min, max) {
  const n = finiteNumber(value);
  if (n === null || n < min || n > max) return null;
  return Math.round(n / step) * step;
}

function percentOneDecimal(value) {
  const n = finiteNumber(value);
  if (n === null || n < 0 || n > 100) return null;
  return Math.round(n * 10) / 10;
}

function requestsPerMinute(value) {
  const n = finiteNumber(value);
  if (n === null || n < 0) return null;
  return Math.min(Math.round(n * 10) / 10, 1_000_000);
}

function sanitizePoint(raw) {
  if (!isPlainObject(raw)) return null;
  const t = typeof raw.t === "string" ? Date.parse(raw.t) : NaN;
  if (!Number.isFinite(t)) return null;
  return {
    t: new Date(t).toISOString(),
    online: suppressedCount(raw.online, 1_000_000),
    chat_count: suppressedCount(raw.chat_count, 1_000_000),
    load_percent: roundedTo(raw.load_percent, 1, 0, 100),
    latency_p95_ms: roundedTo(raw.latency_p95_ms, 1, 0, 60_000),
  };
}

export const MAX_ACCOUNTS = 100;

function cleanLabel(value, max) {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return text || null;
}

// Satu akun dashboard: HANYA nickname, uid, guild, online, dan
// jumlah cloud sync (replay_count/maps_downloaded/backsound_owned).
// Field lain apa pun selalu dibuang di sini.
function sanitizeAccount(raw) {
  if (!isPlainObject(raw)) return null;
  const uid = finiteNumber(raw.uid);
  if (uid === null || !Number.isSafeInteger(uid)
      || uid < 10000000 || uid > 999999999) return null;
  const guildName = cleanLabel(
    raw.guild_name ?? (isPlainObject(raw.guild) ? raw.guild.name : null), 64);
  const guildTag = guildName
    ? (cleanLabel(
        raw.guild_tag ?? (isPlainObject(raw.guild) ? raw.guild.tag : null), 16) || "")
    : null;
  return {
    nickname: cleanLabel(raw.nickname, 64) || "",
    uid,
    guild: guildName ? { name: guildName, tag: guildTag } : null,
    guild_name: guildName,
    guild_tag: guildTag,
    online: raw.online === true,
    replay_count: suppressedCount(raw.replay_count, 100_000) ?? 0,
    maps_downloaded: suppressedCount(raw.maps_downloaded, 100_000) ?? 0,
    backsound_owned: suppressedCount(raw.backsound_owned, 100_000) ?? 0,
  };
}

// Mengembalikan objek baru berisi HANYA field kontrak, atau null bila
// respons tidak layak dipercaya sama sekali.
export function sanitizeStats(raw) {
  if (!isPlainObject(raw) || raw.schema_version !== 1) return null;
  const generated = typeof raw.generated_at === "string"
    ? Date.parse(raw.generated_at)
    : NaN;
  if (!Number.isFinite(generated)) return null;

  const byTime = new Map();
  if (Array.isArray(raw.history)) {
    for (const item of raw.history) {
      const point = sanitizePoint(item);
      if (point) byTime.set(point.t, point);
    }
  }
  const history = [...byTime.values()]
    .sort((a, b) => a.t.localeCompare(b.t))
    .slice(-MAX_HISTORY_POINTS);

  return {
    schema_version: 1,
    generated_at: new Date(generated).toISOString(),
    status: STATUSES.includes(raw.status) ? raw.status : "unknown",
    online_5m_avg: suppressedCount(raw.online_5m_avg, 1_000_000),
    chat_last_1h: suppressedCount(raw.chat_last_1h, 10_000_000),
    chat_last_24h: suppressedCount(raw.chat_last_24h, 100_000_000),
    load_percent: roundedTo(raw.load_percent, 1, 0, 100),
    latency_p50_ms: roundedTo(raw.latency_p50_ms, 1, 0, 60_000),
    latency_p95_ms: roundedTo(raw.latency_p95_ms, 1, 0, 60_000),
    error_rate_percent_1h: percentOneDecimal(raw.error_rate_percent_1h),
    requests_per_minute_5m_avg: requestsPerMinute(raw.requests_per_minute_5m_avg),
    uptime_percent_30d: percentOneDecimal(raw.uptime_percent_30d),
    accounts_total: suppressedCount(raw.accounts_total, 100_000_000),
    accounts: Array.isArray(raw.accounts)
      ? raw.accounts.map(sanitizeAccount).filter(Boolean).slice(0, MAX_ACCOUNTS)
      : [],
    history,
  };
}

// Data contoh deterministik, hanya untuk pratinjau ?demo=1 dan selalu
// berlabel jelas. Tidak pernah dipakai sebagai pengganti data nyata.
export function demoStats(now = new Date()) {
  const bucketMs = 5 * 60 * 1000;
  const end = Math.floor(now.getTime() / bucketMs) * bucketMs;
  const history = [];
  for (let i = MAX_HISTORY_POINTS - 1; i >= 0; i -= 1) {
    const idx = MAX_HISTORY_POINTS - 1 - i;
    const wave = Math.sin(idx / 7) * 0.5 + Math.sin(idx / 17) * 0.5;
    const gap = idx % 23 === 11; // contoh celah supresi/kosong
    history.push({
      t: new Date(end - i * bucketMs).toISOString(),
      online: gap ? null : Math.round(120 + wave * 55),
      chat_count: gap ? null : Math.round(34 + wave * 18),
      load_percent: Math.round((38 + wave * 16) / 5) * 5,
      latency_p95_ms: gap ? null : Math.round((230 + wave * 70) / 10) * 10,
    });
  }
  const generated = new Date(Math.floor(now.getTime() / 60000) * 60000);
  return sanitizeStats({
    schema_version: 1,
    generated_at: generated.toISOString(),
    status: "operational",
    online_5m_avg: 128,
    chat_last_1h: 342,
    chat_last_24h: 5210,
    load_percent: 35,
    latency_p50_ms: 80,
    latency_p95_ms: 240,
    error_rate_percent_1h: 0.2,
    requests_per_minute_5m_avg: 460,
    uptime_percent_30d: 99.9,
    accounts_total: 3,
    accounts: [
      { nickname: "ContohSatu", uid: 12345678,
        guild: { name: "Guild Contoh", tag: "CTH" },
        guild_name: "Guild Contoh", guild_tag: "CTH", online: true,
        replay_count: 12, maps_downloaded: 5, backsound_owned: 3 },
      { nickname: "ContohDua", uid: 12345679, guild: null,
        guild_name: null, guild_tag: null, online: false,
        replay_count: 0, maps_downloaded: 1, backsound_owned: 0 },
      { nickname: "ContohTiga", uid: 12345680,
        guild: { name: "Guild Contoh", tag: "CTH" },
        guild_name: "Guild Contoh", guild_tag: "CTH", online: true,
        replay_count: 4, maps_downloaded: 5, backsound_owned: 2 },
    ],
    history,
  });
}

/* ---------- Tampilan (hanya berjalan di peramban) ---------- */

const numberFmt = new Intl.NumberFormat("id-ID");
const timeFmt = new Intl.DateTimeFormat("id-ID", {
  hour: "2-digit", minute: "2-digit",
});
const dateTimeFmt = new Intl.DateTimeFormat("id-ID", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});

function fmtCount(value) {
  return value === null ? "—" : numberFmt.format(value);
}

function fmtPercent(value) {
  return value === null
    ? "—"
    : `${value.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(name, attrs = {}, text = null) {
  const el = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  if (text !== null) el.textContent = text;
  return el;
}

// Grafik ringan tanpa pustaka: garis (dengan celah untuk null) atau batang.
function renderChart(container, points, { kind, lineClass, areaClass }) {
  const width = 720;
  const height = 180;
  const pad = { left: 52, right: 12, top: 14, bottom: 30 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const baseline = pad.top + innerH;

  const svg = svgEl("svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": "Grafik agregat 6 jam terakhir; data yang sama tersedia pada tabel di bawah.",
  });

  const values = points.map((p) => p.value);
  const present = values.filter((v) => v !== null);
  if (points.length === 0 || present.length === 0) {
    svg.append(svgEl("text", { x: width / 2, y: height / 2, "text-anchor": "middle", class: "empty" },
      "Belum ada data yang cukup untuk ditampilkan."));
    container.replaceChildren(svg);
    return;
  }

  const max = Math.max(...present) * 1.15 || 1;
  const x = (i) => pad.left + (points.length === 1 ? innerW / 2 : (i / (points.length - 1)) * innerW);
  const y = (v) => baseline - (v / max) * innerH;

  for (const frac of [0, 0.5, 1]) {
    const gy = baseline - frac * innerH;
    svg.append(svgEl("line", {
      x1: pad.left, x2: width - pad.right, y1: gy, y2: gy,
      class: frac === 0 ? "axis" : "gridline",
    }));
    svg.append(svgEl("text", { x: pad.left - 8, y: gy + 4, "text-anchor": "end" },
      numberFmt.format(Math.round(max * frac))));
  }

  const labelIdx = [0, Math.floor((points.length - 1) / 2), points.length - 1];
  for (const i of new Set(labelIdx)) {
    svg.append(svgEl("text", { x: x(i), y: height - 8, "text-anchor": "middle" },
      timeFmt.format(new Date(points[i].t))));
  }

  if (kind === "bar") {
    const slot = innerW / points.length;
    const barW = Math.max(2, slot * 0.7);
    points.forEach((p, i) => {
      if (p.value === null) return;
      const rect = svgEl("rect", {
        x: x(i) - barW / 2, y: y(p.value), width: barW,
        height: Math.max(1, baseline - y(p.value)), class: lineClass,
      });
      rect.append(svgEl("title", {},
        `${timeFmt.format(new Date(p.t))} — ${numberFmt.format(p.value)}`));
      svg.append(rect);
    });
  } else {
    // Pecah garis pada null: celah berarti disembunyikan/kosong, bukan nol.
    let segment = [];
    const flush = () => {
      if (segment.length >= 2) {
        const line = segment.map(([px, py]) => `${px},${py}`).join(" ");
        if (areaClass) {
          svg.append(svgEl("polygon", {
            points: `${segment[0][0]},${baseline} ${line} ${segment.at(-1)[0]},${baseline}`,
            class: areaClass,
          }));
        }
        svg.append(svgEl("polyline", { points: line, class: lineClass }));
      }
      segment = [];
    };
    points.forEach((p, i) => {
      if (p.value === null) flush();
      else segment.push([x(i).toFixed(1), y(p.value).toFixed(1)]);
    });
    flush();
    points.forEach((p, i) => {
      if (p.value === null) return;
      const dot = svgEl("circle", { cx: x(i), cy: y(p.value), r: 2.5, class: lineClass });
      dot.append(svgEl("title", {},
        `${timeFmt.format(new Date(p.t))} — ${numberFmt.format(p.value)}`));
      svg.append(dot);
    });
  }

  container.replaceChildren(svg);
}

function setText(id, text) {
  document.getElementById(id).textContent = text;
}

function render(stats) {
  setText("status-heading", STATUS_LABELS[stats.status]);
  document.getElementById("status-dot").className = `dot dot-${stats.status}`;

  const generated = new Date(stats.generated_at);
  const ageMs = Date.now() - generated.getTime();
  const stale = ageMs > 15 * 1000 || ageMs < -15 * 1000;
  document.getElementById("stale-badge").hidden = !stale;
  setText("status-detail",
    `Agregat dibuat ${dateTimeFmt.format(generated)} (waktu setempat).`);
  setText("updated-at",
    `Terakhir dimuat ${timeFmt.format(new Date())} waktu setempat.`);

  setText("kpi-online", fmtCount(stats.online_5m_avg));
  setText("kpi-chat-1h", fmtCount(stats.chat_last_1h));
  setText("kpi-chat-24h", fmtCount(stats.chat_last_24h));
  setText("kpi-load", stats.load_percent === null ? "—" : `${stats.load_percent}%`);
  setText("kpi-latency",
    stats.latency_p50_ms === null && stats.latency_p95_ms === null
      ? "—"
      : `${fmtCount(stats.latency_p50_ms)} / ${fmtCount(stats.latency_p95_ms)} ms`);
  setText("kpi-requests", fmtCount(stats.requests_per_minute_5m_avg));
  setText("kpi-errors", fmtPercent(stats.error_rate_percent_1h));
  setText("kpi-uptime", fmtPercent(stats.uptime_percent_30d));

  const load = stats.load_percent ?? 0;
  const fill = document.getElementById("load-fill");
  fill.style.width = `${load}%`;
  fill.className = "meter-fill"
    + (load >= 90 ? " load-critical" : load >= 70 ? " load-high" : "");
  document.getElementById("load-meter").setAttribute("aria-valuenow", String(load));

  const series = (field) => stats.history.map((p) => ({ t: p.t, value: p[field] }));
  renderChart(document.getElementById("chart-online"), series("online"),
    { kind: "line", lineClass: "line-online", areaClass: "area-online" });
  renderChart(document.getElementById("chart-chat"), series("chat_count"),
    { kind: "bar", lineClass: "bar-chat" });
  renderChart(document.getElementById("chart-latency"), series("latency_p95_ms"),
    { kind: "line", lineClass: "line-latency" });

  setText("accounts-summary", stats.accounts_total === null
    ? "Jumlah akun terdaftar belum tersedia."
    : `${numberFmt.format(stats.accounts_total)} akun sudah masuk database`
      + (stats.accounts.length < stats.accounts_total
        ? ` — menampilkan ${numberFmt.format(stats.accounts.length)} terbaru.`
        : "."));
  const accountsBody = document.getElementById("accounts-table");
  if (stats.accounts.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.textContent = "Belum ada akun terdaftar.";
    tr.append(td);
    accountsBody.replaceChildren(tr);
  } else {
    accountsBody.replaceChildren(...stats.accounts.map((account) => {
      const tr = document.createElement("tr");
      const name = document.createElement("td");
      name.textContent = account.nickname || "—";
      const id = document.createElement("td");
      id.textContent = String(account.uid);
      const guild = document.createElement("td");
      guild.textContent = account.guild
        ? account.guild.name
          + (account.guild.tag ? ` [${account.guild.tag}]` : "")
        : "—";
      const status = document.createElement("td");
      const pill = document.createElement("span");
      pill.className = "online-pill" + (account.online ? " is-online" : "");
      pill.textContent = account.online ? "Online" : "Offline";
      status.append(pill);
      const cloud = document.createElement("td");
      cloud.textContent = `Replay ${numberFmt.format(account.replay_count)}`
        + ` · Map ${numberFmt.format(account.maps_downloaded)}`
        + ` · Suara ${numberFmt.format(account.backsound_owned)}`;
      tr.append(name, id, guild, cloud, status);
      return tr;
    }));
  }

  const tbody = document.getElementById("history-table");
  const rows = stats.history.slice(-12).map((p) => {
    const tr = document.createElement("tr");
    const cells = [
      timeFmt.format(new Date(p.t)),
      fmtCount(p.online),
      fmtCount(p.chat_count),
      p.load_percent === null ? "—" : `${p.load_percent}%`,
      p.latency_p95_ms === null ? "—" : `${numberFmt.format(p.latency_p95_ms)} ms`,
    ];
    for (const text of cells) {
      const td = document.createElement("td");
      td.textContent = text;
      tr.append(td);
    }
    return tr;
  });
  tbody.replaceChildren(...rows);
}

async function fetchStats() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(STATS_ENDPOINT, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const stats = sanitizeStats(await res.json());
    if (!stats) throw new Error("respons tidak sesuai kontrak");
    return stats;
  } finally {
    clearTimeout(timer);
  }
}

function init() {
  const demo = new URLSearchParams(location.search).get("demo") === "1";
  const refreshBtn = document.getElementById("refresh");
  const errorBanner = document.getElementById("error-banner");
  let hasGoodData = false;
  let lastAttempt = 0;

  if (demo) document.getElementById("demo-banner").hidden = false;

  async function load() {
    lastAttempt = Date.now();
    refreshBtn.disabled = true;
    try {
      const stats = demo ? demoStats() : await fetchStats();
      render(stats);
      hasGoodData = true;
      errorBanner.hidden = true;
    } catch {
      errorBanner.textContent = hasGoodData
        ? "Gagal memuat data terbaru; angka di bawah adalah data baik terakhir."
        : "Data status belum tersedia. Coba muat ulang sebentar lagi.";
      errorBanner.hidden = false;
      if (hasGoodData) document.getElementById("stale-badge").hidden = false;
      if (!hasGoodData) {
        setText("status-heading", STATUS_LABELS.unknown);
        setText("status-detail", "Belum ada agregat yang berhasil dimuat.");
      }
    } finally {
      refreshBtn.disabled = false;
    }
  }

  refreshBtn.addEventListener("click", load);
  setInterval(() => {
    if (!document.hidden) load();
  }, 5_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - lastAttempt >= 5_000) load();
  });
  load();
}

if (typeof document !== "undefined") init();

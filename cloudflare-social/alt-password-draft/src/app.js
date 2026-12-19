// FF22LAN social API — framework-free, runs on Cloudflare Workers and Node >= 19.
//
// Security model (see README "Keamanan"):
// - Passwords: PBKDF2-SHA256 100k, per-user salt. Session secret never stored
//   (only SHA-256); raw token returned once at login.
// - Every authenticated request is SIGNED by default:
//     X-Session-Id, X-Timestamp (ms), X-Nonce, X-Signature (base64url)
//   over "METHOD\nPATH?QUERY\nTIMESTAMP\nNONCE\nSHA256(body)".
//   Signature = Ed25519 with the device private key (registered public key;
//   private key never leaves the device) or, if no device key, HMAC-SHA256
//   keyed by SHA-256(session_secret). Bearer-only auth only when
//   env.REQUIRE_SIGNATURE === "0" (dev convenience, not for production).
// - Anti-replay: timestamp window ±5 min + single-use nonce per session.
// - Rate limits per IP (auth) and per user (read/write/chat).
// - Profiles are signed by the server Ed25519 key when configured
//   (PROFILE_SIGNING_PRIVATE_KEY secret; public key at /v1/meta/signing-key).
import {
  now, uuid, sha256Hex, hashPassword, verifyPassword, newToken,
  canonicalRequest, hmacVerifyB64url, ed25519Verify, ed25519SignPkcs8,
  timingSafeEqual, unb64url,
} from "./crypto.js";

const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const SIG_WINDOW_MS = 5 * 60 * 1000;
const ONLINE_MS = 5 * 60 * 1000;
const MAX_BODY = 16 * 1024;
const MAX_MANIFEST_BODY = 256 * 1024;
// Well-formed but never-matching hash so login timing does not reveal
// whether a username exists.
const DUMMY_HASH = "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

const LIMITS = { // [max hits, window ms]
  auth: [10, 10 * 60 * 1000],
  read: [300, 60 * 1000],
  write: [60, 60 * 1000],
  chat: [30, 60 * 1000],
  admin: [20, 10 * 60 * 1000],
};

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const bad = (msg) => new HttpError(400, "validation", msg);
const unauthorized = () => new HttpError(401, "unauthorized", "autentikasi gagal");
const notFound = (what = "tidak ditemukan") => new HttpError(404, "not_found", what);
const conflict = (msg) => new HttpError(409, "conflict", msg);
const forbidden = (msg) => new HttpError(403, "forbidden", msg);

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,24}$/;
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function reqString(obj, field, { min = 0, max, required = false, pattern = null, allowNewline = false }) {
  const v = obj?.[field];
  if (v === undefined || v === null) {
    if (required) throw bad(`${field} wajib diisi`);
    return undefined;
  }
  if (typeof v !== "string") throw bad(`${field} harus string`);
  const s = v.trim();
  if (s.length < min || s.length > max) throw bad(`${field} harus ${min}-${max} karakter`);
  if (CONTROL_RE.test(s) || (!allowNewline && /[\r\n]/.test(s))) throw bad(`${field} mengandung karakter tidak valid`);
  if (pattern && !pattern.test(s)) throw bad(`${field} format tidak valid`);
  return s;
}
function reqInt(obj, field, { min = 0, max, required = false }) {
  const v = obj?.[field];
  if (v === undefined || v === null) {
    if (required) throw bad(`${field} wajib diisi`);
    return undefined;
  }
  if (!Number.isInteger(v) || v < min || v > max) throw bad(`${field} harus bilangan bulat ${min}-${max}`);
  return v;
}
function rejectUnknown(obj, allowed) {
  for (const k of Object.keys(obj ?? {}))
    if (!allowed.includes(k)) throw bad(`field tidak dikenal: ${k}`);
}
function validHttpsUrl(s, field) {
  if (!s) return "";
  let u;
  try { u = new URL(s); } catch { throw bad(`${field} bukan URL valid`); }
  if (u.protocol !== "https:") throw bad(`${field} harus https`);
  return s;
}
function validDeviceKey(s) {
  if (s === undefined || s === "") return "";
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(s)) throw bad("device_public_key tidak valid");
  try { if (unb64url(s).length !== 32) throw bad("device_public_key tidak valid"); }
  catch (e) { if (e instanceof HttpError) throw e; throw bad("device_public_key tidak valid"); }
  return s;
}
const pair = (a, b) => (a < b ? [a, b] : [b, a]);
const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16)));

export function createApp({ store, env = {} }) {
  const requireSignature = env.REQUIRE_SIGNATURE !== "0";
  const allowedOrigins = String(env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

  function respond(status, body, extraHeaders = {}) {
    return new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "cache-control": "no-store",
        ...extraHeaders,
      },
    });
  }
  const ok = (body, status = 200, headers) => respond(status, { ok: true, ...body }, headers);

  async function rateLimit(kind, key) {
    const [max, windowMs] = LIMITS[kind];
    const count = await store.hitRateLimit(`${kind}:${key}`, windowMs, now());
    if (count > max) throw new HttpError(429, "rate_limited", "terlalu banyak permintaan, coba lagi nanti");
  }
  const clientIp = (req) =>
    req.headers.get("cf-connecting-ip") ||
    (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() ||
    "unknown";

  const publicProfile = (u, { self = false } = {}) => ({
    id: u.id,
    username: u.username,
    display_name: u.display_name || u.username,
    bio: u.bio ?? "",
    avatar_url: u.avatar_url ?? "",
    online: now() - (u.last_seen_at ?? 0) < ONLINE_MS,
    created_at: u.created_at,
    ...(self ? { last_seen_at: u.last_seen_at ?? 0, has_device_key: Boolean(u.device_public_key) } : {}),
  });

  async function signedProfile(u, opts) {
    const profile = publicProfile(u, opts);
    let signature = null;
    if (env.PROFILE_SIGNING_PRIVATE_KEY) {
      const issuedAt = now();
      const payload = JSON.stringify({ profile, issued_at: issuedAt });
      signature = {
        alg: "Ed25519",
        issued_at: issuedAt,
        public_key: env.PROFILE_SIGNING_PUBLIC_KEY ?? null,
        value: await ed25519SignPkcs8(env.PROFILE_SIGNING_PRIVATE_KEY, payload),
        payload,
      };
    }
    return { profile, signature };
  }

  async function issueSession(user) {
    const secret = newToken();
    const ts = now();
    const session = {
      token_hash: await sha256Hex(secret),
      session_id: uuid(),
      signing_key: await sha256Hex(`ff22lan-sign:${secret}`), // HMAC key (see README caveat)
      user_id: user.id,
      created_at: ts,
      expires_at: ts + SESSION_TTL_MS,
    };
    await store.createSession(session);
    return {
      session_id: session.session_id,
      session_secret: secret, // shown once; store on device only, never log
      expires_at: session.expires_at,
      auth_mode: user.device_public_key ? "ed25519" : "hmac",
    };
  }

  async function authenticate(req, url, rawBody) {
    const sessionId = req.headers.get("x-session-id");
    if (sessionId) {
      const session = await store.getSessionById(sessionId);
      if (!session || session.expires_at < now()) throw unauthorized();
      const user = await store.getUserById(session.user_id);
      if (!user) throw unauthorized();
      const timestamp = Number(req.headers.get("x-timestamp"));
      const nonce = req.headers.get("x-nonce") ?? "";
      const signature = req.headers.get("x-signature") ?? "";
      if (!Number.isInteger(timestamp) || Math.abs(now() - timestamp) > SIG_WINDOW_MS)
        throw new HttpError(401, "stale_timestamp", "timestamp di luar jendela yang diizinkan");
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) throw unauthorized();
      const canonical = canonicalRequest({
        method: req.method,
        path: url.pathname + url.search,
        timestamp, nonce,
        bodyHash: await sha256Hex(rawBody),
      });
      const valid = user.device_public_key
        ? await ed25519Verify(user.device_public_key, canonical, signature)
        : await hmacVerifyB64url(hexToBytes(session.signing_key), canonical, signature);
      if (!valid) throw unauthorized();
      // Claim nonce only after signature is proven, so attackers cannot burn nonces.
      const fresh = await store.claimNonce(sessionId, nonce, now() + SIG_WINDOW_MS * 2, now());
      if (!fresh) throw new HttpError(401, "replay", "nonce sudah dipakai (replay ditolak)");
      await store.touchSeen(user.id, now());
      return { user, session };
    }
    const auth = req.headers.get("authorization") ?? "";
    if (!requireSignature && auth.startsWith("Bearer ")) {
      const session = await store.getSession(await sha256Hex(auth.slice(7)));
      if (!session || session.expires_at < now()) throw unauthorized();
      const user = await store.getUserById(session.user_id);
      if (!user) throw unauthorized();
      await store.touchSeen(user.id, now());
      return { user, session };
    }
    throw unauthorized();
  }

  function parseBody(rawBody, req) {
    if (!rawBody) return {};
    const ct = req.headers.get("content-type") ?? "";
    if (!ct.includes("application/json")) throw bad("content-type harus application/json");
    try {
      const v = JSON.parse(rawBody);
      if (typeof v !== "object" || v === null || Array.isArray(v)) throw bad("body harus objek JSON");
      return v;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw bad("JSON tidak valid");
    }
  }
  const pageParams = (url) => {
    const after = Number(url.searchParams.get("after") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    if (!Number.isInteger(after) || after < 0) throw bad("after tidak valid");
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw bad("limit harus 1-100");
    return { after, limit };
  };
  const messageView = async (m) => {
    const sender = await store.getUserById(m.sender_id);
    return {
      id: m.id, sender_id: m.sender_id,
      sender_username: sender?.username ?? "(terhapus)",
      ...(m.peer_id ? { peer_id: m.peer_id } : {}),
      body: m.body, created_at: m.created_at,
    };
  };

  async function friendIds(userId) {
    const rows = await store.listFriendships(userId, "accepted");
    return rows.map((r) => (r.user_a === userId ? r.user_b : r.user_a));
  }

  const routes = [];
  const route = (method, pattern, handler, { auth = true, limit = "read" } = {}) =>
    routes.push({ method, parts: pattern.split("/").filter(Boolean), handler, auth, limit });

  // ---- public ----
  route("GET", "/health", async () => ok({ service: "ff22lan-social", time: now() }), { auth: false });
  route("GET", "/v1/meta/signing-key", async () => ok({
    profile_signing: env.PROFILE_SIGNING_PUBLIC_KEY
      ? { alg: "Ed25519", public_key: env.PROFILE_SIGNING_PUBLIC_KEY }
      : null,
    require_signature: requireSignature,
  }), { auth: false });

  route("POST", "/v1/auth/register", async ({ body }) => {
    rejectUnknown(body, ["username", "password", "display_name", "device_public_key"]);
    const username = reqString(body, "username", { required: true, max: 24, pattern: USERNAME_RE });
    const password = reqString(body, "password", { required: true, min: 8, max: 128 });
    const displayName = reqString(body, "display_name", { max: 40 }) ?? username;
    const deviceKey = validDeviceKey(body.device_public_key);
    if (await store.getUserByUsername(username)) throw conflict("username sudah dipakai");
    const ts = now();
    const user = {
      id: uuid(), username, display_name: displayName, bio: "", avatar_url: "",
      password_hash: await hashPassword(password),
      device_public_key: deviceKey,
      created_at: ts, updated_at: ts, last_seen_at: ts,
    };
    try { await store.createUser(user); }
    catch { throw conflict("username sudah dipakai"); }
    return ok({ ...(await signedProfile(user, { self: true })), session: await issueSession(user) }, 201);
  }, { auth: false, limit: "auth" });

  route("POST", "/v1/auth/login", async ({ body }) => {
    rejectUnknown(body, ["username", "password"]);
    const username = reqString(body, "username", { required: true, max: 24 });
    const password = reqString(body, "password", { required: true, max: 128 });
    const user = await store.getUserByUsername(username);
    const valid = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !valid) throw unauthorized();
    await store.touchSeen(user.id, now());
    return ok({ ...(await signedProfile(user, { self: true })), session: await issueSession(user) });
  }, { auth: false, limit: "auth" });

  route("POST", "/v1/auth/logout", async ({ session }) => {
    await store.deleteSessionById(session.session_id);
    return ok({ logged_out: true });
  }, { limit: "write" });

  // ---- profil / bio ----
  route("GET", "/v1/me/profile", async ({ user }) => ok(await signedProfile(user, { self: true })));
  route("PUT", "/v1/me/profile", async ({ user, body }) => {
    rejectUnknown(body, ["display_name", "bio", "avatar_url"]);
    const updated = await store.updateProfile(user.id, {
      display_name: reqString(body, "display_name", { max: 40 }) ?? user.display_name,
      bio: reqString(body, "bio", { max: 280, allowNewline: true }) ?? user.bio,
      avatar_url: validHttpsUrl(reqString(body, "avatar_url", { max: 500 }) ?? user.avatar_url, "avatar_url"),
    }, now());
    return ok(await signedProfile(updated, { self: true }));
  }, { limit: "write" });
  route("GET", "/v1/users/:id/profile", async ({ params }) => {
    const u = await store.getUserById(params.id);
    if (!u) throw notFound("pengguna tidak ditemukan");
    return ok(await signedProfile(u));
  });

  // ---- daftar pemain / pencarian ----
  route("GET", "/v1/users", async ({ user, url }) => {
    const q = (url.searchParams.get("search") ?? "").trim();
    if (q.length > 40) throw bad("search terlalu panjang");
    const { limit } = pageParams(url);
    const rows = q ? await store.searchUsers(q, limit) : await store.listUsers(limit);
    const friends = new Set(await friendIds(user.id));
    return ok({
      users: rows.filter((u) => u.id !== user.id)
        .map((u) => ({ ...publicProfile(u), is_friend: friends.has(u.id) })),
    });
  });

  // ---- teman ----
  route("GET", "/v1/friends", async ({ user }) => {
    const ids = await friendIds(user.id);
    const users = [];
    for (const id of ids) { const u = await store.getUserById(id); if (u) users.push(publicProfile(u)); }
    return ok({ friends: users });
  });
  route("GET", "/v1/friends/requests", async ({ user }) => {
    const rows = await store.listFriendships(user.id, "pending");
    const incoming = [], outgoing = [];
    for (const r of rows) {
      const otherId = r.user_a === user.id ? r.user_b : r.user_a;
      const other = await store.getUserById(otherId);
      if (!other) continue;
      (r.requester_id === user.id ? outgoing : incoming)
        .push({ ...publicProfile(other), requested_at: r.created_at });
    }
    return ok({ incoming, outgoing });
  });
  route("POST", "/v1/friends/requests", async ({ user, body }) => {
    rejectUnknown(body, ["user_id", "username"]);
    let target = null;
    if (body.user_id) target = await store.getUserById(reqString(body, "user_id", { max: 64 }));
    else if (body.username) target = await store.getUserByUsername(reqString(body, "username", { max: 24 }));
    else throw bad("user_id atau username wajib diisi");
    if (!target) throw notFound("pengguna tidak ditemukan");
    if (target.id === user.id) throw bad("tidak bisa menambah diri sendiri");
    const [a, b] = pair(user.id, target.id);
    const existing = await store.getFriendship(a, b);
    const ts = now();
    if (existing?.status === "accepted") throw conflict("sudah berteman");
    if (existing?.status === "pending" && existing.requester_id === user.id)
      throw conflict("permintaan sudah terkirim");
    if (existing?.status === "pending") { // they asked first -> mutual = accept
      await store.putFriendship({ ...existing, status: "accepted", updated_at: ts });
      return ok({ status: "accepted", friend: publicProfile(target) });
    }
    await store.putFriendship({
      user_a: a, user_b: b, requester_id: user.id,
      status: "pending", created_at: ts, updated_at: ts,
    });
    return ok({ status: "pending", friend: publicProfile(target) }, 201);
  }, { limit: "write" });
  route("POST", "/v1/friends/requests/:id/accept", async ({ user, params }) => {
    const [a, b] = pair(user.id, params.id);
    const row = await store.getFriendship(a, b);
    if (!row || row.status !== "pending" || row.requester_id === user.id)
      throw notFound("permintaan tidak ditemukan");
    await store.putFriendship({ ...row, status: "accepted", updated_at: now() });
    const other = await store.getUserById(params.id);
    return ok({ status: "accepted", friend: other ? publicProfile(other) : null });
  }, { limit: "write" });
  route("POST", "/v1/friends/requests/:id/decline", async ({ user, params }) => {
    const [a, b] = pair(user.id, params.id);
    const row = await store.getFriendship(a, b);
    if (!row || row.status !== "pending") throw notFound("permintaan tidak ditemukan");
    await store.deleteFriendship(a, b);
    return ok({ status: "declined" });
  }, { limit: "write" });
  route("DELETE", "/v1/friends/:id", async ({ user, params }) => {
    const [a, b] = pair(user.id, params.id);
    const row = await store.getFriendship(a, b);
    if (!row || row.status !== "accepted") throw notFound("teman tidak ditemukan");
    await store.deleteFriendship(a, b);
    return ok({ status: "removed" });
  }, { limit: "write" });

  // ---- chat pribadi (hanya antar teman) ----
  route("GET", "/v1/chats/:peerId/messages", async ({ user, params, url }) => {
    const peer = await store.getUserById(params.peerId);
    if (!peer) throw notFound("pengguna tidak ditemukan");
    const { after, limit } = pageParams(url);
    const rows = await store.listPrivateMessages(user.id, peer.id, after, limit);
    return ok({ messages: await Promise.all(rows.map(messageView)) });
  });
  route("POST", "/v1/chats/:peerId/messages", async ({ user, params, body }) => {
    rejectUnknown(body, ["body"]);
    const text = reqString(body, "body", { required: true, min: 1, max: 1000, allowNewline: true });
    const peer = await store.getUserById(params.peerId);
    if (!peer) throw notFound("pengguna tidak ditemukan");
    const [a, b] = pair(user.id, peer.id);
    const rel = await store.getFriendship(a, b);
    if (!rel || rel.status !== "accepted") throw forbidden("chat pribadi hanya untuk teman");
    const msg = { id: uuid(), sender_id: user.id, peer_id: peer.id, body: text, created_at: now() };
    await store.addPrivateMessage(msg);
    return ok({ message: await messageView(msg) }, 201);
  }, { limit: "chat" });

  // ---- chat global ----
  route("GET", "/v1/global/messages", async ({ url }) => {
    const { after, limit } = pageParams(url);
    const rows = await store.listGlobalMessages(after, limit);
    return ok({ messages: await Promise.all(rows.map(messageView)) });
  });
  route("POST", "/v1/global/messages", async ({ user, body }) => {
    rejectUnknown(body, ["body"]);
    const text = reqString(body, "body", { required: true, min: 1, max: 500, allowNewline: true });
    const msg = { id: uuid(), sender_id: user.id, body: text, created_at: now() };
    await store.addGlobalMessage(msg);
    return ok({ message: await messageView(msg) }, 201);
  }, { limit: "chat" });

  // ---- skor & leaderboard ----
  route("POST", "/v1/me/score", async ({ user, body }) => {
    rejectUnknown(body, ["score", "kills", "wins", "matches"]);
    const f = {
      score: reqInt(body, "score", { max: 10_000_000 }) ?? 0,
      kills: reqInt(body, "kills", { max: 1_000_000 }) ?? 0,
      wins: reqInt(body, "wins", { max: 1_000_000 }) ?? 0,
      matches: reqInt(body, "matches", { max: 1_000_000 }) ?? 0,
    };
    // Sanity anti-spoof kasar. Skor dari klien tetap TIDAK otoritatif —
    // untuk anti-cheat sungguhan hasil match harus ditandatangani match server.
    if (f.wins > f.matches) throw new HttpError(422, "implausible", "wins melebihi matches");
    if (f.matches > 0 && f.kills > f.matches * 500)
      throw new HttpError(422, "implausible", "kills tidak masuk akal untuk jumlah matches");
    const row = await store.upsertScore(user.id, f, now());
    return ok({ score: row });
  }, { limit: "write" });

  async function leaderboardRows(ids) {
    const scores = new Map((await store.getScores(ids)).map((s) => [s.user_id, s]));
    const rows = [];
    for (const id of ids) {
      const u = await store.getUserById(id);
      if (!u) continue;
      const s = scores.get(id) ?? { score: 0, kills: 0, wins: 0, matches: 0, updated_at: 0 };
      rows.push({ user: publicProfile(u), score: s.score, kills: s.kills, wins: s.wins, matches: s.matches });
    }
    rows.sort((x, y) => y.score - x.score || y.kills - x.kills);
    return rows.map((r, i) => ({ rank: i + 1, ...r }));
  }
  route("GET", "/v1/leaderboard/friends", async ({ user }) =>
    ok({ leaderboard: await leaderboardRows([user.id, ...(await friendIds(user.id))]) }));
  route("GET", "/v1/leaderboard/global", async ({ url }) => {
    const { limit } = pageParams(url);
    const top = await store.topScores(limit);
    return ok({ leaderboard: await leaderboardRows(top.map((s) => s.user_id)) });
  });

  // ---- event manifest: download-cache offline, update online ----
  async function manifestView() {
    const m = await store.getManifest();
    return {
      version: m.version, etag: m.etag, updated_at: m.updated_at,
      events: JSON.parse(m.events_json || "[]"),
    };
  }
  route("GET", "/v1/events/manifest", async ({ req, url }) => {
    const m = await manifestView();
    const headers = {
      etag: m.etag,
      "cache-control": "public, max-age=60, stale-while-revalidate=300",
    };
    const since = url.searchParams.get("since_version");
    if (req.headers.get("if-none-match") === m.etag)
      return new Response(null, { status: 304, headers });
    if (since !== null && Number(since) === m.version)
      return ok({ unchanged: true, version: m.version, etag: m.etag }, 200, headers);
    return ok({ unchanged: false, ...m }, 200, headers);
  }, { auth: false });
  route("GET", "/v1/events", async () => {
    const m = await manifestView();
    const t = now();
    return ok({
      version: m.version,
      events: m.events.filter((e) =>
        (e.starts_at ?? 0) <= t && (e.ends_at ?? Number.MAX_SAFE_INTEGER) >= t),
    });
  }, { auth: false });

  route("PUT", "/v1/admin/events/manifest", async ({ body }) => {
    rejectUnknown(body, ["events"]);
    if (!Array.isArray(body.events) || body.events.length > 100)
      throw bad("events harus array maks 100");
    const events = body.events.map((e, i) => {
      if (typeof e !== "object" || e === null) throw bad(`events[${i}] harus objek`);
      rejectUnknown(e, ["id", "title", "description", "starts_at", "ends_at", "assets"]);
      const assets = (e.assets ?? []).map((a, j) => {
        if (typeof a !== "object" || a === null) throw bad(`assets[${j}] harus objek`);
        rejectUnknown(a, ["name", "url", "sha256", "size"]);
        const sha = reqString(a, "sha256", { required: true, max: 64, pattern: /^[a-f0-9]{64}$/ });
        return {
          name: reqString(a, "name", { required: true, max: 120 }),
          url: validHttpsUrl(reqString(a, "url", { required: true, max: 1000 }), "url"),
          sha256: sha,
          size: reqInt(a, "size", { required: true, max: 2_000_000_000 }),
        };
      });
      if (assets.length > 50) throw bad("assets maks 50 per event");
      return {
        id: reqString(e, "id", { required: true, max: 64, pattern: /^[A-Za-z0-9_.-]+$/ }),
        title: reqString(e, "title", { required: true, max: 120 }),
        description: reqString(e, "description", { max: 1000, allowNewline: true }) ?? "",
        starts_at: reqInt(e, "starts_at", { max: Number.MAX_SAFE_INTEGER }) ?? 0,
        ends_at: reqInt(e, "ends_at", { max: Number.MAX_SAFE_INTEGER }) ?? Number.MAX_SAFE_INTEGER,
        assets,
      };
    });
    const current = await store.getManifest();
    const version = current.version + 1;
    const eventsJson = JSON.stringify(events);
    const etag = `"v${version}-${(await sha256Hex(eventsJson)).slice(0, 16)}"`;
    await store.setManifest({ version, etag, events_json: eventsJson, updated_at: now() });
    return ok({ version, etag, events: events.length });
  }, { auth: "admin", limit: "admin" });

  function matchRoute(method, pathname) {
    const parts = pathname.split("/").filter(Boolean);
    for (const r of routes) {
      if (r.method !== method || r.parts.length !== parts.length) continue;
      const params = {};
      let matched = true;
      r.parts.forEach((p, i) => {
        if (p.startsWith(":")) params[p.slice(1)] = decodeURIComponent(parts[i]);
        else if (p !== parts[i]) matched = false;
      });
      if (matched) return { route: r, params };
    }
    return null;
  }

  return async function handle(req) {
    const origin = req.headers.get("origin");
    const corsHeaders = origin && allowedOrigins.includes(origin)
      ? { "access-control-allow-origin": origin, vary: "origin" } : {};
    try {
      if (req.method === "OPTIONS") {
        if (!corsHeaders["access-control-allow-origin"]) throw forbidden("origin tidak diizinkan");
        return new Response(null, {
          status: 204,
          headers: {
            ...corsHeaders,
            "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
            "access-control-allow-headers":
              "content-type,authorization,x-session-id,x-timestamp,x-nonce,x-signature,x-admin-token",
            "access-control-max-age": "600",
          },
        });
      }
      const url = new URL(req.url);
      const found = matchRoute(req.method, url.pathname);
      if (!found) throw notFound("endpoint tidak ditemukan");
      const { route: r, params } = found;

      const isManifestPut = url.pathname === "/v1/admin/events/manifest";
      const rawBody = ["GET", "DELETE"].includes(req.method) ? "" : await req.text();
      if (rawBody.length > (isManifestPut ? MAX_MANIFEST_BODY : MAX_BODY))
        throw new HttpError(413, "too_large", "body terlalu besar");
      const body = rawBody ? parseBody(rawBody, req) : {};

      let user = null, session = null;
      if (r.auth === "admin") {
        await rateLimit("admin", clientIp(req));
        const token = req.headers.get("x-admin-token") ?? "";
        if (!env.ADMIN_TOKEN || !timingSafeEqual(token, env.ADMIN_TOKEN)) throw unauthorized();
      } else if (r.auth) {
        ({ user, session } = await authenticate(req, url, rawBody));
        await rateLimit(r.limit, `user:${user.id}`);
      } else if (r.limit === "auth") {
        await rateLimit("auth", `ip:${clientIp(req)}`);
      } else {
        await rateLimit("read", `ip:${clientIp(req)}`);
      }

      const res = await r.handler({ req, url, params, body, user, session });
      for (const [k, v] of Object.entries(corsHeaders)) res.headers.set(k, v);
      return res;
    } catch (e) {
      if (e instanceof HttpError)
        return respond(e.status, { ok: false, error: { code: e.code, message: e.message } }, corsHeaders);
      console.error("unhandled", e); // never leak internals to client
      return respond(500, { ok: false, error: { code: "internal", message: "kesalahan server" } }, corsHeaders);
    }
  };
}

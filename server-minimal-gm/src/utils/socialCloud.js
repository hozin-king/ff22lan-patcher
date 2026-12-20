'use strict';

/**
 * Klien Social Cloudflare (Worker+D1) untuk server game.
 *
 * Offline-first: data event/leaderboard/teman/chat global dibaca
 * dari cache lokal `social-cloud-cache.json` (folder data, di luar
 * pohon kode); saat online cache diperbarui async dengan timeout
 * pendek. Offline/gagal = cache lama/kosong cepat, TIDAK pernah
 * memblokir lobby/BR/chat lokal.
 *
 * Lobby jarak jauh: presence + undangan + roster lobby dicerminkan
 * ke grup lokal (anggota jauh ditandai remote=true di groups.js).
 * Match tetap butuh LAN/VPN; anggota remote tidak ikut antrean
 * match lokal (disaring di GroupOps START).
 *
 * Konfigurasi environment server host (bukan APK/repo):
 *   FF22_SOCIAL_CLOUD_URL    bawaan https://social.hozinking.my.id;
 *                            nilai 'off' (atau kosong) mematikan;
 *                            http hanya untuk 127.0.0.1/localhost
 *                            (tes lokal).
 *   FF22_SOCIAL_CLOUD_TOKEN  token sesi lama; bila ada tetap
 *                            dihormati (tanpa auth tanda tangan).
 * Tanpa token env: identitas per akun lokal (keypair Ed25519 +
 * profile_id uuid) disimpan di folder data
 * `social-cloud-identity.json` mode 0600; token sesi dicache di
 * berkas yang sama. Private key/token TIDAK pernah dilog.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_URL = 'https://social.hozinking.my.id';
let cache = null;
let refreshing = new Set();

function timeoutMs() {
  const n = Number(process.env.FF22_SOCIAL_CLOUD_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(10000, Math.max(100, n)) : 1500;
}
function baseUrl() {
  const raw = process.env.FF22_SOCIAL_CLOUD_URL;
  if (raw == null) return DEFAULT_URL;
  const u = String(raw).trim().replace(/\/+$/, '');
  if (!u || u.toLowerCase() === 'off') return '';
  if (/^https:\/\//.test(u)) return u;
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(u)) return u;
  return '';
}
function enabled() { return !!baseUrl(); }
function dataDir() {
  return process.env.FF22_DATA_DIR || path.join(process.cwd(), 'data');
}
function cacheFile() {
  return path.join(dataDir(), 'social-cloud-cache.json');
}
function identityFile() {
  return path.join(dataDir(), 'social-cloud-identity.json');
}
function logInfo(msg) {
  try { require('../logger').info(msg); } catch (_) { /* diam */ }
}
function logWarn(msg) {
  try { require('../logger').warn(msg); } catch (_) { /* diam */ }
}
function uidOf(account) {
  if (account == null) return 0;
  if (typeof account === 'number' || typeof account === 'string') {
    return Number(account) || 0;
  }
  return Number(account.uid || account.account_id || 0) || 0;
}

// --- cache lama (events/leaderboard/friends/global) -------------------------

function loadCache() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
  } catch (_) { cache = {}; }
  if (!cache || typeof cache !== 'object') cache = {};
  return cache;
}
function saveCache() {
  try {
    const file = cacheFile();
    fs.mkdir(path.dirname(file), { recursive: true }, () => {
      fs.writeFile(file + '.tmp', JSON.stringify(cache), () => {
        fs.rename(file + '.tmp', file, () => {});
      });
    });
  } catch (_) { /* cache gagal != game gagal */ }
}
function getCached(kind) {
  const c = loadCache();
  return c[kind] || null;
}

// --- identitas + sesi per akun ----------------------------------------------

let identityStore = null;
const knownAccounts = new Map(); // uid -> account object terakhir
const sessionInFlight = new Map(); // uid -> Promise<token|null>
const profileSynced = new Set(); // uid yang profilnya terkirim proses ini
const online = new Map(); // uid -> { account, timers, seenInvites, polling }
const activeLobbies = new Map(); // uid -> { lobby_id, host_uid, state, startedLogged }
const pendingInvites = new Map(); // uid -> Map(hostUid -> invite)
const pendingCreates = new Map(); // uid -> Promise<lobby|null>

function loadIdentityStore() {
  if (identityStore) return identityStore;
  try {
    identityStore = JSON.parse(fs.readFileSync(identityFile(), 'utf8'));
  } catch (_) { identityStore = null; }
  if (!identityStore || typeof identityStore !== 'object'
      || !identityStore.accounts || typeof identityStore.accounts !== 'object') {
    identityStore = { version: 1, accounts: {} };
  }
  return identityStore;
}
function saveIdentityStore() {
  try {
    const file = identityFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(identityStore), { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (_) { /* abaikan */ }
  } catch (_) { /* identitas gagal simpan != game gagal */ }
}
function newUuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function ensureIdentity(uid) {
  const store = loadIdentityStore();
  let id = store.accounts[String(uid)];
  if (id && id.profile_id && id.public_key && id.private_key) return id;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  id = {
    profile_id: newUuid(),
    public_key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    private_key: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    token: '',
    token_expires_at: 0
  };
  store.accounts[String(uid)] = id;
  saveIdentityStore();
  return id;
}
function envToken() {
  return String(process.env.FF22_SOCIAL_CLOUD_TOKEN || '');
}
function anySessionToken() {
  if (envToken()) return envToken();
  const store = loadIdentityStore();
  for (const id of Object.values(store.accounts)) {
    if (id && id.token && Number(id.token_expires_at || 0) > Date.now()) {
      return id.token;
    }
  }
  return '';
}

// fetch mentah: { status, data } atau null (offline/timeout).
// Tidak pernah throw.
async function fetchRaw(pathname, opts = {}) {
  const url = baseUrl();
  if (!url || typeof fetch !== 'function') return null;
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs()) : null;
  try {
    const headers = { 'content-type': 'application/json' };
    if (opts.token) headers.authorization = 'Bearer ' + opts.token;
    const res = await fetch(url + pathname, {
      method: opts.method || 'GET',
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: ctrl ? ctrl.signal : undefined
    });
    const data = await res.json().catch(() => null);
    noteCloudResult(res.status < 500); // deteksi internet ranked
    return { status: res.status, data };
  } catch (_) {
    noteCloudResult(false);
    return null; // offline: pemanggil pakai cache / perilaku lokal
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function authFlow(uid) {
  const id = ensureIdentity(uid);
  const ch = await fetchRaw('/v1/auth/challenge', {
    method: 'POST',
    body: { profile_id: id.profile_id, uid, public_key: id.public_key }
  });
  if (!ch || ch.status !== 200 || !ch.data || !ch.data.nonce || !ch.data.sign) {
    if (ch) logWarn(`[social-cloud] auth challenge uid=${uid} status=${ch.status}`);
    return null;
  }
  let signature;
  try {
    const key = crypto.createPrivateKey({
      key: Buffer.from(id.private_key, 'base64'), format: 'der', type: 'pkcs8'
    });
    signature = crypto.sign(null, Buffer.from(String(ch.data.sign), 'utf8'), key)
      .toString('base64');
  } catch (_) {
    logWarn(`[social-cloud] auth tanda tangan uid=${uid} gagal`);
    return null;
  }
  const ver = await fetchRaw('/v1/auth/verify', {
    method: 'POST',
    body: { profile_id: id.profile_id, uid, nonce: ch.data.nonce, signature }
  });
  if (!ver || ver.status !== 200 || !ver.data || !ver.data.token) {
    if (ver) logWarn(`[social-cloud] auth verify uid=${uid} status=${ver.status}`);
    return null;
  }
  id.token = String(ver.data.token);
  const ttl = Number(ver.data.expires_in_ms) || 3600000;
  // Margin 30 dtk supaya tidak memakai token yang hampir kedaluwarsa.
  id.token_expires_at = Date.now() + Math.max(1000, ttl - 30000);
  saveIdentityStore();
  profileSynced.delete(uid);
  logInfo(`[social-cloud] auth ok uid=${uid}`);
  return id.token;
}

async function getToken(account, force = false) {
  if (!enabled()) return null;
  if (envToken()) return envToken();
  const uid = uidOf(account);
  if (!uid) return null;
  const id = ensureIdentity(uid);
  if (!force && id.token && Number(id.token_expires_at || 0) > Date.now()) {
    return id.token;
  }
  if (sessionInFlight.has(uid)) return sessionInFlight.get(uid);
  const p = authFlow(uid).catch(() => null)
    .finally(() => sessionInFlight.delete(uid));
  sessionInFlight.set(uid, p);
  return p;
}

function profileBody(account) {
  const sel = (account && account.selected_items) || {};
  return {
    uid: uidOf(account),
    nickname: String((account && account.nickname) || 'Player').slice(0, 32),
    bio: String((account && (account.bio || account.signature)) || '').slice(0, 160),
    level: Math.max(1, Number(account && account.level) || 1),
    ranking_points: Math.max(0, Number(account && account.ranking_points) || 0),
    head_pic: Number(sel.head_pic || (account && account.head_pic) || 0),
    banner_id: Number(sel.banner_id || (account && account.banner_id) || 0)
  };
}

async function syncProfile(account) {
  const uid = uidOf(account);
  if (!uid || !account || typeof account !== 'object') return null;
  if (profileSynced.has(uid)) return { ok: true, cached: true };
  profileSynced.add(uid); // tandai dulu: gagal tidak diulang tiap panggilan
  const data = await api(account, 'POST', '/v1/profile', profileBody(account),
    { skipProfileSync: true });
  if (!data || !data.ok) profileSynced.delete(uid);
  return data;
}

/** Pastikan sesi cloud akun ini hidup (+ profil terkirim). Null bila offline. */
async function ensureSession(account) {
  if (!enabled()) return null;
  const uid = uidOf(account);
  if (!uid) return null;
  if (account && typeof account === 'object') knownAccounts.set(uid, account);
  const token = await getToken(account);
  if (!token) return null;
  if (account && typeof account === 'object') {
    await syncProfile(account).catch(() => null);
  }
  return token;
}

/**
 * Panggilan API terauth per akun. Balikan: data JSON bila 2xx,
 * selain itu null. 401 -> auth ulang sekali lalu coba lagi.
 * Tidak pernah throw.
 */
async function apiRaw(account, method, pathname, body, opts = {}) {
  if (!enabled()) return null;
  const uid = uidOf(account);
  if (!uid) return null;
  if (account && typeof account === 'object') knownAccounts.set(uid, account);
  try {
    let token = await getToken(account);
    if (!token) return null;
    if (!opts.skipProfileSync && account && typeof account === 'object'
        && !profileSynced.has(uid)) {
      await syncProfile(account).catch(() => null);
      token = await getToken(account) || token;
    }
    let res = await fetchRaw(pathname, { method, body, token });
    if (res && res.status === 401 && !envToken()) {
      const id = ensureIdentity(uid);
      id.token = '';
      id.token_expires_at = 0;
      saveIdentityStore();
      profileSynced.delete(uid);
      token = await getToken(account, true);
      if (!token) return res;
      if (!opts.skipProfileSync && account && typeof account === 'object') {
        await syncProfile(account).catch(() => null);
        token = await getToken(account) || token;
      }
      res = await fetchRaw(pathname, { method, body, token });
    }
    return res;
  } catch (_) {
    return null;
  }
}
async function api(account, method, pathname, body, opts = {}) {
  const res = await apiRaw(account, method, pathname, body, opts);
  if (!res || res.status < 200 || res.status >= 300) return null;
  return res.data;
}

// --- cache lama: refresh + mirrorChat (ekspor dipertahankan) ----------------

const REFRESH_PATHS = {
  events: '/v1/events',
  leaderboard: '/v1/leaderboard/friends',
  friends: '/v1/friends',
  global: '/v1/chat/global'
};

/** Perbarui cache satu jenis data di latar; tidak pernah throw. */
function refresh(kind) {
  if (!enabled() || refreshing.has(kind) || !REFRESH_PATHS[kind]) return;
  refreshing.add(kind);
  fetchRaw(REFRESH_PATHS[kind], { token: anySessionToken() })
    .then((res) => {
      const data = res && res.data;
      if (data && data.ok) {
        loadCache()[kind] = { ...data, cached_at: Date.now() };
        saveCache();
      }
    })
    .catch(() => {})
    .finally(() => refreshing.delete(kind));
}

/** Cerminkan chat lokal ke cloud; fire-and-forget. Bila akun
 * pengirim diketahui, pakai sesi akun itu (atribusi benar); selain
 * itu token env/sesi lama seperti perilaku sebelumnya. */
function mirrorChat(kind, content, toUid, account) {
  if (!enabled()) return;
  const pathname = kind === 'dm' ? '/v1/chat/dm' : '/v1/chat/global';
  const body = kind === 'dm'
    ? { to_uid: Number(toUid) || 0, content: String(content || '').slice(0, 240) }
    : { content: String(content || '').slice(0, 240) };
  if (account && uidOf(account)) {
    api(account, 'POST', pathname, body).catch(() => {});
    return;
  }
  const token = anySessionToken();
  if (!token) return;
  fetchRaw(pathname, { method: 'POST', body, token }).catch(() => {});
}

// --- presence + lobby ---------------------------------------------------------

function getActiveLobby(uid) {
  return activeLobbies.get(Number(uid)) || null;
}
function getPendingInvite(uid, hostUid) {
  const byHost = pendingInvites.get(Number(uid));
  return (byHost && byHost.get(Number(hostUid))) || null;
}

async function postPresence(account, state, lobbyId) {
  const body = { state: String(state || 'online') };
  const lid = lobbyId != null ? lobbyId
    : (getActiveLobby(uidOf(account)) || {}).lobby_id;
  if (lid != null && lid !== '') body.lobby_id = lid;
  return api(account, 'POST', '/v1/presence', body);
}
async function getFriends(account) {
  return api(account, 'GET', '/v1/friends');
}

// Require malas: hindari sirkular gateway<->socialCloud<->groups.
function groupsMod() { return require('../tcp/groups'); }
function protocolMod() { return require('../tcp/protocol'); }

function pushLocalMembers(group, cmd, typeName, obj) {
  const groups = groupsMod();
  for (const m of (group.members || [])) {
    if (m.remote) continue;
    groups.pushToAccount(m.account_id, cmd, typeName, obj);
  }
}

// Cerminkan roster cloud ke grup lokal; notify=true untuk perubahan
// yang ditemukan poller (handler lokal menyiarkan aksinya sendiri).
async function mirrorRoster(account, lobby, notify) {
  if (!lobby || lobby.host_uid == null) return null;
  const uid = uidOf(account);
  const groups = groupsMod();
  const { EGroup, EGroupLeaveReason } = protocolMod();
  const res = await groups.mirrorCloudRoster({
    hostUid: Number(lobby.host_uid),
    lobby,
    localUid: uid,
    account: (account && typeof account === 'object') ? account : null
  }).catch((e) => {
    logWarn(`[social-cloud] cermin roster uid=${uid} gagal: ${e.message}`);
    return null;
  });
  if (!res || !res.group) return res;
  if (notify) {
    const info = groups.toGroupInfo(res.group);
    if (res.created || (res.added && res.added.length)) {
      pushLocalMembers(res.group, EGroup.JOIN_NTF, 'tcp.GroupInfo', info);
    }
    for (const removedUid of (res.removed || [])) {
      pushLocalMembers(res.group, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', {
        leaver_id: Number(removedUid),
        reason: EGroupLeaveReason.NORMAL,
        group_info: info
      });
    }
    if (res.readyChanged) {
      pushLocalMembers(res.group, EGroup.READY_NTF, 'tcp.GroupInfo', info);
    }
  }
  return res;
}

async function handleLobbyClosed(account, hostUid) {
  const uid = uidOf(account);
  activeLobbies.delete(uid);
  const groups = groupsMod();
  const { EGroup, EGroupLeaveReason } = protocolMod();
  const res = await groups.clearCloudMirror({
    hostUid: Number(hostUid), localUid: uid
  }).catch(() => null);
  if (res && res.group) {
    const info = groups.toGroupInfo(res.group);
    if (Number(hostUid) !== uid) {
      // Tamu: host menutup lobby -> beri tahu anggota lokal cermin.
      pushLocalMembers(res.group, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', {
        leaver_id: Number(hostUid),
        reason: EGroupLeaveReason.NORMAL,
        group_info: info
      });
    } else {
      for (const removedUid of (res.removedRemote || [])) {
        pushLocalMembers(res.group, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', {
          leaver_id: Number(removedUid),
          reason: EGroupLeaveReason.NORMAL,
          group_info: info
        });
      }
    }
  }
  logInfo(`[social-cloud] lobby tutup uid=${uid} host=${hostUid}`);
  return res;
}

function noteLobby(account, lobby) {
  const uid = uidOf(account);
  if (!uid || !lobby || lobby.id == null) return null;
  const prev = activeLobbies.get(uid) || {};
  const entry = {
    lobby_id: lobby.id,
    host_uid: Number(lobby.host_uid || prev.host_uid || uid),
    state: lobby.state || prev.state || 'open',
    startedLogged: !!prev.startedLogged
  };
  if ((lobby.state === 'started' || lobby.started_at) && !entry.startedLogged) {
    entry.startedLogged = true;
    entry.state = 'started';
    logInfo(`[social-cloud] lobby mulai uid=${uid} host=${entry.host_uid} anggota=${(lobby.members || []).length} (match tetap LAN/VPN)`);
  }
  activeLobbies.set(uid, entry);
  return entry;
}

async function createLobby(account, modes = {}) {
  const data = await api(account, 'POST', '/v1/lobby/create', {
    game_mode: Number(modes.game_mode || 1),
    match_mode: Number(modes.match_mode || 1),
    group_mode: Number(modes.group_mode != null ? modes.group_mode : 0),
    map_ids: Array.isArray(modes.map_ids) && modes.map_ids.length
      ? modes.map_ids.map(Number) : [1]
  });
  if (!data || !data.ok || !data.lobby) return null;
  noteLobby(account, data.lobby);
  await mirrorRoster(account, data.lobby, false);
  postPresence(account, 'lobby').catch(() => {});
  logInfo(`[social-cloud] lobby dibuat uid=${uidOf(account)} lobby=${data.lobby.id}`);
  return data.lobby;
}

// Buat lobby cloud sekali (dedupe panggilan bersamaan); pemanggil
// CREATE fire-and-forget, INVITE menunggu janji yang sama.
function cloudCreateLobby(account, modes) {
  const uid = uidOf(account);
  if (!enabled() || !uid) return Promise.resolve(null);
  if (pendingCreates.has(uid)) return pendingCreates.get(uid);
  const p = createLobby(account, modes).catch(() => null)
    .finally(() => pendingCreates.delete(uid));
  pendingCreates.set(uid, p);
  return p;
}
async function ensureLobby(account, modes) {
  const uid = uidOf(account);
  const active = getActiveLobby(uid);
  if (active && Number(active.host_uid) === uid) return active;
  const lobby = await cloudCreateLobby(account, modes || {});
  return lobby ? getActiveLobby(uid) : null;
}

async function inviteToLobby(account, toUid, modes) {
  const active = await ensureLobby(account, modes);
  if (!active) return null;
  const data = await api(account, 'POST', '/v1/lobby/invite', {
    lobby_id: active.lobby_id,
    to_uid: Number(toUid)
  });
  if (data && data.ok) {
    logInfo(`[social-cloud] undang uid=${uidOf(account)} -> ${Number(toUid)} lobby=${active.lobby_id}`);
  }
  return data && data.ok ? data : null;
}

async function acceptInvite(account, invite) {
  const uid = uidOf(account);
  if (!invite || invite.id == null) return null;
  const data = await api(account, 'POST', '/v1/lobby/accept',
    { invite_id: invite.id });
  if (!data || !data.ok || !data.lobby) return null;
  const byHost = pendingInvites.get(uid);
  if (byHost) byHost.delete(Number(invite.from_uid));
  noteLobby(account, data.lobby);
  await mirrorRoster(account, data.lobby, false);
  postPresence(account, 'lobby').catch(() => {});
  logInfo(`[social-cloud] terima undangan uid=${uid} host=${data.lobby.host_uid} anggota=${(data.lobby.members || []).length}`);
  return data.lobby;
}

async function declineInvite(account, invite) {
  const uid = uidOf(account);
  if (!invite || invite.id == null) return false;
  const byHost = pendingInvites.get(uid);
  if (byHost) byHost.delete(Number(invite.from_uid));
  const data = await api(account, 'POST', '/v1/lobby/decline',
    { invite_id: invite.id });
  return !!(data && data.ok);
}

async function joinLobby(account, lobbyId) {
  const data = await api(account, 'POST', '/v1/lobby/join',
    { lobby_id: lobbyId });
  if (!data || !data.ok || !data.lobby) return null;
  noteLobby(account, data.lobby);
  await mirrorRoster(account, data.lobby, false);
  postPresence(account, 'lobby').catch(() => {});
  return data.lobby;
}

// Lobby aktif, atau tunggu create cloud yang masih berjalan
// (READY/START/LEAVE bisa tiba sebelum CREATE selesai).
async function activeOrPending(uid) {
  let active = getActiveLobby(uid);
  if (!active && pendingCreates.has(uid)) {
    await pendingCreates.get(uid).catch(() => null);
    active = getActiveLobby(uid);
  }
  return active;
}

async function leaveLobby(account, lobbyId) {
  const uid = uidOf(account);
  const active = lobbyId != null ? getActiveLobby(uid)
    : await activeOrPending(uid);
  const lid = lobbyId != null ? lobbyId : (active && active.lobby_id);
  activeLobbies.delete(uid);
  if (lid == null || lid === '') return false;
  const data = await api(account, 'POST', '/v1/lobby/leave',
    { lobby_id: lid });
  postPresence(account, 'online', '').catch(() => {});
  return !!(data && data.ok);
}

async function readyLobby(account, ready) {
  const active = await activeOrPending(uidOf(account));
  if (!active) return null;
  const data = await api(account, 'POST', '/v1/lobby/ready',
    { lobby_id: active.lobby_id, ready: !!ready });
  if (data && data.ok && data.lobby) {
    noteLobby(account, data.lobby);
    await mirrorRoster(account, data.lobby, false);
  }
  return data && data.ok ? data : null;
}

async function startLobby(account) {
  const active = await activeOrPending(uidOf(account));
  if (!active) return null;
  const data = await api(account, 'POST', '/v1/lobby/start',
    { lobby_id: active.lobby_id });
  if (data && data.ok && data.lobby) {
    noteLobby(account, data.lobby);
    await mirrorRoster(account, data.lobby, false);
  }
  return data && data.ok ? data : null;
}

// Lobby cloud yang diketahui untuk participant: undangan pending,
// lobby aktif host itu, atau presence teman.
async function findKnownLobbyId(account, participantUid) {
  const uid = uidOf(account);
  const pid = Number(participantUid);
  const pending = getPendingInvite(uid, pid);
  if (pending && pending.lobby_id != null) return pending.lobby_id;
  const active = getActiveLobby(uid);
  if (active && Number(active.host_uid) === pid) return active.lobby_id;
  const data = await getFriends(account);
  const friends = (data && Array.isArray(data.friends)) ? data.friends : [];
  const friend = friends.find((f) => Number(f && f.uid) === pid);
  const lid = friend && friend.presence && friend.presence.lobby_id;
  return lid != null && lid !== '' ? lid : null;
}

// --- sinkron replay / map terunduh / backsound -------------------------------
//
// Kontrak cloud (Worker, sesi social yang sama):
//   POST /v1/replay/upload { match_id, metadata }
//   GET  /v1/replay/list
//   POST /v1/maps/sync { maps: [{ map_id, downloaded }] }
//   GET  /v1/maps
//   POST /v1/backsound/sync { items: [item_id...], selected_id }
//   GET  /v1/backsound
// Offline-first sama seperti settings/guild: upload yang gagal
// karena offline/5xx masuk antrean berkas `cloud-sync-queue.json`
// (folder data) dan dikirim ulang saat login berikutnya
// (syncAccountExtras di onGatewayAuth); penolakan 4xx dicatat dan
// tidak diantrekan. Tidak ada jalur di sini yang memblokir lobby:
// pemicu *Soon fire-and-forget dan hanya jalan untuk akun yang
// sudah auth gateway di proses ini (knownAccounts) atau token env,
// supaya handler yang dipanggil di luar sesi (tes/unit) tidak
// diam-diam menembak cloud produksi.

const cloudReplaysByUid = new Map(); // uid -> metadata[] hasil GET terakhir
const syncSignatures = new Map(); // uid:kind[:match] -> tanda terkirim/antre
const inFlightSync = new Set();
const syncExtrasInFlight = new Map(); // uid -> Promise

function trackSync(p) {
  const q = Promise.resolve(p).catch(() => null);
  inFlightSync.add(q);
  q.finally(() => inFlightSync.delete(q));
  return q;
}
/** Tunggu semua sinkron fire-and-forget selesai (tes/shutdown). */
async function whenIdle() {
  while (inFlightSync.size) await Promise.allSettled([...inFlightSync]);
}
function isKnownAccount(account) {
  const uid = uidOf(account);
  return !!uid && (knownAccounts.has(uid) || !!envToken());
}
function cloudQueueFile() {
  return path.join(dataDir(), 'cloud-sync-queue.json');
}
function loadCloudQueue() {
  try {
    const q = JSON.parse(fs.readFileSync(cloudQueueFile(), 'utf8'));
    return Array.isArray(q) ? q : [];
  } catch (_) { return []; }
}
function saveCloudQueue(queue) {
  try {
    const file = cloudQueueFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(queue.slice(-200)));
    fs.renameSync(file + '.tmp', file);
  } catch (_) { /* antrean gagal simpan != game gagal */ }
}
function enqueueCloud(uid, kind, payload) {
  const keyOf = (q) => (q.kind === 'replay'
    ? `${q.uid}:replay:${q.payload && q.payload.match_id}`
    : `${q.uid}:${q.kind}`);
  const mine = { uid: Number(uid), kind, payload, queued_at: Date.now() };
  const queue = loadCloudQueue().filter((q) => keyOf(q) !== keyOf(mine));
  queue.push(mine);
  saveCloudQueue(queue);
  logInfo(`[cloud-sync] antre ${kind} uid=${uid} (offline, dikirim saat login berikutnya)`);
}
/** { ok, offline, status, data } — tidak pernah throw. */
async function cloudCall(account, method, pathname, body) {
  if (!enabled() || !uidOf(account)) {
    return { ok: false, offline: true, status: 0, data: null };
  }
  const res = await apiRaw(account, method, pathname, body).catch(() => null);
  if (!res) return { ok: false, offline: true, status: 0, data: null };
  return {
    ok: res.status >= 200 && res.status < 300,
    offline: res.status >= 500,
    status: res.status,
    data: res.data
  };
}
function sendCloudPayload(account, kind, payload) {
  if (kind === 'replay') {
    return cloudCall(account, 'POST', '/v1/replay/upload',
      { match_id: payload.match_id, metadata: payload });
  }
  if (kind === 'maps') {
    return cloudCall(account, 'POST', '/v1/maps/sync', {
      maps: (payload.map_ids || []).map((id) => ({ map_id: id, downloaded: true }))
    });
  }
  if (kind === 'backsound') {
    return cloudCall(account, 'POST', '/v1/backsound/sync',
      { items: payload.items || [], selected_id: payload.selected_id || 0 });
  }
  return Promise.resolve({ ok: false, offline: false, status: 0, data: null });
}
/** Kirim satu payload; offline -> antre, 4xx -> catat saja. */
async function pushCloud(account, kind, payload, sigKey) {
  const uid = uidOf(account);
  const res = await sendCloudPayload(account, kind, payload);
  if (res.ok) {
    if (sigKey) syncSignatures.set(sigKey, true);
    logInfo(`[cloud-sync] ${kind} uid=${uid} terkirim ke cloud`);
    return { ok: true, queued: false, offline: false, status: res.status };
  }
  if (res.offline) {
    enqueueCloud(uid, kind, payload);
    if (sigKey) syncSignatures.set(sigKey, true);
    return { ok: false, queued: true, offline: true, status: res.status };
  }
  logWarn(`[cloud-sync] ${kind} uid=${uid} ditolak cloud status=${res.status} (tidak diantrekan)`);
  return { ok: false, queued: false, offline: false, status: res.status };
}
/** Kirim ulang antrean uid ini (login); berhenti saat masih offline. */
async function flushCloudQueue(account) {
  const uid = uidOf(account);
  if (!uid) return 0;
  const queue = loadCloudQueue();
  const mine = queue.filter((q) => Number(q.uid) === uid);
  if (!mine.length) return 0;
  let sent = 0;
  const keep = queue.filter((q) => Number(q.uid) !== uid);
  for (let i = 0; i < mine.length; i++) {
    const res = await sendCloudPayload(account, mine[i].kind, mine[i].payload);
    if (res.ok) { sent += 1; continue; }
    if (!res.offline) {
      logWarn(`[cloud-sync] antrean ${mine[i].kind} uid=${uid} ditolak status=${res.status}, dibuang`);
      continue;
    }
    keep.push(...mine.slice(i));
    break;
  }
  saveCloudQueue(keep);
  if (sent) logInfo(`[cloud-sync] antrean terkirim uid=${uid} n=${sent}`);
  return sent;
}
function persistAccount(account) {
  // Simpan hasil pulih (backsound/map) ke repo akun bila tersedia;
  // gagal simpan tidak menggagalkan lobby (objek akun tetap terisi
  // dan ikut tersimpan oleh savePlayer handler berikutnya).
  try {
    const repo = require('../db/repo').getRepo();
    if (repo && typeof repo.save === 'function') {
      trackSync(Promise.resolve(repo.save(account)).catch(() => null));
    }
  } catch (_) { /* repo tidak ada di konteks ini */ }
}

// --- replay metadata ----------------------------------------------------------

const REPLAY_NUM_FIELDS = ['game_mode', 'match_mode', 'map_id', 'rank',
  'kills', 'deaths', 'damage', 'survival_time', 'battle_time', 'coins',
  'xp', 'rank_points', 'create_time', 'end_time', 'settled_at'];
function replayMetadataOf(m) {
  if (!m || typeof m !== 'object') return null;
  const matchId = Number(m.match_id != null ? m.match_id : m.matchId);
  if (!Number.isFinite(matchId) || !matchId) return null;
  const out = { match_id: matchId };
  for (const k of REPLAY_NUM_FIELDS) {
    const n = Number(m[k]);
    if (m[k] != null && Number.isFinite(n)) out[k] = n;
  }
  if (m.win != null || m.is_survive != null) out.win = !!(m.win || m.is_survive);
  // stats/income tersanitasi dari ZMatchHistory ikut supaya riwayat
  // di perangkat lain tampil sama; dibatasi ukurannya.
  for (const k of ['stats', 'income']) {
    if (m[k] && typeof m[k] === 'object'
        && JSON.stringify(m[k]).length <= 32768) out[k] = m[k];
  }
  if (m.source) out.source = String(m.source).slice(0, 32);
  return out;
}
/** Upload metadata satu match selesai. Balikan { ok, queued, offline }. */
async function uploadReplayMetadata(account, metadata, opts = {}) {
  const uid = uidOf(account);
  const meta = replayMetadataOf(metadata);
  if (!uid || !meta) return { ok: false, queued: false, offline: false, status: 0 };
  const sigKey = `${uid}:replay:${meta.match_id}`;
  if (!opts.force && syncSignatures.has(sigKey)) {
    return { ok: true, queued: false, offline: false, deduped: true };
  }
  return pushCloud(account, 'replay', meta, sigKey);
}
function uploadReplaySoon(account, metadata) {
  if (!enabled() || !isKnownAccount(account)) return;
  trackSync(uploadReplayMetadata(account, metadata));
}
/** Daftar replay cloud -> cache proses; null bila offline/ditolak. */
async function fetchReplayList(account) {
  const uid = uidOf(account);
  const res = await cloudCall(account, 'GET', '/v1/replay/list');
  if (!res.ok) return null;
  const d = res.data || {};
  const raw = Array.isArray(d.replays) ? d.replays
    : (Array.isArray(d.items) ? d.items
      : (Array.isArray(d.list) ? d.list
        : (Array.isArray(d.data) ? d.data : [])));
  const list = raw.map((it) => replayMetadataOf(
    it && it.metadata && typeof it.metadata === 'object'
      ? { ...it.metadata, match_id: it.match_id != null ? it.match_id : it.metadata.match_id }
      : it)).filter(Boolean);
  cloudReplaysByUid.set(uid, list);
  return list;
}
/** Cache replay cloud uid ini; null = belum pernah diambil proses ini. */
function cachedReplays(uid) {
  return cloudReplaysByUid.has(Number(uid))
    ? cloudReplaysByUid.get(Number(uid)) : null;
}
function refreshReplaysSoon(account) {
  if (!enabled() || !isKnownAccount(account)) return;
  trackSync(fetchReplayList(account));
}

// --- map terunduh ---------------------------------------------------------------

function cleanMapIds(list) {
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const id = Number(v && typeof v === 'object' ? v.map_id : v);
    if (Number.isInteger(id) && id > 0 && id !== 99 && !out.includes(id)) out.push(id);
  }
  return out.sort((a, b) => a - b);
}
/** Sinkron daftar pack map terunduh (hanya yang terbukti terunduh). */
async function syncDownloadedMaps(account, mapIds, opts = {}) {
  const uid = uidOf(account);
  const clean = cleanMapIds(mapIds);
  if (!uid || !clean.length) return { ok: true, queued: false, skipped: true };
  const sigKey = `${uid}:maps:${clean.join(',')}`;
  if (!opts.force && syncSignatures.has(sigKey)) {
    return { ok: true, queued: false, deduped: true };
  }
  return pushCloud(account, 'maps', { map_ids: clean }, sigKey);
}
function syncDownloadedMapsSoon(account, mapIds) {
  if (!enabled() || !isKnownAccount(account)) return;
  trackSync(syncDownloadedMaps(account, mapIds));
}
async function fetchDownloadedMaps(account) {
  const res = await cloudCall(account, 'GET', '/v1/maps');
  if (!res.ok) return null;
  const d = res.data || {};
  const raw = Array.isArray(d.maps) ? d.maps
    : (Array.isArray(d.items) ? d.items
      : (Array.isArray(d.data) ? d.data : []));
  return cleanMapIds(raw.filter(
    (it) => !(it && typeof it === 'object' && it.downloaded === false)));
}
/** Gabung map cloud ke ingatan akun (pilihan room membacanya). */
function applyDownloadedMaps(account, mapIds) {
  const merged = cleanMapIds(
    [...cleanMapIds(account && account.ff22_available_maps), ...cleanMapIds(mapIds)]);
  if (account && merged.length) account.ff22_available_maps = merged;
  return merged;
}

// --- backsound ------------------------------------------------------------------

// ID musik yang dikenal klien 1.70 (sama dengan grant BACKSOUNDALL):
// rentang 913, sub-id <= 32000. ID post-OB30 tidak dipulihkan.
function isBacksoundId(id) {
  const n = Number(id);
  return n >= 913000000 && n <= 913999999 && (n % 100000) <= 32000;
}
function cleanBacksoundIds(list) {
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const id = Number(v && typeof v === 'object' ? (v.item_id != null ? v.item_id : v.id) : v);
    if (isBacksoundId(id) && !out.includes(id)) out.push(id);
  }
  return out.sort((a, b) => a - b);
}
/** Keadaan backsound akun: dimiliki (backpack) + terpilih. */
function backsoundStateOf(account) {
  const items = cleanBacksoundIds(
    ((account && account.backpack && account.backpack.items) || [])
      .filter((it) => Number(it && it.cnt) > 0)
      .map((it) => it && it.id));
  const sel = (account && account.selected_items) || {};
  let selected = Number(account && account.ff22_backsound_selected) || 0;
  if (!isBacksoundId(selected)) {
    selected = cleanBacksoundIds(sel.shows)[0]
      || (isBacksoundId(sel.music_id) ? Number(sel.music_id) : 0)
      || (isBacksoundId(sel.backsound_id) ? Number(sel.backsound_id) : 0);
  }
  if (selected && !items.includes(selected)) items.push(selected);
  return { items: items.sort((a, b) => a - b), selected_id: selected || 0 };
}
/** Terapkan keadaan cloud ke akun: grant yang belum dimiliki +
 * pilihan terpilih (ff22_backsound_selected + shows). */
function applyBacksoundState(account, state) {
  const items = cleanBacksoundIds(state && state.items);
  const selected = isBacksoundId(state && state.selected_id)
    ? Number(state.selected_id) : 0;
  if (selected && !items.includes(selected)) items.push(selected);
  const granted = [];
  if (account && items.length) {
    if (!account.backpack || typeof account.backpack !== 'object') {
      account.backpack = { items: [] };
    }
    if (!Array.isArray(account.backpack.items)) account.backpack.items = [];
    const owned = new Set(account.backpack.items.map((it) => Number(it && it.id)));
    for (const id of items) {
      if (!owned.has(id)) {
        account.backpack.items.push({ id, cnt: 1 });
        granted.push(id);
      }
    }
  }
  if (account && selected) {
    account.ff22_backsound_selected = selected;
    account.selected_items = account.selected_items || {};
    const shows = (Array.isArray(account.selected_items.shows)
      ? account.selected_items.shows.map(Number) : [])
      .filter((id) => !isBacksoundId(id));
    shows.push(selected);
    account.selected_items.shows = shows;
  }
  return { granted, items, selected_id: selected };
}
/** Sinkron backsound dimiliki+terpilih akun ini ke cloud. */
async function syncBacksound(account, opts = {}) {
  const uid = uidOf(account);
  const state = backsoundStateOf(account);
  if (!uid || (!state.items.length && !state.selected_id)) {
    return { ok: true, queued: false, skipped: true };
  }
  const sigKey = `${uid}:backsound:${state.items.join(',')}:${state.selected_id}`;
  if (!opts.force && syncSignatures.has(sigKey)) {
    return { ok: true, queued: false, deduped: true };
  }
  return pushCloud(account, 'backsound', state, sigKey);
}
function syncBacksoundSoon(account) {
  if (!enabled() || !isKnownAccount(account)) return;
  trackSync(syncBacksound(account));
}
async function fetchBacksound(account) {
  const res = await cloudCall(account, 'GET', '/v1/backsound');
  if (!res.ok) return null;
  const d = res.data || {};
  const s = (d.backsound && typeof d.backsound === 'object') ? d.backsound : d;
  return {
    items: cleanBacksoundIds(s.items || s.item_ids || []),
    selected_id: isBacksoundId(s.selected_id != null ? s.selected_id : s.selected)
      ? Number(s.selected_id != null ? s.selected_id : s.selected) : 0
  };
}
/** Pulihkan backsound cloud ke akun (perangkat lain, akun sama). */
async function restoreBacksound(account) {
  const remote = await fetchBacksound(account);
  if (!remote || (!remote.items.length && !remote.selected_id)) return remote;
  const applied = applyBacksoundState(account, remote);
  if (applied.granted.length || applied.selected_id) persistAccount(account);
  logInfo(`[cloud-sync] backsound uid=${uidOf(account)} pulih items=${applied.items.length} granted=${applied.granted.length} selected=${applied.selected_id}`);
  return remote;
}

// --- sinkron saat login/lobby ---------------------------------------------------

/**
 * Login/lobby: kirim antrean offline, ambil map+backsound+replay
 * cloud dan gabungkan ke akun lokal, lalu unggah keadaan lokal
 * yang belum ada di cloud. Cloud yang terpilih menang untuk
 * backsound terpilih; kepemilikan/map digabung (union). Offline:
 * semua gagal jelas di log/antrean, balikan tetap keadaan lokal,
 * lobby tidak terblokir (dipanggil fire-and-forget dari gateway).
 */
async function syncAccountExtras(account) {
  const uid = uidOf(account);
  if (!uid || !account || typeof account !== 'object') return null;
  knownAccounts.set(uid, account);
  if (syncExtrasInFlight.has(uid)) return syncExtrasInFlight.get(uid);
  const run = (async () => {
    await flushCloudQueue(account).catch(() => 0);
    // Map: baca balik untuk pilihan room + unggah yang baru lokal.
    const localMaps = cleanMapIds(account.ff22_available_maps);
    const remoteMaps = await fetchDownloadedMaps(account).catch(() => null);
    let maps = localMaps;
    if (remoteMaps) {
      maps = applyDownloadedMaps(account, remoteMaps);
      if (localMaps.some((id) => !remoteMaps.includes(id))) {
        await syncDownloadedMaps(account, maps).catch(() => null);
      }
    } else if (localMaps.length) {
      await syncDownloadedMaps(account, localMaps).catch(() => null);
    }
    // Backsound: pulihkan dari cloud, lalu unggah gabungan lokal.
    const localBs = backsoundStateOf(account);
    const remoteBs = await fetchBacksound(account).catch(() => null);
    if (remoteBs && (remoteBs.items.length || remoteBs.selected_id)) {
      const applied = applyBacksoundState(account, remoteBs);
      if (applied.granted.length || applied.selected_id) persistAccount(account);
      const merged = backsoundStateOf(account);
      if (merged.items.some((id) => !remoteBs.items.includes(id))
          || merged.selected_id !== remoteBs.selected_id) {
        await syncBacksound(account).catch(() => null);
      }
    } else if (localBs.items.length || localBs.selected_id) {
      await syncBacksound(account).catch(() => null);
    }
    // Replay: ambil daftar cloud untuk digabung riwayat lokal.
    const replays = await fetchReplayList(account).catch(() => null);
    logInfo(`[cloud-sync] login uid=${uid} maps=[${maps.join(',')}] backsound=${backsoundStateOf(account).items.length} replayCloud=${replays ? replays.length : 'offline'}`);
    return { maps, backsound: backsoundStateOf(account), replays };
  })().catch(() => null).finally(() => syncExtrasInFlight.delete(uid));
  syncExtrasInFlight.set(uid, run);
  return trackSync(run);
}

// --- deteksi internet untuk BR Ranked -----------------------------------------
//
// BR Ranked SELALU memakai server bawaan game yang sudah ada
// (host lokal/LAN, antrean matchmaker lokal) — internet hanya
// menghidupkan cloud social/sinkron, BUKAN match publik internet
// dan bukan Cloudflare match. Deteksi internet = keberhasilan
// panggilan cloud terakhir (atau override FF22_INTERNET=online|
// offline untuk operator/tes); dibaca sinkron dari cache, probe
// berjalan fire-and-forget, jadi antrean/handoff ranked tidak
// pernah menunggu internet. Offline: ranked tetap jalan lokal.

let lastCloudOkAt = 0;
let lastCloudFailAt = 0;
let lastInternetProbeAt = 0;
function noteCloudResult(ok) {
  if (ok) lastCloudOkAt = Date.now(); else lastCloudFailAt = Date.now();
}
function internetState() {
  const override = String(process.env.FF22_INTERNET || '').toLowerCase();
  if (override === 'online' || override === 'offline') {
    return { online: override === 'online', source: 'env',
      mode: override + '-host-lokal' };
  }
  if (!enabled()) return { online: false, source: 'cloud-off', mode: 'offline-host-lokal' };
  const fresh = Date.now() - Math.max(lastCloudOkAt, lastCloudFailAt) < 5 * 60 * 1000;
  if (fresh && lastCloudOkAt > lastCloudFailAt) {
    return { online: true, source: 'cloud', mode: 'online-host-lokal' };
  }
  if (fresh && lastCloudFailAt > 0) {
    return { online: false, source: 'cloud', mode: 'offline-host-lokal' };
  }
  return { online: null, source: 'belum-terdeteksi', mode: 'belum-terdeteksi-host-lokal' };
}
/** Probe internet latar (sesi cloud); tidak pernah ditunggu antrean. */
function probeInternetSoon(account) {
  if (!enabled() || !uidOf(account)) return;
  if (Date.now() - lastInternetProbeAt < 30000) return;
  lastInternetProbeAt = Date.now();
  trackSync(ensureSession(account).then((t) => noteCloudResult(!!t)));
}
/** Log ringkas mode ranked; host selalu lokal/LAN. */
function rankedNetLog(uid) {
  const st = internetState();
  return `[br-ranked] uid=${uid} mode=${st.mode} host=server-bawaan-lokal/LAN `
    + 'antrean tidak menunggu internet'
    + (st.online ? ' (internet terdeteksi: cloud social aktif, match tetap host lokal)'
      : ' (offline/belum terdeteksi: match tetap jalan lokal)');
}

// --- voice: token GetAgoraToken + relay suara LAN scope tim -------------------
//
// Protokol terbukti dari descriptor 1.70: CSGetAgoraTokenReq
// { channel_name } -> CSGetAgoraTokenRes { token }; login sudah
// mengiklankan voice_server=1/voice_type=1/mic_muted_seconds=0 dan
// room rule enable_voice_chat=true. AUDIT APK 20 Des 2026: SDK
// suara klien BUKAN Agora — tidak ada libagora*.so / string agora
// di dex+il2cpp+lib; yang ada libyoume_voice_engine.so (YouMe,
// com.youme.voiceengine, youme_setToken/joinChannel, server
// api.youme.im + MCU redirect). Nama endpoint GetAgoraToken nama
// lama protokol. Token sah = token YouMe appkey operator — bila
// FF22_AGORA_TOKEN diisi operator, token itu yang
// dikembalikan apa adanya. Tanpa itu server menerbitkan token
// relay LAN bertanda tangan HMAC (scope tim dari grup lobby) dan
// menjalankan relay UDP host: frame suara diteruskan hanya ke
// rekan satu tim/scope, tidak ke musuh/luar tim. Open mic +
// speaker AKTIF default; mute mic/speaker tetap bisa
// (setMicMuted/setSpeakerMuted, relay membuang frame mic mute).
// Batas jujur: token relay ffv1 BUKAN token YouMe; libyoume akan
// menolaknya (log SDK "Login to MCU server Failed. token error").
// Relay terbukti di tingkat server/frame saja; suara pertempuran
// internet hanya jalan bila token YouMe sah diterbitkan operator.

const voiceStateByUid = new Map(); // uid -> { mic, speaker }
const voicePeers = new Map(); // uid -> { address, port, team:Set, channel, lastSeen }
let voiceRelaySock = null;
let voiceRelayPort = 0;
let voiceSecretCache = null;

function voiceSecret() {
  if (process.env.FF22_VOICE_SECRET) return String(process.env.FF22_VOICE_SECRET);
  if (voiceSecretCache) return voiceSecretCache;
  const file = path.join(dataDir(), 'voice-relay-secret');
  try {
    voiceSecretCache = fs.readFileSync(file, 'utf8').trim();
  } catch (_) { voiceSecretCache = ''; }
  if (!voiceSecretCache) {
    voiceSecretCache = crypto.randomBytes(32).toString('hex');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, voiceSecretCache, { mode: 0o600 });
    } catch (_) { /* rahasia proses saja */ }
  }
  return voiceSecretCache;
}
function voiceStateOf(uid, account) {
  const id = Number(uid);
  if (!voiceStateByUid.has(id)) {
    voiceStateByUid.set(id, {
      mic: !(account && account.ff22_mic_muted), // open mic default aktif
      speaker: !(account && account.ff22_speaker_muted)
    });
  }
  return voiceStateByUid.get(id);
}
function setMicMuted(accountOrUid, muted) {
  const uid = uidOf(accountOrUid);
  const st = voiceStateOf(uid, typeof accountOrUid === 'object' ? accountOrUid : null);
  st.mic = !muted;
  if (accountOrUid && typeof accountOrUid === 'object') {
    accountOrUid.ff22_mic_muted = !!muted;
  }
  logInfo(`[voice] uid=${uid} mic=${st.mic ? 'open' : 'mute'}`);
  return st;
}
function setSpeakerMuted(accountOrUid, muted) {
  const uid = uidOf(accountOrUid);
  const st = voiceStateOf(uid, typeof accountOrUid === 'object' ? accountOrUid : null);
  st.speaker = !muted;
  if (accountOrUid && typeof accountOrUid === 'object') {
    accountOrUid.ff22_speaker_muted = !!muted;
  }
  logInfo(`[voice] uid=${uid} speaker=${st.speaker ? 'on' : 'mute'}`);
  return st;
}
function signVoiceToken(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', voiceSecret())
    .update(body).digest('base64url');
  return `ffv1.${body}.${sig}`;
}
function verifyVoiceToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'ffv1') return null;
  const expect = crypto.createHmac('sha256', voiceSecret())
    .update(parts[1]).digest('base64url');
  const a = Buffer.from(parts[2]), b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!payload.uid || Number(payload.exp) < Date.now()) return null;
    return payload;
  } catch (_) { return null; }
}
/** Scope tim: anggota grup lobby; tanpa grup = diri sendiri saja. */
async function voiceTeamOf(account, opts = {}) {
  const uid = uidOf(account);
  if (Array.isArray(opts.teamUids) && opts.teamUids.length) {
    return [...new Set(opts.teamUids.map(Number).filter(Boolean))];
  }
  try {
    const group = await groupsMod().getByAccount(uid);
    const members = (group && group.members) || [];
    const ids = members.map((m) => Number(m.account_id)).filter(Boolean);
    if (ids.length) return [...new Set(ids)];
  } catch (_) { /* tanpa grup: scope diri */ }
  return uid ? [uid] : [];
}
/**
 * Token voice untuk GetAgoraToken: token Agora operator bila ada,
 * selain itu token relay LAN scope tim + relay UDP dinyalakan.
 * Balikan { token, mode, channel, team, mic, speaker }.
 */
async function issueVoiceToken(account, channelName, opts = {}) {
  const uid = uidOf(account);
  const channel = String(channelName || '').slice(0, 128) || `lobby-${uid}`;
  const st = voiceStateOf(uid, account);
  const team = await voiceTeamOf(account, opts);
  if (process.env.FF22_AGORA_TOKEN) {
    logInfo(`[voice] token uid=${uid} channel="${channel}" mode=agora-env scope=tim(${team.length}) mic=${st.mic ? 'open' : 'mute'} speaker=${st.speaker ? 'on' : 'mute'}`);
    return { token: String(process.env.FF22_AGORA_TOKEN), mode: 'agora-env',
      channel, team, mic: st.mic, speaker: st.speaker };
  }
  const token = signVoiceToken({
    uid, channel, team, mic: st.mic, speaker: st.speaker,
    exp: Date.now() + 4 * 3600 * 1000
  });
  const port = startVoiceRelay();
  logInfo(`[voice] token uid=${uid} channel="${channel}" mode=relay-lan scope=tim(${team.length}) mic=${st.mic ? 'open' : 'mute'} speaker=${st.speaker ? 'on' : 'mute'} relay=udp:${port || 'off'}`);
  return { token, mode: 'relay-lan', channel, team,
    mic: st.mic, speaker: st.speaker, relayPort: port };
}
// Frame relay: 'FFV1' + uint16 tokenLen + token + payload suara opaque.
// Balasan relay: 'FFV1' + uint32 senderUid + payload.
function encodeVoiceFrame(token, payload) {
  const t = Buffer.from(String(token), 'utf8');
  const head = Buffer.alloc(6);
  head.write('FFV1', 0, 'ascii');
  head.writeUInt16BE(t.length, 4);
  return Buffer.concat([head, t, Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '')]);
}
/**
 * Satu frame masuk: verifikasi token, catat peer, teruskan payload
 * hanya ke rekan satu scope tim (speaker on), tidak ke pengirim,
 * musuh, atau luar tim. Mic mute = frame dibuang. Balikan daftar
 * uid tujuan (untuk tes/log).
 */
function relayVoiceFrame(buf, rinfo, sock) {
  if (!Buffer.isBuffer(buf) || buf.length < 6
      || buf.toString('ascii', 0, 4) !== 'FFV1') return [];
  const tokenLen = buf.readUInt16BE(4);
  if (buf.length < 6 + tokenLen) return [];
  const payload = verifyVoiceToken(buf.toString('utf8', 6, 6 + tokenLen));
  if (!payload) return [];
  const uid = Number(payload.uid);
  const team = new Set((payload.team || []).map(Number));
  team.add(uid);
  voicePeers.set(uid, { address: rinfo.address, port: rinfo.port,
    team, channel: payload.channel, lastSeen: Date.now() });
  const audio = buf.slice(6 + tokenLen);
  if (!audio.length) return []; // frame registrasi/heartbeat
  if (!voiceStateOf(uid).mic) return []; // mic mute: tidak diteruskan
  const head = Buffer.alloc(8);
  head.write('FFV1', 0, 'ascii');
  head.writeUInt32BE(uid >>> 0, 4);
  const out = Buffer.concat([head, audio]);
  const sent = [];
  for (const [peerUid, peer] of voicePeers.entries()) {
    if (peerUid === uid || !team.has(peerUid)) continue;
    if (!voiceStateOf(peerUid).speaker) continue;
    if (Date.now() - peer.lastSeen > 60000) continue;
    try { sock.send(out, peer.port, peer.address); sent.push(peerUid); }
    catch (_) { /* peer hilang */ }
  }
  return sent;
}
function startVoiceRelay(portOverride) {
  if (String(process.env.FF22_VOICE_RELAY || '').toLowerCase() === 'off') return 0;
  if (voiceRelaySock) return voiceRelayPort;
  const port = Number(portOverride || process.env.FF22_VOICE_UDP_PORT || 10201);
  try {
    const dgram = require('dgram');
    voiceRelaySock = dgram.createSocket('udp4');
    voiceRelaySock.on('message', (buf, rinfo) => {
      try { relayVoiceFrame(buf, rinfo, voiceRelaySock); } catch (_) {}
    });
    voiceRelaySock.on('error', (e) => {
      logWarn(`[voice] relay UDP gagal: ${e.message}`);
      try { voiceRelaySock.close(); } catch (_) {}
      voiceRelaySock = null;
      voiceRelayPort = 0;
    });
    voiceRelayPort = port;
    // Tanpa unref: socket UDP unref tidak menerima frame (terbukti
    // tes runtime); proses server memang berumur panjang, relay
    // ditutup lewat stopVoiceRelay/_resetForTest.
    voiceRelaySock.bind(port, '0.0.0.0');
    logInfo(`[voice] relay LAN dengar udp:${port} (scope tim, open mic default)`);
    return port;
  } catch (e) {
    logWarn(`[voice] relay UDP tidak jalan: ${e.message}`);
    voiceRelaySock = null;
    voiceRelayPort = 0;
    return 0;
  }
}
function stopVoiceRelay() {
  if (voiceRelaySock) {
    try { voiceRelaySock.close(); } catch (_) {}
    voiceRelaySock = null;
    voiceRelayPort = 0;
  }
  voicePeers.clear();
}

// --- poller -------------------------------------------------------------------

async function pollInvites(account) {
  const uid = uidOf(account);
  const entry = online.get(uid);
  if (entry && entry.polling.invites) return null;
  if (entry) entry.polling.invites = true;
  try {
    const data = await api(account, 'GET', '/v1/lobby/invites');
    if (!data || !data.ok || !Array.isArray(data.invites)) return null;
    if (!pendingInvites.has(uid)) pendingInvites.set(uid, new Map());
    const byHost = pendingInvites.get(uid);
    const liveIds = new Set(data.invites.map((i) => String(i && i.id)));
    for (const [hostUid, inv] of [...byHost.entries()]) {
      if (!liveIds.has(String(inv.id))) byHost.delete(hostUid);
    }
    const seen = entry ? entry.seenInvites : new Set();
    const groups = groupsMod();
    const { EGroup } = protocolMod();
    for (const invite of data.invites) {
      if (!invite || invite.id == null || !invite.from_uid) continue;
      byHost.set(Number(invite.from_uid), invite);
      if (seen.has(String(invite.id))) continue;
      seen.add(String(invite.id));
      const mapIds = Array.isArray(invite.map_ids) && invite.map_ids.length
        ? invite.map_ids.map(Number) : [1];
      groups.pushToAccount(uid, EGroup.INVITE_NTF, 'tcp.GroupInviteNtf', {
        group_id: Number(invite.from_uid),
        inviter_info: groups.toMemberInfo({
          account_id: Number(invite.from_uid),
          nickname: invite.from_nickname || 'Player',
          level: Number(invite.from_level || invite.level || 1),
          head_pic: Number(invite.from_head_pic || invite.head_pic || 0),
          banner_id: Number(invite.from_banner_id || invite.banner_id || 0),
          ready: true,
          available_maps: mapIds
        }, mapIds),
        map_ids: mapIds,
        game_mode: Number(invite.game_mode || 1),
        group_mode: Number(invite.group_mode != null ? invite.group_mode : 0),
        match_mode: Number(invite.match_mode || 1),
        secret_code: ''
      });
      logInfo(`[social-cloud] undangan masuk uid=${uid} dari=${invite.from_uid} lobby=${invite.lobby_id}`);
    }
    return data.invites;
  } catch (_) {
    return null;
  } finally {
    if (entry) entry.polling.invites = false;
  }
}

async function pollLobbyState(account) {
  const uid = uidOf(account);
  const active = getActiveLobby(uid);
  if (!active) return null;
  const entry = online.get(uid);
  if (entry && entry.polling.lobby) return null;
  if (entry) entry.polling.lobby = true;
  try {
    const res = await apiRaw(account, 'GET',
      '/v1/lobby/state?lobby_id=' + encodeURIComponent(String(active.lobby_id)));
    if (!res) return null; // offline: cermin dipertahankan
    const lobby = res.data && res.data.lobby;
    const closed = res.status === 404 || res.status === 410
      || (lobby && ['closed', 'dismissed', 'ended'].includes(String(lobby.state)));
    if (closed) {
      await handleLobbyClosed(account, active.host_uid);
      return null;
    }
    if (!res.data || !res.data.ok || !lobby) return null;
    noteLobby(account, lobby);
    const mirrored = await mirrorRoster(account, lobby, true);
    if (mirrored && mirrored.closedForMe) {
      await handleLobbyClosed(account, active.host_uid);
      return null;
    }
    return lobby;
  } catch (_) {
    return null;
  } finally {
    if (entry) entry.polling.lobby = false;
  }
}

function intervalFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw == null) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n === 0 ? 0 : Math.max(100, n);
}

/** Gateway notify auth: mulai presence heartbeat + poll invite/lobby. */
function onGatewayAuth(account) {
  if (!enabled() || !account) return;
  const uid = uidOf(account);
  if (!uid) return;
  knownAccounts.set(uid, account);
  const existing = online.get(uid);
  if (existing) {
    existing.account = account;
    syncAccountExtras(account).catch(() => null);
    return;
  }
  const entry = {
    account,
    timers: [],
    seenInvites: new Set(),
    polling: { invites: false, lobby: false }
  };
  online.set(uid, entry);
  const presenceMs = intervalFromEnv('FF22_SOCIAL_PRESENCE_MS', 20000);
  const inviteMs = intervalFromEnv('FF22_SOCIAL_INVITE_POLL_MS', 5000);
  const lobbyMs = intervalFromEnv('FF22_SOCIAL_LOBBY_POLL_MS', 3000);
  const addTimer = (ms, fn) => {
    if (!ms) return;
    const t = setInterval(() => { fn(entry.account).catch(() => {}); }, ms);
    if (t.unref) t.unref();
    entry.timers.push(t);
  };
  addTimer(presenceMs, (acc) => postPresence(acc,
    getActiveLobby(uid) ? 'lobby' : 'online'));
  addTimer(inviteMs, pollInvites);
  addTimer(lobbyMs, pollLobbyState);
  (async () => {
    await ensureSession(account).catch(() => null);
    await postPresence(account, getActiveLobby(uid) ? 'lobby' : 'online')
      .catch(() => null);
    await pollInvites(account).catch(() => null);
    await pollLobbyState(account).catch(() => null);
    // Guild: selaraskan keanggotaan/antrean/undangan guild saat
    // login supaya account.clan (profil) segar; gagal = cache lokal.
    try {
      await require('./guild').syncMine(account).catch(() => null);
    } catch (_) { /* guild tidak memblokir lobby */ }
    try {
      await require('./settingsSync').flushQueue(account).catch(() => 0);
    } catch (_) { /* settings sync tidak memblokir lobby */ }
    // Replay/map/backsound cloud: antrean offline terkirim,
    // keadaan cloud digabung ke akun; gagal = lokal, lobby jalan.
    try {
      await syncAccountExtras(account).catch(() => null);
    } catch (_) { /* cloud-sync tidak memblokir lobby */ }
  })().catch(() => {});
}

/** Gateway notify putus: hentikan poller + presence idle. */
function onGatewayDisconnect(uidOrAccount) {
  const uid = uidOf(uidOrAccount);
  if (!uid) return;
  const entry = online.get(uid);
  if (entry) {
    for (const t of entry.timers) clearInterval(t);
    online.delete(uid);
  }
  if (!enabled()) return;
  const account = (uidOrAccount && typeof uidOrAccount === 'object')
    ? uidOrAccount : knownAccounts.get(uid);
  if (account) postPresence(account, 'idle', '').catch(() => {});
}

// Hanya untuk tes: bersihkan keadaan proses (timer/peta/cache identitas).
function _resetForTest() {
  for (const entry of online.values()) {
    for (const t of entry.timers) clearInterval(t);
  }
  online.clear();
  activeLobbies.clear();
  pendingInvites.clear();
  pendingCreates.clear();
  sessionInFlight.clear();
  profileSynced.clear();
  knownAccounts.clear();
  cloudReplaysByUid.clear();
  syncSignatures.clear();
  syncExtrasInFlight.clear();
  voiceStateByUid.clear();
  stopVoiceRelay();
  lastCloudOkAt = 0; lastCloudFailAt = 0; lastInternetProbeAt = 0;
  identityStore = null;
  cache = null;
}

module.exports = {
  enabled,
  getCached,
  refresh,
  mirrorChat,
  cacheFile,
  identityFile,
  ensureSession,
  api,
  apiRaw,
  postPresence,
  getFriends,
  cloudCreateLobby,
  ensureLobby,
  inviteToLobby,
  acceptInvite,
  declineInvite,
  joinLobby,
  leaveLobby,
  readyLobby,
  startLobby,
  findKnownLobbyId,
  getActiveLobby,
  getPendingInvite,
  pollInvites,
  pollLobbyState,
  onGatewayAuth,
  onGatewayDisconnect,
  uploadReplayMetadata,
  uploadReplaySoon,
  fetchReplayList,
  cachedReplays,
  refreshReplaysSoon,
  replayMetadataOf,
  syncDownloadedMaps,
  syncDownloadedMapsSoon,
  fetchDownloadedMaps,
  applyDownloadedMaps,
  backsoundStateOf,
  applyBacksoundState,
  syncBacksound,
  syncBacksoundSoon,
  fetchBacksound,
  restoreBacksound,
  isBacksoundId,
  flushCloudQueue,
  syncAccountExtras,
  internetState,
  probeInternetSoon,
  rankedNetLog,
  issueVoiceToken,
  verifyVoiceToken,
  encodeVoiceFrame,
  relayVoiceFrame,
  startVoiceRelay,
  stopVoiceRelay,
  setMicMuted,
  setSpeakerMuted,
  voiceStateOf,
  whenIdle,
  _resetForTest
};

'use strict';

/**
 * Guild (clan) lokal + cloud untuk server game FF22LAN.
 * Berkas IDENTIK di server-patch & server-minimal-gm (pola
 * socialCloud.js/_chatModeration.js).
 *
 * Protokol klien 1.70 yang terbukti ada (endpoint_map + proto):
 * CreateClan, RequestJoinClan, GetClanApplicantListByClanID,
 * InviteToClan, ApproveJoinClanInvitation, RemoveClanMember,
 * QuitClan, GetClanInfoByClanID, FuzzySearchClanByName,
 * GetClanMembers, ModifyClanInfo, ModifyClanName,
 * GetRandomClanList, DismissClan, GetClanNews — ditangani
 * handlers/ZGuildSocial.js. TIDAK ada endpoint klien untuk
 * promote/demote/transfer leader (OperateClan hanya
 * RemoveClanMember), jadi ketiganya lewat perintah chat /guild
 * (handlers/ChannelChat.js) yang terbukti jalan.
 *
 * Cloud: kontrak /v1/guild/* di social.hozinking.my.id memakai
 * sesi Ed25519 per uid yang sudah ada (socialCloud.apiRaw).
 * Offline-first: state lokal `guild-state.json` di folder data
 * adalah cache yang selalu terbaca; operasi tulis yang gagal
 * karena offline diterapkan lokal + diantre (queue) untuk
 * dikirim ulang saat cloud hidup lagi; penolakan cloud (4xx)
 * menggagalkan operasi secara jelas tanpa mengubah state.
 * Kegagalan guild tidak pernah memblokir lobby/BR.
 *
 * Batas kontrak cloud saat ini (dilaporkan ke induk):
 * - Tidak ada endpoint approve/decline pelamar: approve =
 *   seat lokal + POST /v1/guild/invite; pelamar yang sudah
 *   melamar otomatis menerima undangan itu saat sinkron.
 *   Decline pelamar hanya lokal.
 * - Tidak ada endpoint transfer/dismiss/rename: dicoba
 *   /v1/guild/transfer|dismiss|rename; bila 404/offline
 *   operasi lokal tetap berlaku dan antreannya dipertahankan
 *   sampai cloud menyediakan endpoint-nya.
 */

const fs = require('fs');
const path = require('path');

let moderation = null;
try { moderation = require('../tcp/_chatModeration'); } catch (_) { moderation = null; }

const ROLE_RANK = { member: 1, officer: 2, leader: 3 };
const MEMBER_TYPE = { member: 1, officer: 2, leader: 3 };
const CAPACITY = 50;
const NEWS_MAX = 50;
const QUEUE_MAX = 100;

function socialCloud() {
  try { return require('./socialCloud'); } catch (_) { return null; }
}
function censor(text, max) {
  let t = String(text == null ? '' : text)
    .replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  if (moderation && moderation.censorText) {
    try { t = moderation.censorText(t).text; } catch (_) { /* teks apa adanya */ }
  }
  return t;
}
function uidOf(account) {
  if (account == null) return 0;
  if (typeof account === 'number' || typeof account === 'string') {
    return Number(account) || 0;
  }
  return Number(account.uid || account.account_id || 0) || 0;
}
function nowSecs() { return Math.floor(Date.now() / 1000); }
function logInfo(msg) {
  try { require('../logger').info(msg); } catch (_) { /* diam */ }
}

// --- state lokal -------------------------------------------------------------

let state = null;
function dataDir() {
  return process.env.FF22_DATA_DIR || path.join(process.cwd(), 'data');
}
function stateFile() { return path.join(dataDir(), 'guild-state.json'); }
function loadState() {
  if (state) return state;
  try { state = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); }
  catch (_) { state = null; }
  if (!state || typeof state !== 'object') state = {};
  if (!state.guilds || typeof state.guilds !== 'object') state.guilds = {};
  if (!state.byUid || typeof state.byUid !== 'object') state.byUid = {};
  if (!state.applied || typeof state.applied !== 'object') state.applied = {};
  if (!state.invites || typeof state.invites !== 'object') state.invites = {};
  if (!Array.isArray(state.queue)) state.queue = [];
  if (!Array.isArray(state.dismissed)) state.dismissed = [];
  if (!Number.isFinite(state.seq)) state.seq = 0;
  return state;
}
function saveState() {
  try {
    const file = stateFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  } catch (_) { /* state gagal simpan != game gagal */ }
}
function _resetForTest() { state = null; }

// clan_id numerik untuk klien (uint64). Id cloud numerik dipakai
// apa adanya; id cloud non-numerik dipetakan deterministik supaya
// semua server menghasilkan clan_id yang sama untuk guild sama.
function numericId(raw) {
  const n = Number(raw);
  if (Number.isSafeInteger(n) && n > 0) return n;
  const s = String(raw || '');
  if (!s) return 0;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 700000000 + (h % 99999999);
}
function guildById(id) {
  const s = loadState();
  const n = numericId(id);
  if (n && s.guilds[String(n)]) return s.guilds[String(n)];
  for (const g of Object.values(s.guilds)) {
    if (g.cloud_id != null && String(g.cloud_id) === String(id)) return g;
  }
  return null;
}
function guildOf(uid) {
  const s = loadState();
  const gid = s.byUid[String(Number(uid))];
  return gid ? (s.guilds[String(gid)] || null) : null;
}
function memberOf(guild, uid) {
  if (!guild) return null;
  return (guild.members || []).find((m) => Number(m.uid) === Number(uid)) || null;
}
function roleOf(guild, uid) {
  const m = memberOf(guild, uid);
  return m ? m.role : null;
}
function normalizeRole(raw) {
  if (raw === 3 || raw === '3') return 'leader';
  if (raw === 2 || raw === 4 || raw === '2' || raw === '4') return 'officer';
  const r = String(raw || '').toLowerCase();
  if (r === 'leader' || r === 'captain' || r === 'owner') return 'leader';
  if (r === 'officer' || r === 'vice' || r === 'vice_captain'
      || r === 'deputy' || r === 'deputy_captain' || r === 'admin') return 'officer';
  return 'member';
}
function pushNews(guild, type, uid, text) {
  guild.news = Array.isArray(guild.news) ? guild.news : [];
  guild.news.unshift({ at: nowSecs(), type, uid: Number(uid) || 0, text: text || '' });
  guild.news = guild.news.slice(0, NEWS_MAX);
}
function rebuildIndex() {
  const s = loadState();
  s.byUid = {};
  for (const g of Object.values(s.guilds)) {
    for (const m of g.members || []) s.byUid[String(m.uid)] = g.id;
  }
}
function newLocalId() {
  const s = loadState();
  let id = Math.max(nowSecs(), Number(s.seq) + 1);
  while (s.guilds[String(id)]) id += 1;
  s.seq = id;
  return id;
}

// --- bentuk cloud -> lokal ---------------------------------------------------

function cloudGuildOf(data) {
  if (!data || typeof data !== 'object') return null;
  const g = data.guild || data.data || data;
  if (!g || typeof g !== 'object') return null;
  if (g.id == null && g.guild_id == null && !g.name && !g.clan_name) return null;
  return g;
}
function cloudMembersOf(data, g) {
  const rows = (g && g.members) || (data && data.members) || null;
  if (!Array.isArray(rows)) return null;
  return rows.map((m) => ({
    uid: Number(m && (m.uid != null ? m.uid
      : (m.account_id != null ? m.account_id : m.user_id))) || 0,
    nickname: String((m && (m.nickname || m.name)) || ''),
    level: Math.max(1, Number(m && m.level) || 1),
    role: normalizeRole(m && (m.role != null ? m.role : m.member_type)),
    joined_at: Number(m && (m.joined_at || m.join_at)) || 0
  })).filter((m) => m.uid > 0);
}
function cloudApplicantsOf(data, g) {
  const rows = (g && (g.applicants || g.applications))
    || (data && (data.applicants || data.applications)) || null;
  if (!Array.isArray(rows)) return null;
  return rows.map((a) => (typeof a === 'object' && a !== null)
    ? { uid: Number(a.uid != null ? a.uid : a.account_id) || 0,
        nickname: String(a.nickname || a.name || ''),
        level: Math.max(1, Number(a.level) || 1) }
    : { uid: Number(a) || 0, nickname: '', level: 1 })
    .filter((a) => a.uid > 0);
}

/** Gabungkan satu guild cloud ke state lokal; balikan guild lokal. */
function mergeCloudGuild(data, meUid, opts = {}) {
  const g = cloudGuildOf(data);
  if (!g) return null;
  const s = loadState();
  const cloudId = g.id != null ? g.id : g.guild_id;
  if (cloudId != null && loadState().dismissed
      .some((d) => String(d) === String(cloudId))) {
    return null; // guild dibubarkan lokal; cloud belum punya endpoint dismiss
  }
  let local = cloudId != null ? guildById(cloudId) : null;
  const name = censor(g.name || g.clan_name || '', 32);
  const leaderUid = Number(g.leader_uid != null ? g.leader_uid
    : (g.captain_id != null ? g.captain_id : g.owner_uid)) || 0;
  if (!local && meUid && leaderUid === Number(meUid) && name) {
    // Guild buatan sendiri saat offline: tempelkan cloud_id-nya.
    local = Object.values(s.guilds).find((x) => !x.cloud_id
      && x.leader_uid === Number(meUid) && x.name === name) || null;
  }
  if (!local) {
    const id = numericId(cloudId) || newLocalId();
    local = {
      id, cloud_id: cloudId != null ? cloudId : null,
      name: name || 'Guild', tag: '', description: '', announcement: '',
      leader_uid: leaderUid, created_at: Number(g.created_at || g.create_at) || nowSecs(),
      level: 1, capacity: CAPACITY, entry_type: 1,
      members: [], applicants: [], news: []
    };
    s.guilds[String(id)] = local;
  }
  if (cloudId != null) local.cloud_id = cloudId;
  if (name && !local.name_override) local.name = name;
  if (local.name_override && name === local.name_override) {
    delete local.name_override;
  }
  // Nilai kosong cloud tidak menimpa isian lokal (tag/deskripsi/
  // pengumuman bisa hanya ada lokal, mis. slogan ModifyClanInfo).
  if (g.tag) local.tag = censor(g.tag, 8);
  if (g.description) local.description = censor(g.description, 160);
  if (g.announcement) local.announcement = censor(g.announcement, 160);
  if (leaderUid) local.leader_uid = leaderUid;
  if (Number(g.level || g.clan_level)) local.level = Number(g.level || g.clan_level);
  if (Number(g.capacity)) local.capacity = Number(g.capacity);
  const members = cloudMembersOf(data, g);
  if (members) {
    // Anggota cloud otoritatif; pertahankan joined_at lokal bila ada.
    const prev = new Map((local.members || []).map((m) => [Number(m.uid), m]));
    local.members = members.map((m) => ({
      ...m,
      nickname: m.nickname || (prev.get(m.uid) || {}).nickname || '',
      joined_at: m.joined_at || (prev.get(m.uid) || {}).joined_at || nowSecs()
    }));
    const leader = local.members.find((m) => m.role === 'leader');
    if (leader) local.leader_uid = leader.uid;
    // Override role lokal (transfer yang endpoint cloud-nya belum
    // ada) tidak boleh tertimpa merge; dibersihkan bila cloud
    // sudah mencerminkannya.
    if (local.role_overrides) {
      const entries = Object.entries(local.role_overrides);
      const reflected = entries.every(([uid, role]) => {
        const m = local.members.find((x) => Number(x.uid) === Number(uid));
        return m && m.role === role;
      });
      if (reflected) {
        delete local.role_overrides;
      } else {
        for (const [uid, role] of entries) {
          const m = local.members.find((x) => Number(x.uid) === Number(uid));
          if (m) m.role = role;
          if (role === 'leader') local.leader_uid = Number(uid);
        }
      }
    }
    // Leader tidak lagi anggota (keluar/dibubarkan sisi cloud):
    // anggota peringkat tertinggi jadi leader lokal.
    if (opts.authoritative && local.members.length
        && !local.members.some((m) => Number(m.uid) === Number(local.leader_uid))) {
      const next = local.members.find((m) => m.role === 'officer')
        || local.members[0];
      next.role = 'leader';
      local.leader_uid = next.uid;
    }
  }
  const applicants = cloudApplicantsOf(data, g);
  if (applicants) local.applicants = applicants;
  rebuildIndex();
  saveState();
  return local;
}

// --- panggilan cloud -----------------------------------------------------------

/** { ok, offline, status, data } — tidak pernah throw. */
async function cloudCall(account, method, pathname, body) {
  const sc = socialCloud();
  if (!sc || !sc.enabled() || !uidOf(account)) {
    return { ok: false, offline: true, status: 0, data: null };
  }
  const res = await sc.apiRaw(account, method, pathname, body).catch(() => null);
  if (!res) return { ok: false, offline: true, status: 0, data: null };
  if (res.status >= 200 && res.status < 300) {
    return { ok: true, offline: false, status: res.status, data: res.data };
  }
  // 5xx = cloud sakit, perlakukan seperti offline (antre).
  const offline = res.status >= 500;
  return { ok: false, offline, status: res.status, data: res.data };
}
function cloudErrText(res, fallback) {
  const d = res && res.data;
  const msg = d && (d.error || d.message);
  return msg ? String(msg).slice(0, 120) : fallback;
}
function enqueue(uid, type, payload) {
  const s = loadState();
  s.queue.push({ uid: Number(uid), type, payload, at: nowSecs() });
  if (s.queue.length > QUEUE_MAX) s.queue = s.queue.slice(-QUEUE_MAX);
  saveState();
}
function hasQueued(uid, types) {
  return loadState().queue.some((q) => Number(q.uid) === Number(uid)
    && (!types || types.includes(q.type)));
}

/** Kirim ulang antrean operasi uid ini; berhenti saat offline. */
async function flushQueue(account) {
  const uid = uidOf(account);
  const s = loadState();
  if (!uid || !s.queue.length) return 0;
  let sent = 0;
  const keep = [];
  for (const q of s.queue) {
    if (Number(q.uid) !== uid) { keep.push(q); continue; }
    const p = q.payload || {};
    let res = null;
    try {
      if (q.type === 'create') {
        res = await cloudCall(account, 'POST', '/v1/guild/create', p.body);
        if (res.ok) {
          const g = guildById(p.guild_id);
          const cg = cloudGuildOf(res.data);
          if (g && cg && (cg.id != null || cg.guild_id != null)) {
            g.cloud_id = cg.id != null ? cg.id : cg.guild_id;
          }
          mergeCloudGuild(res.data, uid);
        }
      } else if (q.type === 'apply') {
        res = await cloudCall(account, 'POST', '/v1/guild/apply',
          { guild_id: p.cloud_id != null ? p.cloud_id : p.guild_id });
      } else if (q.type === 'invite') {
        res = await cloudCall(account, 'POST', '/v1/guild/invite', { uid: p.uid });
      } else if (q.type === 'accept' || q.type === 'decline') {
        let inviteId = p.invite_id;
        if (inviteId == null || String(inviteId).startsWith('local-')) {
          const inv = await fetchInvites(account);
          const hit = (inv || []).find((i) => Number(i.guild_id) === Number(p.guild_id));
          inviteId = hit ? hit.id : null;
        }
        if (inviteId == null) { keep.push(q); continue; }
        res = await cloudCall(account, 'POST',
          `/v1/guild/invite/${q.type}`, { invite_id: inviteId });
      } else if (q.type === 'leave') {
        res = await cloudCall(account, 'POST', '/v1/guild/leave', {});
      } else if (q.type === 'kick' || q.type === 'promote'
          || q.type === 'demote' || q.type === 'transfer') {
        res = await cloudCall(account, 'POST', q.type === 'transfer' ? '/v1/guild/transfer-leader' : `/v1/guild/${q.type}`, { uid: p.uid });
      } else if (q.type === 'announcement') {
        res = await cloudCall(account, 'POST', '/v1/guild/announcement',
          { text: p.text });
      } else if (q.type === 'dismiss') {
        res = await cloudCall(account, 'POST', '/v1/guild/disband', {});
      } else if (q.type === 'rename') {
        res = await cloudCall(account, 'POST', '/v1/guild/update',
          { name: p.name });
      }
    } catch (_) { res = null; }
    if (res && res.ok) { sent += 1; continue; }
    if (res && !res.offline && res.status !== 404) {
      // Ditolak cloud secara final: buang, state lokal berikutnya
      // diselaraskan oleh syncMine.
      logInfo(`[guild] antrean ${q.type} uid=${uid} ditolak cloud status=${res.status}`);
      continue;
    }
    keep.push(q); // offline / endpoint belum ada: coba lagi nanti
    if (res && res.offline) {
      // Cloud mati: sisa antrean uid ini tidak usah dicoba sekarang.
      for (const rest of s.queue.slice(s.queue.indexOf(q) + 1)) {
        if (Number(rest.uid) === uid && !keep.includes(rest)) keep.push(rest);
      }
      break;
    }
  }
  s.queue = keep;
  saveState();
  return sent;
}

async function fetchInvites(account) {
  const uid = uidOf(account);
  const res = await cloudCall(account, 'GET', '/v1/guild/invites');
  if (!res.ok) return null;
  const rows = (res.data && (res.data.invites || res.data.list)) || [];
  const invites = (Array.isArray(rows) ? rows : []).map((i) => {
    const g = (i && i.guild) || {};
    const rawGuildId = i.guild_id != null ? i.guild_id
      : (g.id != null ? g.id : g.guild_id);
    return {
      id: i.id != null ? i.id : i.invite_id,
      guild_id: numericId(rawGuildId),
      cloud_guild_id: rawGuildId != null ? rawGuildId : null,
      guild_name: censor(i.guild_name || g.name || g.clan_name || '', 32),
      from_uid: Number(i.from_uid || i.inviter_id || 0) || 0,
      created_at: Number(i.created_at) || 0
    };
  }).filter((i) => i.id != null && i.guild_id);
  loadState().invites[String(uid)] = invites;
  saveState();
  return invites;
}
function cachedInvites(uid) {
  const s = loadState();
  const cloud = s.invites[String(Number(uid))] || [];
  const local = [];
  for (const g of Object.values(s.guilds)) {
    for (const inv of g.local_invites || []) {
      if (Number(inv.uid) === Number(uid)) {
        local.push({
          id: inv.id, guild_id: g.id, cloud_guild_id: g.cloud_id,
          guild_name: g.name, from_uid: inv.from_uid,
          created_at: inv.created_at
        });
      }
    }
  }
  const seen = new Set(cloud.map((i) => `${i.guild_id}`));
  return cloud.concat(local.filter((i) => !seen.has(`${i.guild_id}`)));
}

/**
 * Selaraskan guild saya + undangan dari cloud (bila hidup).
 * Offline: state lokal apa adanya. Tidak pernah throw.
 * Balikan guild lokal saya atau null.
 */
async function syncMine(account) {
  const uid = uidOf(account);
  if (!uid) return null;
  try {
    await flushQueue(account).catch(() => 0);
    const res = await cloudCall(account, 'GET', '/v1/guild');
    if (res.ok) {
      const cg = cloudGuildOf(res.data);
      const cgId = cg && (cg.id != null ? cg.id : cg.guild_id);
      const dismissed = cgId != null && loadState().dismissed
        .some((d) => String(d) === String(cgId));
      if (cg && !dismissed) {
        mergeCloudGuild(res.data, uid, { authoritative: true });
      } else {
        // Cloud bilang saya tidak di guild mana pun: keluarkan dari
        // guild lokal yang sudah tersinkron (mis. di-kick server
        // lain), kecuali masih ada antrean buat/gabung saya.
        const mine = guildOf(uid);
        if (mine && mine.cloud_id != null
            && !hasQueued(uid, ['create', 'accept', 'apply'])) {
          mine.members = (mine.members || [])
            .filter((m) => Number(m.uid) !== uid);
          rebuildIndex();
          saveState();
        }
      }
    }
    const invites = await fetchInvites(account).catch(() => null);
    if (invites && invites.length && !guildOf(uid)) {
      // Pelamar yang disetujui leader menerima undangan cloud;
      // terima otomatis guild yang memang pernah dilamar.
      const applied = loadState().applied[String(uid)] || [];
      const hit = invites.find((i) => applied.includes(Number(i.guild_id)));
      if (hit) await acceptInvite(account, hit).catch(() => null);
    }
  } catch (_) { /* offline: cache lokal */ }
  const mine = guildOf(uid);
  if (mine && account && typeof account === 'object') applyToAccount(account);
  return mine;
}

/** Tulis guild ke account.clan supaya profil/login membacanya. */
function applyToAccount(account) {
  const uid = uidOf(account);
  if (!uid || !account || typeof account !== 'object') return false;
  const g = guildOf(uid);
  if (g) {
    const role = roleOf(g, uid) || 'member';
    account.clan = {
      id: g.id,
      name: g.name,
      role: role === 'leader' ? 'captain' : (role === 'officer' ? 'vice' : 'member'),
      rank: 0,
      points: 0,
      members: (g.members || []).map((m) => Number(m.uid)),
      level: g.level || 1,
      capacity: g.capacity || CAPACITY,
      captain_id: g.leader_uid || 0,
      announcement: g.announcement || '',
      slogan: g.tag || '',
      honor_point: 0,
      ff22_guild: true
    };
    return true;
  }
  if (account.clan && account.clan.ff22_guild) {
    account.clan = { id: 0, name: null, role: 'none', rank: 0, points: 0, members: [] };
    return true;
  }
  return false;
}

// --- operasi -------------------------------------------------------------------

function fail(error) { return { ok: false, error }; }
function done(guild, extra) {
  return { ok: true, guild: guild || null, ...(extra || {}) };
}

async function createGuild(account, opts = {}) {
  const uid = uidOf(account);
  if (!uid) return fail('Akun tidak dikenal.');
  await syncMine(account);
  if (guildOf(uid)) return fail('Kamu sudah tergabung di guild. Keluar dulu sebelum membuat guild baru.');
  const name = censor(opts.name, 32);
  const tag = censor(opts.tag, 8);
  const description = censor(opts.description, 160);
  const announcement = censor(opts.announcement, 160);
  if (!name) return fail('Nama guild kosong.');
  const entryType = Number(opts.entry_type) === 2 ? 2 : 1;
  const body = { name, tag, description };
  const res = await cloudCall(account, 'POST', '/v1/guild/create', body);
  if (!res.ok && !res.offline) {
    return fail(cloudErrText(res, 'Cloud menolak pembuatan guild.'));
  }
  let guild = res.ok ? mergeCloudGuild(res.data, uid) : null;
  if (!guild) {
    const s = loadState();
    const id = newLocalId();
    guild = {
      id, cloud_id: null, name, tag, description, announcement,
      leader_uid: uid, created_at: nowSecs(), level: 1,
      capacity: CAPACITY, entry_type: entryType,
      members: [], applicants: [], news: [], local_invites: []
    };
    s.guilds[String(id)] = guild;
    if (res.offline) enqueue(uid, 'create', { guild_id: id, body });
  }
  guild.entry_type = entryType;
  if (announcement && !guild.announcement) guild.announcement = announcement;
  if (!memberOf(guild, uid)) {
    guild.members = guild.members || [];
    guild.members.push({
      uid, nickname: String(account.nickname || ''), level: Number(account.level) || 1,
      role: 'leader', joined_at: nowSecs()
    });
  } else {
    memberOf(guild, uid).role = 'leader';
  }
  guild.leader_uid = uid;
  pushNews(guild, 2, uid, 'Guild dibuat');
  rebuildIndex();
  saveState();
  applyToAccount(account);
  logInfo(`[guild] buat uid=${uid} guild=${guild.id} cloud=${guild.cloud_id != null} antre=${res.offline}`);
  return done(guild, { queued: !!res.offline });
}

async function listGuilds(account, query) {
  const uid = uidOf(account);
  const q = String(query || '').trim();
  const res = await cloudCall(account, 'GET',
    '/v1/guild/list' + (q ? `?q=${encodeURIComponent(q)}` : ''));
  if (res.ok) {
    const rows = (res.data && (res.data.guilds || res.data.list
      || res.data.items)) || [];
    for (const row of Array.isArray(rows) ? rows : []) {
      mergeCloudGuild({ guild: row }, uid);
    }
  }
  const needle = q.toLowerCase();
  return Object.values(loadState().guilds)
    .filter((g) => !needle || g.name.toLowerCase().includes(needle)
      || String(g.tag || '').toLowerCase().includes(needle))
    .sort((a, b) => (b.members || []).length - (a.members || []).length);
}

async function applyGuild(account, guildId) {
  const uid = uidOf(account);
  if (!uid) return fail('Akun tidak dikenal.');
  await syncMine(account);
  if (guildOf(uid)) return fail('Kamu sudah tergabung di guild.');
  let guild = guildById(guildId);
  if (!guild) {
    await listGuilds(account, '').catch(() => []);
    guild = guildById(guildId);
  }
  if (!guild) return fail('Guild tidak ditemukan.');
  if ((guild.members || []).length >= (guild.capacity || CAPACITY)) {
    return fail('Guild sudah penuh.');
  }
  const res = await cloudCall(account, 'POST', '/v1/guild/apply',
    { guild_id: guild.cloud_id != null ? guild.cloud_id : guild.id });
  if (!res.ok && !res.offline) {
    return fail(cloudErrText(res, 'Cloud menolak lamaran.'));
  }
  if (res.offline) {
    enqueue(uid, 'apply', { guild_id: guild.id, cloud_id: guild.cloud_id });
  }
  const s = loadState();
  const applied = new Set(s.applied[String(uid)] || []);
  applied.add(Number(guild.id));
  s.applied[String(uid)] = [...applied];
  guild.applicants = guild.applicants || [];
  if (!guild.applicants.some((a) => Number(a.uid) === uid)) {
    guild.applicants.push({
      uid, nickname: String(account.nickname || ''),
      level: Number(account.level) || 1
    });
  }
  pushNews(guild, 1, uid, 'Melamar bergabung');
  saveState();
  // Entry AUTO: langsung masuk (cloud apply diasumsikan sama).
  if (Number(guild.entry_type) === 2) {
    seatMember(guild, account, 'member');
    applyToAccount(account);
    return done(guild, { joined: true, queued: !!res.offline });
  }
  logInfo(`[guild] lamar uid=${uid} guild=${guild.id} antre=${res.offline}`);
  return done(guild, { applied: true, queued: !!res.offline });
}

function seatMember(guild, accountOrUid, role) {
  const uid = uidOf(accountOrUid);
  guild.members = guild.members || [];
  let m = memberOf(guild, uid);
  if (!m) {
    m = {
      uid,
      nickname: (accountOrUid && accountOrUid.nickname) || '',
      level: Number(accountOrUid && accountOrUid.level) || 1,
      role: role || 'member', joined_at: nowSecs()
    };
    guild.members.push(m);
  } else if (role) {
    m.role = role;
  }
  guild.applicants = (guild.applicants || [])
    .filter((a) => Number(a.uid) !== uid);
  guild.local_invites = (guild.local_invites || [])
    .filter((i) => Number(i.uid) !== uid);
  const s = loadState();
  if (s.applied[String(uid)]) {
    s.applied[String(uid)] = s.applied[String(uid)]
      .filter((id) => Number(id) !== Number(guild.id));
  }
  rebuildIndex();
  saveState();
  return m;
}

async function inviteMember(account, toUid) {
  const uid = uidOf(account);
  const target = Number(toUid) || 0;
  await syncMine(account);
  const guild = guildOf(uid);
  if (!guild) return fail('Kamu belum punya guild.');
  if (ROLE_RANK[roleOf(guild, uid)] < ROLE_RANK.officer) {
    return fail('Hanya leader/officer yang bisa mengundang.');
  }
  if (!target || target === uid) return fail('UID tujuan tidak valid.');
  if (memberOf(guild, target)) return fail('Pemain itu sudah anggota guild ini.');
  const res = await cloudCall(account, 'POST', '/v1/guild/invite',
    { uid: target });
  if (!res.ok && !res.offline) {
    return fail(cloudErrText(res, 'Cloud menolak undangan.'));
  }
  if (res.offline) enqueue(uid, 'invite', { uid: target });
  guild.local_invites = guild.local_invites || [];
  if (!guild.local_invites.some((i) => Number(i.uid) === target)) {
    guild.local_invites.push({
      id: `local-${guild.id}-${target}`, uid: target,
      from_uid: uid, created_at: nowSecs()
    });
  }
  pushNews(guild, 3, target, 'Diundang bergabung');
  saveState();
  logInfo(`[guild] undang uid=${uid} -> ${target} guild=${guild.id} antre=${res.offline}`);
  return done(guild, { queued: !!res.offline });
}

async function acceptInvite(account, invite) {
  const uid = uidOf(account);
  if (!uid || !invite) return fail('Undangan tidak ditemukan.');
  if (guildOf(uid)) return fail('Kamu sudah tergabung di guild.');
  const isLocal = String(invite.id).startsWith('local-');
  let res = { ok: true, offline: false };
  if (!isLocal) {
    res = await cloudCall(account, 'POST', '/v1/guild/invite/accept',
      { invite_id: invite.id });
    if (!res.ok && !res.offline) {
      return fail(cloudErrText(res, 'Cloud menolak penerimaan undangan.'));
    }
    if (res.offline) {
      enqueue(uid, 'accept',
        { invite_id: invite.id, guild_id: invite.guild_id });
    }
  } else {
    enqueue(uid, 'accept',
      { invite_id: invite.id, guild_id: invite.guild_id });
    res = { ok: false, offline: true };
  }
  let guild = guildById(invite.guild_id);
  if (res.ok && res.data) guild = mergeCloudGuild(res.data, uid) || guild;
  if (!guild) {
    // Guild belum dikenal lokal: ambil dari cloud/list.
    await syncMine(account).catch(() => null);
    guild = guildById(invite.guild_id) || guildOf(uid);
  }
  if (!guild) {
    const s = loadState();
    guild = {
      id: Number(invite.guild_id), cloud_id: invite.cloud_guild_id,
      name: invite.guild_name || 'Guild', tag: '', description: '',
      announcement: '', leader_uid: invite.from_uid || 0,
      created_at: nowSecs(), level: 1, capacity: CAPACITY,
      entry_type: 1, members: [], applicants: [], news: [],
      local_invites: []
    };
    s.guilds[String(guild.id)] = guild;
  }
  seatMember(guild, account, 'member');
  pushNews(guild, 4, uid, 'Bergabung lewat undangan');
  saveState();
  applyToAccount(account);
  const s = loadState();
  if (s.invites[String(uid)]) {
    s.invites[String(uid)] = s.invites[String(uid)]
      .filter((i) => String(i.id) !== String(invite.id));
    saveState();
  }
  logInfo(`[guild] terima undangan uid=${uid} guild=${guild.id} antre=${res.offline}`);
  return done(guild, { queued: !!res.offline });
}

async function declineInvite(account, invite) {
  const uid = uidOf(account);
  if (!uid || !invite) return fail('Undangan tidak ditemukan.');
  const isLocal = String(invite.id).startsWith('local-');
  let queued = false;
  if (!isLocal) {
    const res = await cloudCall(account, 'POST', '/v1/guild/invite/decline',
      { invite_id: invite.id });
    if (!res.ok && !res.offline) {
      return fail(cloudErrText(res, 'Cloud menolak penolakan undangan.'));
    }
    if (res.offline) {
      enqueue(uid, 'decline',
        { invite_id: invite.id, guild_id: invite.guild_id });
      queued = true;
    }
  }
  const guild = guildById(invite.guild_id);
  if (guild) {
    guild.local_invites = (guild.local_invites || [])
      .filter((i) => Number(i.uid) !== uid);
    saveState();
  }
  const s = loadState();
  if (s.invites[String(uid)]) {
    s.invites[String(uid)] = s.invites[String(uid)]
      .filter((i) => String(i.id) !== String(invite.id));
    saveState();
  }
  return done(guild, { queued });
}

async function approveApplicant(account, applicantUid) {
  const uid = uidOf(account);
  const target = Number(applicantUid) || 0;
  await syncMine(account);
  const guild = guildOf(uid);
  if (!guild) return fail('Kamu belum punya guild.');
  if (ROLE_RANK[roleOf(guild, uid)] < ROLE_RANK.officer) {
    return fail('Hanya leader/officer yang bisa menyetujui pelamar.');
  }
  if (!target) return fail('UID pelamar tidak valid.');
  if (memberOf(guild, target)) return done(guild, { already: true });
  // Kontrak cloud tidak punya approve: undang pelamar; ia otomatis
  // menerima saat sinkron karena guild ini ada di daftar lamarannya.
  const res = await cloudCall(account, 'POST', '/v1/guild/invite',
    { uid: target });
  if (!res.ok && !res.offline) {
    return fail(cloudErrText(res, 'Cloud menolak persetujuan pelamar.'));
  }
  if (res.offline) enqueue(uid, 'invite', { uid: target });
  const applicant = (guild.applicants || [])
    .find((a) => Number(a.uid) === target) || { uid: target };
  seatMember(guild, applicant, 'member');
  pushNews(guild, 2, target, 'Lamaran disetujui');
  saveState();
  logInfo(`[guild] setujui pelamar uid=${uid} -> ${target} guild=${guild.id}`);
  return done(guild, { queued: !!res.offline });
}

async function declineApplicant(account, applicantUid) {
  const uid = uidOf(account);
  const target = Number(applicantUid) || 0;
  await syncMine(account);
  const guild = guildOf(uid);
  if (!guild) return fail('Kamu belum punya guild.');
  if (ROLE_RANK[roleOf(guild, uid)] < ROLE_RANK.officer) {
    return fail('Hanya leader/officer yang bisa menolak pelamar.');
  }
  guild.applicants = (guild.applicants || [])
    .filter((a) => Number(a.uid) !== target);
  saveState();
  return done(guild, { localOnly: true });
}

async function leaveGuild(account) {
  const uid = uidOf(account);
  await syncMine(account);
  const guild = guildOf(uid);
  if (!guild) return fail('Kamu belum tergabung di guild.');
  const role = roleOf(guild, uid);
  if (role === 'leader' && (guild.members || []).length > 1) {
    return fail('Leader harus transfer kepemimpinan dulu (/guild transfer <uid>) atau bubarkan guild.');
  }
  if (role === 'leader') return dismissGuild(account);
  const res = await cloudCall(account, 'POST', '/v1/guild/leave', {});
  if (!res.ok && !res.offline) {
    return fail(cloudErrText(res, 'Cloud menolak keluar guild.'));
  }
  if (res.offline) enqueue(uid, 'leave', {});
  guild.members = (guild.members || []).filter((m) => Number(m.uid) !== uid);
  pushNews(guild, 8, uid, 'Keluar dari guild');
  rebuildIndex();
  saveState();
  applyToAccount(account);
  logInfo(`[guild] keluar uid=${uid} guild=${guild.id} antre=${res.offline}`);
  return done(guild, { queued: !!res.offline });
}

async function dismissGuild(account) {
  const uid = uidOf(account);
  const guild = guildOf(uid);
  if (!guild) return fail('Kamu belum tergabung di guild.');
  if (roleOf(guild, uid) !== 'leader') {
    return fail('Hanya leader yang bisa membubarkan guild.');
  }
  const res = await cloudCall(account, 'POST', '/v1/guild/disband', {});
  let queued = false;
  if (!res.ok && (res.offline || res.status === 404)) {
    enqueue(uid, 'dismiss', {});
    queued = true;
  } else if (!res.ok) {
    return fail(cloudErrText(res, 'Cloud menolak pembubaran guild.'));
  }
  const s = loadState();
  if (queued) {
    s.dismissed.push(guild.cloud_id != null ? guild.cloud_id : guild.id);
  }
  delete s.guilds[String(guild.id)];
  rebuildIndex();
  saveState();
  applyToAccount(account);
  logInfo(`[guild] bubar uid=${uid} guild=${guild.id} antre=${queued}`);
  return done(null, { queued, dismissed: guild.id });
}

async function kickMember(account, targetUid) {
  const uid = uidOf(account);
  const target = Number(targetUid) || 0;
  await syncMine(account);
  const guild = guildOf(uid);
  if (!guild) return fail('Kamu belum punya guild.');
  const myRank = ROLE_RANK[roleOf(guild, uid)] || 0;
  const targetRole = roleOf(guild, target);
  if (!targetRole) return fail('Pemain itu bukan anggota guild ini.');
  if (target === uid) return fail('Tidak bisa kick diri sendiri; pakai /guild keluar.');
  if (targetRole === 'leader') return fail('Leader tidak bisa di-kick.');
  if (myRank < ROLE_RANK.officer
      || (myRank === ROLE_RANK.officer && targetRole === 'officer')) {
    return fail('Kamu tidak berhak kick anggota itu.');
  }
  const res = await cloudCall(account, 'POST', '/v1/guild/kick',
    { uid: target });
  if (!res.ok && !res.offline) {
    return fail(cloudErrText(res, 'Cloud menolak kick.'));
  }
  if (res.offline) enqueue(uid, 'kick', { uid: target });
  guild.members = (guild.members || [])
    .filter((m) => Number(m.uid) !== target);
  pushNews(guild, 7, target, 'Dikeluarkan dari guild');
  rebuildIndex();
  saveState();
  logInfo(`[guild] kick uid=${uid} -> ${target} guild=${guild.id} antre=${res.offline}`);
  return done(guild, { queued: !!res.offline });
}

async function changeRole(account, targetUid, kind) {
  const uid = uidOf(account);
  const target = Number(targetUid) || 0;
  await syncMine(account);
  const guild = guildOf(uid);
  if (!guild) return fail('Kamu belum punya guild.');
  if (roleOf(guild, uid) !== 'leader') {
    return fail('Hanya leader yang bisa promote/demote/transfer.');
  }
  const targetMember = memberOf(guild, target);
  if (!targetMember) return fail('Pemain itu bukan anggota guild ini.');
  if (target === uid) return fail('Tidak bisa mengubah role diri sendiri.');
  if (kind === 'promote' && targetMember.role !== 'member') {
    return fail('Pemain itu sudah officer/leader.');
  }
  if (kind === 'demote' && targetMember.role !== 'officer') {
    return fail('Hanya officer yang bisa di-demote.');
  }
  const res = await cloudCall(account, 'POST',
    kind === 'transfer' ? '/v1/guild/transfer-leader' : `/v1/guild/${kind}`,
    { uid: target });
  let queued = false;
  if (!res.ok && (res.offline || (kind === 'transfer' && res.status === 404))) {
    enqueue(uid, kind, { uid: target });
    queued = true;
  } else if (!res.ok) {
    return fail(cloudErrText(res, `Cloud menolak ${kind}.`));
  }
  if (kind === 'promote') targetMember.role = 'officer';
  if (kind === 'demote') targetMember.role = 'member';
  if (kind === 'transfer') {
    const me = memberOf(guild, uid);
    if (me) me.role = 'officer';
    targetMember.role = 'leader';
    guild.leader_uid = target;
    if (queued) {
      guild.role_overrides = { [uid]: 'officer', [target]: 'leader' };
    }
  }
  pushNews(guild, kind === 'transfer' ? 6 : 5, target,
    kind === 'promote' ? 'Naik jadi officer'
      : kind === 'demote' ? 'Turun jadi member' : 'Jadi leader baru');
  rebuildIndex();
  saveState();
  applyToAccount(account);
  logInfo(`[guild] ${kind} uid=${uid} -> ${target} guild=${guild.id} antre=${queued}`);
  return done(guild, { queued });
}

async function setAnnouncement(account, text, slogan) {
  const uid = uidOf(account);
  await syncMine(account);
  const guild = guildOf(uid);
  if (!guild) return fail('Kamu belum punya guild.');
  if (ROLE_RANK[roleOf(guild, uid)] < ROLE_RANK.officer) {
    return fail('Hanya leader/officer yang bisa mengubah pengumuman.');
  }
  let queued = false;
  if (text != null) {
    const clean = censor(text, 160);
    const res = await cloudCall(account, 'POST', '/v1/guild/announcement',
      { text: clean });
    if (!res.ok && !res.offline) {
      return fail(cloudErrText(res, 'Cloud menolak pengumuman.'));
    }
    if (res.offline) { enqueue(uid, 'announcement', { text: clean }); queued = true; }
    guild.announcement = clean;
    pushNews(guild, 5, uid, 'Pengumuman diperbarui');
  }
  if (slogan != null) guild.tag = censor(slogan, 8);
  saveState();
  applyToAccount(account);
  return done(guild, { queued });
}

async function renameGuild(account, name) {
  const uid = uidOf(account);
  await syncMine(account);
  const guild = guildOf(uid);
  if (!guild) return fail('Kamu belum punya guild.');
  if (roleOf(guild, uid) !== 'leader') {
    return fail('Hanya leader yang bisa mengganti nama guild.');
  }
  const clean = censor(name, 32);
  if (!clean) return fail('Nama guild kosong.');
  const res = await cloudCall(account, 'POST', '/v1/guild/update',
    { name: clean });
  let queued = false;
  if (!res.ok && (res.offline || res.status === 404)) {
    enqueue(uid, 'rename', { name: clean });
    queued = true;
  } else if (!res.ok) {
    return fail(cloudErrText(res, 'Cloud menolak ganti nama.'));
  }
  guild.name = clean;
  if (queued) guild.name_override = clean;
  saveState();
  applyToAccount(account);
  return done(guild, { queued });
}

// --- bentuk klien --------------------------------------------------------------

function toClanInfo(guild, region) {
  if (!guild) return {};
  const officers = (guild.members || []).filter((m) => m.role === 'officer');
  return {
    clan_id: Number(guild.id),
    clan_name: guild.name || '',
    create_at: Number(guild.created_at) || nowSecs(),
    captain_id: Number(guild.leader_uid) || 0,
    clan_level: Number(guild.level) || 1,
    capacity: Number(guild.capacity) || CAPACITY,
    member_num: (guild.members || []).length,
    entry_level: 1,
    entry_type: Number(guild.entry_type) === 2 ? 2 : 1,
    clan_logo: '',
    announcement: guild.announcement || guild.description || '',
    slogan: guild.tag || '',
    region: region || 'ID',
    misc: '{}',
    vice_captains: officers.map((m) => String(m.uid)).join(','),
    honor_point: 0,
    race_point: 0,
    last_gain_rp_at: 0,
    claim_rp_award_at: 0,
    area_id: 0,
    play_style: 0,
    entry_rank: 1,
    deputy_captain: officers.length ? Number(officers[0].uid) : 0,
    clan_arms: 0,
    clan_badge_id: 0,
    unlocked_clan_badge_infos: [],
    entry_cs_rank: 1
  };
}
function toClanNews(guild) {
  if (!guild) return [];
  return (guild.news || []).map((n) => ({
    type: Number(n.type) || 0,
    content: {
      account_id: Number(n.uid) || 0,
      member_type: MEMBER_TYPE[roleOf(guild, n.uid)] || 0,
      level: 1
    },
    update_time: Number(n.at) || nowSecs()
  }));
}

// --- perintah chat /guild --------------------------------------------------------
// Jalur terbukti untuk promote/demote/transfer (tidak ada endpoint
// klien) + cadangan semua operasi. Balikan teks balasan atau null
// bila bukan perintah guild.

const HELP = '[Guild] Perintah: /guild info | daftar | cari <nama> | '
  + 'buat <nama>|<tag>|<deskripsi> | lamar <id> | undang <uid> | '
  + 'undangan | terima | tolak | anggota | pelamar | setuju <uid> | '
  + 'tolaklamaran <uid> | keluar | kick <uid> | promote <uid> | '
  + 'demote <uid> | transfer <uid> | umum <teks> | bubar';

function guildSummary(guild, uid) {
  if (!guild) return '[Guild] Kamu belum tergabung di guild. /guild daftar untuk melihat guild, /guild buat <nama>|<tag>|<deskripsi> untuk membuat.';
  const role = roleOf(guild, uid) || '-';
  return `[Guild] ${guild.name}${guild.tag ? ` [${guild.tag}]` : ''} `
    + `(id ${guild.id}) leader=${guild.leader_uid} anggota=${(guild.members || []).length}/${guild.capacity || CAPACITY} `
    + `role kamu=${role}`
    + (guild.announcement ? ` | Pengumuman: ${guild.announcement}` : '')
    + (guild.description ? ` | ${guild.description}` : '');
}

async function handleChatCommand(account, content) {
  const text = String(content || '').trim();
  const m = /^\/(guild|clan)\b\s*(.*)$/i.exec(text);
  if (!m) return null;
  const uid = uidOf(account);
  if (!uid) return '[Guild] Akun tidak dikenal.';
  const rest = (m[2] || '').trim();
  const sp = rest.indexOf(' ');
  const sub = (sp === -1 ? rest : rest.slice(0, sp)).toLowerCase();
  const arg = sp === -1 ? '' : rest.slice(sp + 1).trim();
  const argUid = Number(arg.split(/\s+/)[0]) || 0;
  try {
    switch (sub) {
      case '': case 'info': case 'saya': {
        const g = await syncMine(account);
        return guildSummary(g, uid);
      }
      case 'bantuan': case 'help': return HELP;
      case 'daftar': case 'list': {
        const rows = await listGuilds(account, '');
        if (!rows.length) return '[Guild] Belum ada guild. Buat: /guild buat <nama>|<tag>|<deskripsi>';
        return '[Guild] ' + rows.slice(0, 10).map((g) =>
          `${g.id} ${g.name}${g.tag ? ` [${g.tag}]` : ''} (${(g.members || []).length} anggota)`).join(' | ');
      }
      case 'cari': case 'search': {
        const rows = await listGuilds(account, arg);
        if (!rows.length) return `[Guild] Tidak ada guild cocok "${arg}".`;
        return '[Guild] ' + rows.slice(0, 10).map((g) =>
          `${g.id} ${g.name}${g.tag ? ` [${g.tag}]` : ''} (${(g.members || []).length} anggota)`).join(' | ');
      }
      case 'buat': case 'create': {
        const parts = arg.split('|').map((x) => x.trim());
        const r = await createGuild(account, {
          name: parts[0] || '', tag: parts[1] || '',
          description: parts[2] || ''
        });
        return r.ok ? `[Guild] Guild "${r.guild.name}" dibuat (id ${r.guild.id})${r.queued ? ' — offline, antre sinkron cloud' : ''}.`
          : `[Guild] Gagal: ${r.error}`;
      }
      case 'lamar': case 'apply': case 'join': {
        const r = await applyGuild(account, argUid);
        if (!r.ok) return `[Guild] Gagal: ${r.error}`;
        return r.joined ? `[Guild] Kamu bergabung ke "${r.guild.name}".`
          : `[Guild] Lamaran ke "${r.guild.name}" terkirim${r.queued ? ' (offline, antre sinkron)' : ''}. Tunggu persetujuan leader/officer.`;
      }
      case 'undang': case 'invite': {
        const r = await inviteMember(account, argUid);
        return r.ok ? `[Guild] Undangan terkirim ke uid ${argUid}${r.queued ? ' (offline, antre sinkron)' : ''}.`
          : `[Guild] Gagal: ${r.error}`;
      }
      case 'undangan': case 'invites': {
        await syncMine(account);
        const inv = cachedInvites(uid);
        if (!inv.length) return '[Guild] Tidak ada undangan guild.';
        return '[Guild] Undangan: ' + inv.map((i) =>
          `${i.guild_name || i.guild_id} (id ${i.guild_id}) dari ${i.from_uid}`).join(' | ')
          + '. Balas /guild terima atau /guild tolak.';
      }
      case 'terima': case 'accept': {
        await syncMine(account);
        const inv = cachedInvites(uid);
        const hit = argUid
          ? inv.find((i) => Number(i.guild_id) === argUid
              || Number(i.from_uid) === argUid)
          : inv[0];
        if (!hit) return '[Guild] Tidak ada undangan yang cocok.';
        const r = await acceptInvite(account, hit);
        return r.ok ? `[Guild] Kamu bergabung ke "${r.guild.name}".`
          : `[Guild] Gagal: ${r.error}`;
      }
      case 'tolak': case 'decline': {
        await syncMine(account);
        const inv = cachedInvites(uid);
        const hit = argUid
          ? inv.find((i) => Number(i.guild_id) === argUid
              || Number(i.from_uid) === argUid)
          : inv[0];
        if (!hit) return '[Guild] Tidak ada undangan yang cocok.';
        const r = await declineInvite(account, hit);
        return r.ok ? '[Guild] Undangan ditolak.' : `[Guild] Gagal: ${r.error}`;
      }
      case 'anggota': case 'members': {
        const g = await syncMine(account);
        if (!g) return guildSummary(null, uid);
        return `[Guild] Anggota ${g.name}: ` + (g.members || []).map((x) =>
          `${x.nickname || x.uid} (${x.uid}, ${x.role})`).join(', ');
      }
      case 'pelamar': case 'applicants': {
        const g = await syncMine(account);
        if (!g) return guildSummary(null, uid);
        const rows = g.applicants || [];
        if (!rows.length) return '[Guild] Tidak ada pelamar.';
        return '[Guild] Pelamar: ' + rows.map((a) =>
          `${a.nickname || a.uid} (${a.uid})`).join(', ')
          + '. /guild setuju <uid> atau /guild tolaklamaran <uid>.';
      }
      case 'setuju': case 'approve': {
        const r = await approveApplicant(account, argUid);
        return r.ok ? `[Guild] Pelamar ${argUid} diterima jadi anggota.`
          : `[Guild] Gagal: ${r.error}`;
      }
      case 'tolaklamaran': {
        const r = await declineApplicant(account, argUid);
        return r.ok ? `[Guild] Lamaran ${argUid} ditolak.`
          : `[Guild] Gagal: ${r.error}`;
      }
      case 'keluar': case 'leave': case 'quit': {
        const r = await leaveGuild(account);
        return r.ok ? `[Guild] Kamu keluar dari guild${r.queued ? ' (offline, antre sinkron)' : ''}.`
          : `[Guild] Gagal: ${r.error}`;
      }
      case 'bubar': case 'dismiss': {
        const r = await dismissGuild(account);
        return r.ok ? '[Guild] Guild dibubarkan.' : `[Guild] Gagal: ${r.error}`;
      }
      case 'kick': {
        const r = await kickMember(account, argUid);
        return r.ok ? `[Guild] Anggota ${argUid} dikeluarkan.`
          : `[Guild] Gagal: ${r.error}`;
      }
      case 'promote': case 'demote': case 'transfer': {
        const r = await changeRole(account, argUid, sub);
        return r.ok ? `[Guild] ${sub} ${argUid} berhasil${r.queued ? ' (antre sinkron cloud)' : ''}.`
          : `[Guild] Gagal: ${r.error}`;
      }
      case 'umum': case 'pengumuman': case 'announcement': {
        const r = await setAnnouncement(account, arg);
        return r.ok ? '[Guild] Pengumuman diperbarui.' : `[Guild] Gagal: ${r.error}`;
      }
      default:
        return HELP;
    }
  } catch (e) {
    logInfo(`[guild] perintah chat uid=${uid} gagal: ${e.message}`);
    return '[Guild] Terjadi kesalahan, coba lagi.';
  }
}

module.exports = {
  censor,
  guildById,
  guildOf,
  memberOf,
  roleOf,
  MEMBER_TYPE,
  syncMine,
  flushQueue,
  fetchInvites,
  cachedInvites,
  applyToAccount,
  createGuild,
  listGuilds,
  applyGuild,
  inviteMember,
  acceptInvite,
  declineInvite,
  approveApplicant,
  declineApplicant,
  leaveGuild,
  dismissGuild,
  kickMember,
  changeRole,
  setAnnouncement,
  renameGuild,
  toClanInfo,
  toClanNews,
  handleChatCommand,
  stateFile,
  _resetForTest
};

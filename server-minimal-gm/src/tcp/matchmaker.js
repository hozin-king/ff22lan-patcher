'use strict';

/**
 * Shared matchmaker (HA / leader-elected).
 *
 * The queue lives in REDIS (hash `mmqueue`: accountId -> {node, mode, joinedAt}) so
 * EVERY gateway instance feeds ONE queue. The gateway process only enqueues/cancels
 * here (no local tick); a dedicated matchmaker service (src/servers/matchmaker.js)
 * calls startService() to run the tick: it forms matches, allocates a fleet instance
 * (see fleet.js), and pushes each player's MatchmakingSussNtf to their OWNING gateway
 * via gw.push (routed by presence).
 *
 * HA: you may run MULTIPLE matchmaker replicas. They contend for a Redis lease
 * (`mm:leader`); exactly ONE is the ACTIVE processor at a time and the rest stand by.
 * If the active one dies, the lease expires (MM_LEASE_MS) and a standby takes over —
 * no split-brain (the tick is gated on holding the lease) and no SPOF. A slow tick can
 * outlive the lease, so a formed match still claims its players atomically via HDEL,
 * which the takeover leader also respects (claimed players are already off the queue).
 *
 * Tune with MM_MIN_PLAYERS / MM_TIMEOUT_MS / MM_TICK_MS / MM_MATCH_SIZE / MM_LEASE_MS.
 *
 * OVERLAY Minimal+GM (antrean Play BR Ranked LAN): salinan server asli
 * dengan satu jalur diubah — Play BR Ranked (game_mode 1, match_mode 2)
 * dari host+guest yang sama-sama masuk server host membentuk antrean
 * bersama tanpa room code, bucket PER MAP final (difficulty 0,
 * group_mode 0): Bermuda klasik, atau Bermuda Remastered kandidat
 * map5 NeoParadise / map21 NeoParadise_MAX hanya bila pilihan
 * TUNGGAL klien dan map itu ada di available_maps (pack sudah
 * terdownload client-side). Guest belum download -> fallback Bermuda
 * tercatat, tidak dipaksa masuk scene yang tidak ia punya. Jendela tunggu
 * settle 2 dtk / batas keras 10 dtk / solo 10 dtk memberi guest
 * kesempatan menekan Play sesudah host; tiap manusia non-party dapat
 * team sendiri (musuh, bukan rekan, bukan team=0); bot matchserver
 * mengisi sisanya (MATCH_BOT=1, target total 42 bawaan binary).
 * Party/groupstart tetap satu team. Mode lain tidak berubah.
 * Sakelar mati: FF22_BR_RANKED_LAN_QUEUE=0.
 *
 * Batas jujur Remastered: matchserver hanya punya world/nav Bermuda
 * klasik; menghormati map5/21 berarti token/suss membawa map_id itu
 * agar klien memuat scene Remastered-nya, BUKAN bukti world/bot/loot
 * Remastered playable. Picker + download pack murni client-side,
 * tidak ada kartu menu baru. Log ringkas satu baris [map] per antre:
 * map_ids/available_maps/candidates/final/fallback/reason.
 */

const crypto = require('crypto');
const http = require('http');
const https = require('https');
const os = require('os');
const logger = require('../logger');
const config = require('../../config/default');
const jwt = require('../utils/jwt');
const { normalizeAccountRank } = require('../db/rank');
const { levelForExp } = require('../db/level');
const { getLocalIp } = require('../utils/address');
const { EProtocol, EMatchmaking } = require('./protocol');
const { lookup } = require('../protocol/protos');
const fleet = require('./fleet');
const groups = require('./groups');
const { getBus } = require('../bus/instance');
const { getRepo } = require('../db/repo');
const { selectedProfile } = require('../handlers/_shared');
const { logEvent } = require('../utils/eventLog');

const MIN_PLAYERS = Number(process.env.MM_MIN_PLAYERS || 2);    // form a match at N players...
const TIMEOUT_MS = Number(process.env.MM_TIMEOUT_MS || 10000);  // ...or after this wait
const TICK_MS = Number(process.env.MM_TICK_MS || 1000);         // service poll period (Redis-backed queue)
const MATCH_SIZE = Number(process.env.MM_MATCH_SIZE || 8);     // CS cap
const BR_MATCH_SIZE = Number(process.env.MM_BR_MATCH_SIZE || 48); // Battle Royale cap
const LEASE_MS = Number(process.env.MM_LEASE_MS || 15000);      // leader lease TTL (failover time upper-bound)
const RENEW_MS = Math.max(1000, Math.floor(LEASE_MS / 3));      // renew the lease well within its TTL
const QUEUE_KEY = 'mmqueue';   // Redis hash: accountId -> JSON { node, mode, joinedAt }
const SEQ_KEY = 'mm:matchseq'; // Redis INCR: globally-unique, monotonic, restart-safe match id
const LOCK_KEY = 'mm:leader';  // Redis lease: the ACTIVE matchmaker holds this (leader election)
const BR_RANKED_LAN_QUEUE = process.env.FF22_BR_RANKED_LAN_QUEUE !== '0';
const BR_RANKED_SETTLE_MS = Number(process.env.FF22_BR_RANKED_SETTLE_MS || 2000);
const BR_RANKED_MAX_WAIT_MS = Number(process.env.FF22_BR_RANKED_MAX_WAIT_MS || 10000);
const BR_RANKED_SOLO_WAIT_MS = Number(process.env.FF22_BR_RANKED_SOLO_WAIT_MS || 10000);
const BR_RANKED_AVG_WAIT_SEC = Math.ceil(BR_RANKED_MAX_WAIT_MS / 1000);
const BR_RANKED_MAX_HUMANS = 14; // di bawah nomor team bot pertama (15)
const BR_TOTAL_ENTITIES = 42;    // target total bawaan matchserver (MATCH_BOT=1)

// Jalur internet Garena (audit 20 Des 2026): yang benar-benar memakai
// server asli Garena saat online adalah unduhan resource (cdn_url di
// version.js asli -> dl.cdn.freefiremobile.com) dan social Cloudflare.
// Match Training/BR TIDAK bisa masuk server Garena: akun lokal +
// klien 1.70 ditolak endpoint klien regional (clientbp.ggblueshark.com
// dsb. butuh auth/proto versi resmi), jadi match tetap matchserver
// bawaan FF22LAN di host lokal/LAN (MATCH_PUBLIC_HOST=127.0.0.1).
// Probe CDN di bawah hanya bukti online/offline untuk log handoff,
// tidak pernah memblokir antrean dan tidak mengubah alamat match.
const GARENA_CDN_URL = process.env.FF22_GARENA_CDN_URL
  || 'https://dl.cdn.freefiremobile.com/live/ABHotUpdates/';
let garenaProbe = { at: 0, ok: null, pending: null };
function probeGarenaCdn(url) {
  const target = url || GARENA_CDN_URL;
  const now = Date.now();
  if (!url && garenaProbe.ok !== null && now - garenaProbe.at < 30000) {
    return Promise.resolve(garenaProbe.ok);
  }
  if (!url && garenaProbe.pending) return garenaProbe.pending;
  const pending = new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (!url) garenaProbe = { at: Date.now(), ok, pending: null };
      resolve(ok);
    };
    try {
      const lib = target.startsWith('http://') ? http : https;
      const req = lib.request(target, { method: 'HEAD', timeout: 2500 }, (res) => {
        res.resume();
        finish(true); // server asli menjawab (status apa pun = online)
      });
      req.on('timeout', () => { req.destroy(); finish(false); });
      req.on('error', () => finish(false));
      req.end();
    } catch (e) {
      finish(false);
    }
  });
  if (!url) garenaProbe.pending = pending;
  return pending;
}

const BERMUDA_MAP = 1;
const REMASTERED_MAPS = Object.freeze([5, 21]); // NeoParadise, NeoParadise_MAX

function sanitizeMapIds(list) {
  const out = [];
  for (const v of (Array.isArray(list) ? list : [])) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0 && n !== 99 && !out.includes(n)) out.push(n);
  }
  return out;
}

// Keputusan map BR murni (tanpa antrean) untuk tes. availableLists:
// daftar available_maps per anggota party (kosong = tidak lapor,
// tidak memveto); tanpa itu dipakai mode.available_maps sendiri.
// Hanya pilihan TUNGGAL 5/21 yang sudah terdownload semua anggota
// yang lolos; selain itu Bermuda klasik. Tidak pernah mengarang
// dukungan world Remastered di matchserver.
function resolveBermudaChoice(mode, availableLists) {
  const m = mode || {};
  const choice = sanitizeMapIds(m.map_ids).length
    ? sanitizeMapIds(m.map_ids)
    : [Number(m.map_id) || BERMUDA_MAP];
  let reported = null; // null = tidak ada yang lapor available_maps
  const lists = Array.isArray(availableLists) && availableLists.length
    ? availableLists : [m.available_maps];
  for (const l of lists) {
    const clean = sanitizeMapIds(l);
    if (!clean.length) continue;
    reported = reported === null ? [...clean]
      : reported.filter((id) => clean.includes(id));
  }
  const available = reported || [];
  const single = choice.length === 1 ? choice[0] : 0;
  if (REMASTERED_MAPS.includes(single)) {
    if (reported && reported.includes(single)) {
      return { map_ids: choice, available_maps: available,
        candidates: [single], final: single, fallback: false,
        reason: 'remastered-downloaded' };
    }
    return { map_ids: choice, available_maps: available,
      candidates: [], final: BERMUDA_MAP, fallback: true,
      reason: reported ? 'remastered-not-downloaded' : 'available-not-reported' };
  }
  if (single === BERMUDA_MAP) {
    return { map_ids: choice, available_maps: available,
      candidates: [BERMUDA_MAP], final: BERMUDA_MAP, fallback: false,
      reason: 'bermuda-classic' };
  }
  return { map_ids: choice, available_maps: available,
    candidates: [BERMUDA_MAP], final: BERMUDA_MAP, fallback: true,
    reason: choice.length > 1 ? 'multi-choice-bermuda' : 'unsupported-map-bermuda' };
}

function logMapChoice(where, uid, r) {
  logger.info(`[map] ${where} uid=${uid} map_ids=[${r.map_ids.join(',')}] `
    + `available_maps=[${r.available_maps.join(',')}] candidates=[${r.candidates.join(',')}] `
    + `final=${r.final} fallback=${r.fallback} reason=${r.reason}`);
  try {
    logEvent('matchmaking', 'map-start', {
      uid: Number(uid) || 0, map_ids: r.map_ids,
      available_maps: r.available_maps, candidates: r.candidates,
      final: r.final, fallback: r.fallback, reason: r.reason
    });
  } catch (_) { /* log tidak memblokir antrean */ }
}

// Kanonikkan mode BR: map_id = final, pilihan/available/candidates
// dipertahankan untuk log + formMatch. Ranked juga difficulty/
// group_mode 0 seperti sebelumnya (bucket per map final).
function canonicalBRMode(rawMode, availableLists) {
  const mode = { ...(rawMode || {}) };
  if (Number(mode.game_mode) !== 1) return mode;
  const r = resolveBermudaChoice(mode, availableLists);
  mode.map_id = r.final;
  mode.map_ids = r.map_ids;
  mode.available_maps = r.available_maps;
  mode.candidates = r.candidates;
  mode.fallback = r.fallback;
  mode.map_reason = r.reason;
  if (isBRRankedLan(mode)) { mode.difficulty = 0; mode.group_mode = 0; }
  return mode;
}

function isBRRankedLan(mode) {
  return BR_RANKED_LAN_QUEUE && Number(mode && mode.game_mode) === 1
    && Number(mode && mode.match_mode) === 2;
}

// Keputusan formasi murni (tanpa timer) untuk antrean BR Ranked LAN.
// entries terurut joinedAt naik. Bentuk match bila batas keras tercapai,
// atau >=2 manusia dan manusia terakhir sudah settle, atau solo
// melewati solo-wait. Retry START tidak menggeser joinedAt (enqueue).
function decideBRRankedForm(entries, now, cfg) {
  const c = cfg || {};
  const settle = Number(c.settleMs != null ? c.settleMs : BR_RANKED_SETTLE_MS);
  const maxWait = Number(c.maxWaitMs != null ? c.maxWaitMs : BR_RANKED_MAX_WAIT_MS);
  const soloWait = Number(c.soloWaitMs != null ? c.soloWaitMs : BR_RANKED_SOLO_WAIT_MS);
  if (!Array.isArray(entries) || !entries.length) return false;
  const first = Number(entries[0].joinedAt) || now;
  const last = Number(entries[entries.length - 1].joinedAt) || first;
  if (now - first >= maxWait) return true;
  if (entries.length >= 2) return now - last >= settle;
  return now - first >= soloWait;
}

// Address handed to the client for the UDP match server. In Docker the old
// getLocalIp() fallback can return the container address (172.x/10.x), which is
// unreachable from the phone. Prefer the explicit public match host first; only
// fall back to interface discovery when the operator intentionally leaves it unset.
let host = process.env.MATCH_PUBLIC_HOST || process.env.MATCH_ADVERTISE ||
  process.env.SERVER_PUBLIC_HOST || process.env.PUBLIC_IP || '';
if (!host) {
  getLocalIp().then((ip) => { if (ip) host = ip; }).catch(() => {});
}

const modeKey = (m) => {
  // Bucket ranked per map final: host/guest pilihan sama (dan sama-sama
  // sudah download Remastered) satu bucket; guest belum download
  // jatuh bucket Bermuda, tidak dicampur paksa.
  if (isBRRankedLan(m)) return `2:1:${resolveBermudaChoice(m).final}:0:0`;
  const gm = Number(m.game_mode || 0);
  const grp = gm === 1 ? Number(m.group_mode || 0) : 0;
  return `${m.match_mode}:${gm}:${m.map_id}:${m.difficulty || 0}:${grp}`;
};

function staticAddr() {
  const matchHost = (config.domains && config.domains.match) || host;
  const port = (config.protocol && config.protocol.gameServerPort) || '10100';
  if (!matchHost || /^(127\.|0\.0\.0\.0|localhost$)/i.test(matchHost)) {
    logger.warn(`[mm] no public MATCH_PUBLIC_HOST configured; static match address would be ${matchHost || '<empty>'}:${port}`);
  }
  return `${matchHost || '127.0.0.1'}:${port}`;
}

// Alamat LAN host dari antarmuka jaringan (hotspot/wifi), untuk entri
// party yang tidak membawa advertiseHost per anggota: handler
// GroupStart asli hanya tahu socket kapten, jadi guest party dulu
// jatuh ke staticAddr() yang saat offline = 127.0.0.1 (guest menembak
// HP-nya sendiri, match tidak pernah masuk). IP LAN host bisa
// dijangkau guest DAN host sendiri. Murni untuk tes: interfaces
// berbentuk os.networkInterfaces().
function pickLanAddress(interfaces) {
  const ifaces = interfaces || os.networkInterfaces();
  const candidates = [];
  for (const list of Object.values(ifaces || {})) {
    for (const info of (list || [])) {
      if (!info || info.internal) continue;
      if (info.family !== 'IPv4' && info.family !== 4) continue;
      const ip = String(info.address || '');
      if (/^192\.168\./.test(ip)) candidates.push([0, ip]);
      else if (/^10\./.test(ip)) candidates.push([1, ip]);
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) candidates.push([2, ip]);
    }
  }
  candidates.sort((a, b) => a[0] - b[0]);
  return candidates.length ? candidates[0][1] : '';
}

// --- gateway-facing API: write the SHARED queue (no local tick) -------------

function enqueue(account, _gateway, rawMode, partyId = 0, advertiseHost = '') {
  // v2.34 full offline: alamat matchserver untuk klien ini = alamat
  // lokal socket TCP-nya sendiri (host solo 127.0.0.1, guest IP LAN
  // host). Tanpa internet, tanpa getLocalIp, tanpa pin 127 untuk guest.
  const advHost = String(advertiseHost || '').replace(/^::ffff:/, '');
  const accountId = account.uid || account.account_id;
  const bus = getBus();
  if (!bus || !accountId) return Promise.resolve();
  const mode = canonicalBRMode(rawMode);
  if (Number(mode.game_mode) === 1) {
    logMapChoice('enqueue', accountId, resolveBermudaChoice(mode));
  }
  // Retry START klien tidak boleh menggeser joinedAt: jendela tunggu
  // BR Ranked dihitung dari Play pertama, bukan retry terakhir.
  // Promise dikembalikan + handler meng-await: tanpa itu START lalu
  // CANCEL cepat membuat hdel jalan sebelum hset (yang menunggu hget)
  // dan antrean yang sudah dibatalkan hidup lagi.
  const written = bus.hget(QUEUE_KEY, String(accountId)).then((prevRaw) => {
    let joinedAt = Date.now();
    try {
      const prev = prevRaw ? JSON.parse(prevRaw) : null;
      if (prev && prev.mode && modeKey(prev.mode) === modeKey(mode)
          && Number(prev.joinedAt) > 0) joinedAt = Number(prev.joinedAt);
    } catch (_) { /* joinedAt baru */ }
    return bus.hset(QUEUE_KEY, accountId, JSON.stringify({
      node: config.nodeId,
      mode,
      partyId: Number(partyId || 0),
      joinedAt,
      advertiseHost: advHost
    }));
  }).catch((e) => logger.warn(`[mm] enqueue uid=${accountId}: ${e.message}`));
  logger.info(`[mm] enqueue uid=${accountId} mode=${modeKey(mode)}${partyId ? ` party=${partyId}` : ''}`);
  return written;
}

function enqueueParty(accounts, rawMode, partyId, advertiseHost = '', availableByAccount = null) {
  // availableByAccount (Map/objek uid -> available_maps): irisan
  // anggota asli menentukan Remastered; satu guest belum download
  // membuat SELURUH party fallback Bermuda tercatat, bukan terbelah.
  let availableLists = null;
  if (availableByAccount) {
    availableLists = [];
    for (const acc of (accounts || [])) {
      const uid = Number(acc && (acc.uid || acc.account_id) || 0);
      if (!uid) continue;
      const v = availableByAccount instanceof Map
        ? availableByAccount.get(uid) : availableByAccount[uid];
      if (v != null) availableLists.push(v);
    }
    if (!availableLists.length) availableLists = null;
  }
  const mode = canonicalBRMode(rawMode, availableLists);
  if (Number(mode.game_mode) === 1) {
    logMapChoice('enqueueParty', Number(partyId) || 0, resolveBermudaChoice(mode));
  }
  const bus = getBus();
  if (!bus || !Array.isArray(accounts) || !accounts.length) {
    return Promise.resolve();
  }
  const pid = Number(partyId || 0);
  const advHost = String(advertiseHost || '').replace(/^::ffff:/, '');
  const ids = [];
  const writes = [];
  for (const acc of accounts) {
    const accountId = Number(acc && (acc.uid || acc.account_id) || 0);
    if (!accountId) continue;
    ids.push(accountId);
    // Retry GroupStart tidak menggeser joinedAt (jendela settle BR
    // Ranked dihitung dari Play pertama), sama seperti enqueue solo.
    writes.push(bus.hget(QUEUE_KEY, String(accountId)).then((prevRaw) => {
      let joinedAt = Date.now();
      let prevHost = '';
      try {
        const prev = prevRaw ? JSON.parse(prevRaw) : null;
        if (prev && prev.mode && modeKey(prev.mode) === modeKey(mode)) {
          // Host per anggota dipertahankan lintas solo->party;
          // joinedAt hanya bila party yang sama (retry GroupStart).
          prevHost = String(prev.advertiseHost || '');
          if (Number(prev.partyId || 0) === pid
              && Number(prev.joinedAt) > 0) {
            joinedAt = Number(prev.joinedAt);
          }
        }
      } catch (_) { /* joinedAt baru */ }
      return bus.hset(QUEUE_KEY, accountId, JSON.stringify({
        node: config.nodeId,
        mode,
        partyId: pid,
        joinedAt,
        // Alamat per anggota yang sudah terbukti (enqueue solo
        // sebelumnya) tidak ditimpa alamat kapten; kosong diisi
        // pickLanAddress saat formMatch.
        advertiseHost: prevHost || advHost
      }));
    }).catch((e) => logger.warn(`[mm] enqueueParty uid=${accountId}: ${e.message}`)));
  }
  logger.info(`[mm] enqueueParty party=${pid} players=[${ids.join(',')}] mode=${modeKey(mode)}`);
  return Promise.all(writes);
}

function cancel(accountId) {
  const bus = getBus();
  if (!bus || !accountId) return Promise.resolve();
  return bus.hdel(QUEUE_KEY, accountId)
    .catch((e) => logger.warn(`[mm] cancel uid=${accountId}: ${e.message}`));
}

function cancelMany(accountIds) {
  const bus = getBus();
  const ids = (Array.isArray(accountIds) ? accountIds : []).map(Number).filter(Boolean);
  if (!bus || !ids.length) return Promise.resolve();
  return bus.hdel(QUEUE_KEY, ...ids)
    .catch((e) => logger.warn(`[mm] cancelMany: ${e.message}`));
}

async function queueSize() {
  const bus = getBus();
  return bus ? bus.hlen(QUEUE_KEY) : 0;
}

// Build the prepare_token: an HS256 JWT carrying the player's identity and selected
// cosmetics so the (separate-process) Go match-server can build cmd 101 PLAYER_JOIN
// without sharing our account DB. Verified there with the same MATCH_JWT_SECRET.
function buildPrepareToken(account, matchId, team = 0, mode = null) {
  const acc = account || {};
  const sel = acc.selected_items || {};
  const prof = selectedProfile(acc);
  const profileSkills = prof && Array.isArray(prof.equiped_skills)
    ? prof.equiped_skills
        .slice()
        .sort((a, b) => Number((a && a.slot_id) || 0) - Number((b && b.slot_id) || 0))
        .map((s) => Number((s && s.skill_id) || 0))
        .filter((id) => id > 0)
    : [];
  const claims = {
    aid: acc.uid || acc.account_id || 0,
    name: acc.nickname || 'Player',
    region: acc.region || '',
    role: acc.role || 0,
    level: levelForExp(acc.exp),
    rank: normalizeAccountRank(acc).rank,
    mid: matchId,
    // team: the custom-room team the host arranged (group_id 1 or 2). 0 = "server chooses" — the
    // matchmaker/queue path passes nothing, so the match server keeps its balance-fill. A room passes
    // the member's group_id so the match faction (entity-id hibyte + FACTION_ID) is deterministic.
    team,
    map_id: mode && mode.map_id || 0,
    game_mode: mode && mode.game_mode || 0,
    match_mode: Number(mode && mode.match_mode) || 1,
    group_mode: mode && mode.group_mode != null ? Number(mode.group_mode) : (mode && Number(mode.game_mode) === 1 ? 0 : 3),
    difficulty: mode && mode.difficulty || 0,
    show: {
      avatar: sel.avatar_id || 0,
      color: sel.skin_color || 0,
      head: sel.head_pic || 0,
      banner: sel.banner_id || 0,
      clothes: Array.isArray(sel.clothes) ? sel.clothes : [],
      skills: profileSkills,
      slots: Array.isArray(sel.slots) ? sel.slots : [],
      emotes: sel.emotes && Array.isArray(sel.emotes.emotes)
        ? sel.emotes.emotes.map((e) => e.emote_id)
        : [],
      // Showcase items (selected_items.shows) — the client buckets these by CollectionSubType into
      // BaseProfileInfo.Shows; Shows[7] (weapon) is the DISPLAY weapon the post-match result screen +
      // the lobby/profile player-card render. Without it the result avatar falls back to a default gun.
      shows: Array.isArray(sel.shows) ? sel.shows : []
    }
  };
  const ttlSec = isBRRankedLan(mode)
    ? Math.max(Number(config.match.jwtTtlSec) || 0, 4 * 3600)
    : config.match.jwtTtlSec;
  const token = jwt.sign(claims, config.match.jwtSecret, { expiresInSec: ttlSec });
  logger.info(`[mm] build_prepare_token aid=${claims.aid} mid=${matchId}`);
  return token;
}

// --- matchmaker SERVICE: leader-elected processor of the shared queue --------

let timer = null;       // form-loop timer (runs only while we hold the lease)
let leaseTimer = null;  // leadership loop (acquire/renew the lease)
let ticking = false;
let isLeader = false;
let leaseToken = null;  // this replica's unique lease token (proves ownership on renew/release)

function startService() {
  if (timer) return;
  // Unique per PROCESS so two replicas can never collide on the same token.
  leaseToken = `${config.nodeId}#${process.pid}#${crypto.randomBytes(6).toString('hex')}`;
  leaseTimer = setInterval(() => { leadership().catch((e) => logger.error(`[mm] leadership: ${e.message}`)); }, RENEW_MS);
  leadership().catch(() => {}); // try to become leader immediately (a lone replica shouldn't wait a full period)
  timer = setInterval(() => { tick().catch((e) => logger.error(`[mm] tick: ${e.message}`)); }, TICK_MS);
  logger.info(`[mm] service up (tick=${TICK_MS}ms lease=${LEASE_MS}ms min=${MIN_PLAYERS} timeout=${TIMEOUT_MS}ms) token=${leaseToken}`);
}

// stopService relinquishes the lease (so a standby takes over INSTANTLY on graceful
// shutdown instead of waiting out the TTL) and stops the loops. Best-effort.
async function stopService() {
  if (leaseTimer) { clearInterval(leaseTimer); leaseTimer = null; }
  if (timer) { clearInterval(timer); timer = null; }
  const bus = getBus();
  if (isLeader && bus && leaseToken) {
    try { await bus.releaseLock(LOCK_KEY, leaseToken); logger.info('[mm] released leadership'); } catch (_) { /* ignore */ }
  }
  isLeader = false;
}

// leadership acquires (as a standby) or renews (as the leader) the Redis lease. Losing a
// renew (missed heartbeat / clock stall past the TTL) demotes us to standby, so at most one
// replica ever forms matches.
async function leadership() {
  const bus = getBus();
  if (!bus) return;
  if (isLeader) {
    if (await bus.renewLock(LOCK_KEY, leaseToken, LEASE_MS)) return;
    isLeader = false;
    logger.warn('[mm] LOST leadership (lease not renewed) — standby');
  }
  if (await bus.acquireLock(LOCK_KEY, leaseToken, LEASE_MS)) {
    isLeader = true;
    logger.info('[mm] ACQUIRED leadership — this replica is now the active matchmaker');
  }
}

async function tick() {
  if (!isLeader) return; // only the lease holder forms matches (no split-brain)
  if (ticking) return; // never overlap — a slow tick must not let the next re-form the same players
  const bus = getBus();
  if (!bus) return;
  ticking = true;
  try {
    const raw = await bus.hgetall(QUEUE_KEY);
    const ids = Object.keys(raw || {});
    if (!ids.length) return;
    const now = Date.now();
    const groups = new Map();
    for (const id of ids) {
      let e;
      try { e = JSON.parse(raw[id]); } catch (_) { continue; }
      e.accountId = Number(id);
      const k = modeKey(e.mode);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    for (const entries of groups.values()) {
      entries.sort((a, b) => a.joinedAt - b.joinedAt); // oldest first (fairness)
      const rankedLan = isBRRankedLan(entries[0].mode);
      const enough = entries.length >= MIN_PLAYERS;
      const timedOut = entries.some((e) => now - e.joinedAt >= TIMEOUT_MS);
      if (rankedLan ? decideBRRankedForm(entries, now) : (enough || timedOut)) {
        const isBR = entries[0]?.mode && Number(entries[0].mode.game_mode) === 1;
        const size = rankedLan ? BR_RANKED_MAX_HUMANS
          : (isBR ? BR_MATCH_SIZE : MATCH_SIZE);
        await formMatch(entries.slice(0, size));
      }
    }
  } finally {
    ticking = false;
  }
}

async function formMatch(rawEntries) {
  const bus = getBus();
  let entries = rawEntries;
  const rankedLan = isBRRankedLan(entries[0] && entries[0].mode);
  const preflightAccounts = new Map();
  if (rankedLan) {
    // Preflight SEBELUM claim: manusia yang presence/akunnya gagal
    // tidak di-claim (tetap antre), sisanya tetap satu match — match
    // tidak terbelah oleh satu handoff gagal.
    const ready = [];
    for (const e of entries) {
      const node = await bus.getNode(e.accountId).catch(() => null);
      const account = node
        ? await getRepo().getById(e.accountId).catch(() => null) : null;
      if (!node || !account) {
        logger.warn(`[mm] br-ranked-lan preflight tahan uid=${e.accountId} `
          + `presence=${node ? 'ada' : 'hilang'} akun=${account ? 'ada' : 'hilang'} `
          + '— tetap antre, manusia lain lanjut');
        continue;
      }
      preflightAccounts.set(e.accountId, account);
      ready.push(e);
    }
    if (!ready.length) return;
    entries = ready;
  }
  const matchId = await bus.incr(SEQ_KEY);
  // Bucket sudah per map final; hitung ulang dari entri pertama
  // sebagai bukti final/fallback yang benar-benar dimainkan.
  const mapChoice = Number(entries[0].mode && entries[0].mode.game_mode) === 1
    ? resolveBermudaChoice(entries[0].mode) : null;
  const mode = rankedLan
    ? { ...entries[0].mode, map_id: mapChoice.final, difficulty: 0, group_mode: 0 }
    : (mapChoice ? { ...entries[0].mode, map_id: mapChoice.final } : entries[0].mode);
  if (mapChoice) logMapChoice('formMatch', entries[0].accountId, mapChoice);
  const serverAddr = fleet.pickServer() || staticAddr();
  const secret = '00112233445566778899aabbccddeeff'; // hex; client does HexStringToByte()
  const ids = entries.map((e) => e.accountId);
  await bus.hdel(QUEUE_KEY, ...ids); // claim: remove from the shared queue so no other tick re-forms
  logEvent('match', 'formed', { match_id: matchId, mode: modeKey(mode), humans: entries.length, players: ids.slice(0, 20), ranked_lan: rankedLan, map_id: mode.map_id, map_ids: mapChoice ? mapChoice.map_ids : [], available_maps: mapChoice ? mapChoice.available_maps : [], candidates: mapChoice ? mapChoice.candidates : [], fallback: mapChoice ? mapChoice.fallback : false, reason: mapChoice ? mapChoice.reason : '' });
  logEvent('player', 'match-join', { match_id: matchId, players: ids.slice(0, 20), humans: entries.length });
  logEvent('network', 'match-host', { match_id: matchId, addr: serverAddr, ranked_lan: rankedLan });
  logger.info(`[mm] waiting-island bots=${Math.max(0, BR_TOTAL_ENTITIES - entries.length)} aliveExpected=${BR_TOTAL_ENTITIES} skin=bot-skin flight=airline`);
  logger.info(`[mm] MATCH #${matchId} mode=${modeKey(mode)} players=[${ids.join(',')}] -> ${serverAddr}`
    + (rankedLan ? ` humans=${entries.length} botsExpected=${Math.max(0, BR_TOTAL_ENTITIES - entries.length)}` : ''));
  if (rankedLan) {
    try { logger.info(require('../utils/socialCloud').rankedNetLog(ids[0])); }
    catch (_) { /* log tidak memblokir handoff */ }
  }

  const Suss = lookup('MatchmakingSussNtf');
  const isBR = Number(mode.game_mode) === 1;
  const partyTeam = new Map();
  let nextBRTeam = 1;
  let t1Count = 0;
  let t2Count = 0;
  const partyIds = new Set();

  for (const e of entries) {
    if (e.partyId) partyIds.add(Number(e.partyId));
  }
  for (const pid of partyIds) {
    groups.setMatchmakingState(pid, false).catch(() => {});
  }

  for (const e of entries) {
    // Skip a player who disconnected while queued (presence gone) — they were already
    // removed from the queue above; nothing to push.
    if (!(await bus.getNode(e.accountId))) { logger.info(`[mm] skip offline uid=${e.accountId}`); continue; }
    const account = preflightAccounts.get(e.accountId)
      || await getRepo().getById(e.accountId);
    if (!account) { logger.warn(`[mm] uid=${e.accountId} not found — skip`); continue; }
    const groupMode = isBR ? (mode.group_mode != null ? Number(mode.group_mode) : 0) : 3;
    let team = 0;
    const pid = Number(e.partyId || 0);
    if (isBR) {
      if (pid > 0) {
        if (!partyTeam.has(pid)) partyTeam.set(pid, nextBRTeam++);
        team = partyTeam.get(pid);
      } else if (groupMode > 0 || rankedLan) {
        // BR Ranked LAN: tiap manusia non-party team sendiri = musuh.
        team = nextBRTeam++;
      }
    } else if (pid > 0) {
      if (!partyTeam.has(pid)) {
        const chosen = t1Count <= t2Count ? 1 : 2;
        partyTeam.set(pid, chosen);
      }
      team = partyTeam.get(pid);
      if (team === 1) t1Count += 1; else t2Count += 1;
    }
    const prepareToken = buildPrepareToken(account, matchId, team, mode);
    const port = (config.protocol && config.protocol.gameServerPort) || '10100';
    // Entri party BR Ranked tanpa advertiseHost (GroupStart asli):
    // alamat LAN host, bukan staticAddr offline 127.0.0.1 yang tidak
    // bisa dijangkau guest. Solo selalu membawa advertiseHost socket.
    const lanHost = !e.advertiseHost ? pickLanAddress() : '';
    const entryAddr = e.advertiseHost
      ? `${e.advertiseHost}:${port}`
      : (lanHost ? `${lanHost}:${port}` : serverAddr);
    const content = Suss ? Buffer.from(Suss.encode(Suss.fromObject({
      match_id: matchId,
      server_addr: entryAddr,
      secret,
      prepare_token: prepareToken,
      sleep_ms: 1,
      map_id: mode.map_id,
      game_mode: mode.game_mode,
      match_mode: Number(mode.match_mode) || 1,
      difficulty: mode.difficulty || 0,
      group_mode: groupMode,
      use_cache: false,
      first_login: false
    })).finish()) : Buffer.alloc(0);
    // Push the SussNtf to whichever gateway holds this player (gw.push, presence-routed).
    await bus.publishPS('gw.push', 'GatewayPush', {
      target_account_id: e.accountId,
      protocol: EProtocol.MATCHMAKING,
      cmd: EMatchmaking.MATCHMAKINGSUSS_NTF,
      content
    });
    logger.info(`[mm] handoff match=${matchId} uid=${e.accountId} addr=${entryAddr} ping=udp${port}`);
    // Bukti jalur Garena tanpa memblokir: online -> resource dari CDN
    // asli, match tetap host lokal/LAN; offline -> semua lokal.
    probeGarenaCdn().then((online) => {
      logger.info(`[mm] garena-cdn=${online ? 'online' : 'offline'} `
        + `match=host-lokal addr=${entryAddr} mode=${mode.game_mode}/${Number(mode.match_mode) || 1}`);
    }).catch(() => {});
    if (rankedLan) {
      logger.info(`[mm] br-ranked-lan handoff match=${matchId} uid=${e.accountId} `
        + `team=${team} humans=${entries.length} `
        + `botsExpected=${Math.max(0, BR_TOTAL_ENTITIES - entries.length)} addr=${entryAddr} offline-lokal`);
    }
  }
}

// nextMatchId mints a globally-unique, restart-safe match id (shared counter with the
// matchmaker, so room matches and queued matches never collide).
async function nextMatchId() { const bus = getBus(); return bus ? bus.incr(SEQ_KEY) : 0; }

// buildPrepareToken / staticAddr / nextMatchId are exported so the custom-room START handoff
// (src/tcp/handlers/RoomStart.js) reuses the SAME match machinery (token + fleet addr + id) the
// matchmaker uses — it just pushes the SussNtf under the ROOM protocol to the room's members
// instead of pulling from the shared queue.
module.exports = {
  enqueue,
  enqueueParty,
  cancel,
  cancelMany,
  queueSize,
  startService,
  stopService,
  buildPrepareToken,
  staticAddr,
  nextMatchId,
  isBRRankedLan,
  decideBRRankedForm,
  BR_RANKED_AVG_WAIT_SEC,
  pickLanAddress,
  modeKey,
  sanitizeMapIds,
  resolveBermudaChoice,
  canonicalBRMode,
  probeGarenaCdn,
  GARENA_CDN_URL,
  REMASTERED_MAPS
};

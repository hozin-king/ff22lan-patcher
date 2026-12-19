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
 * OVERLAY (all-modes handoff repair): copy of the stock matchmaker with
 * the shared roots that made EVERY mode fail to start on the LAN build:
 *   - enqueue() overwrote joinedAt on every client START retry, so the
 *     solo timeout (the only path for 1 real player + bots) could be
 *     pushed back forever and no match ever formed. Re-enqueue with the
 *     same mode now preserves the original joinedAt.
 *   - staticAddr() derived the match host from env / a UDP probe to
 *     8.8.8.8, which on an offline phone yields nothing or a mobile-data
 *     IP the client cannot reach — while GetLoginData correctly used
 *     the request socket's local address. The enqueueing handler now
 *     stamps mode.host = ctx.localAddress (the phone IP the client
 *     already reached us on) and formMatch prefers it.
 *   - formMatch silently SKIPPED a player whose presence key had
 *     expired (and had already claimed them off the queue): the match
 *     formed without them and they searched forever. Presence is now
 *     advisory only; the gw.push relay still drops truly-offline
 *     targets. A repo miss likewise falls back to the queue snapshot
 *     instead of stranding the player.
 *   - formMatch claimed players off the queue BEFORE token/push; any
 *     failure after the claim (repo+snapshot miss, token build, gw.push
 *     publish) stranded them searching forever. A failed handoff now
 *     requeues the player with a short backoff instead of dropping them.
 *
 * OVERLAY (Training entry repair): Training (map 7 / game_mode 23 /
 * match_mode 5) is an instant-entry mode, but the queue treated it like
 * CS: a solo player waited the full MM_TIMEOUT_MS (10s) because
 * MIN_PLAYERS=2 — the searching UI is long gone by then, so Training
 * "cannot be entered". Training now forms on the next tick once the
 * whole party is queued (partySize stamped at enqueue; 1.5s grace if a
 * member write is lost). Mode fields are also normalised at every
 * choke point (enqueue / token / suss): a Training queue that arrives
 * with a stale/default map_id 1 (empty map_ids, group record created
 * for BR and changed to Training without maps) or a stale match_mode 1
 * used to hand the match server map 1 + mode 23, which is neither
 * Training (map7+mode23) nor social — setupMatch never flags it.
 * Custom-room Training keeps match_mode 3 (IsCustomRoom).
 *
 * OVERLAY (BR/BR-Ranked reconnect repair): the prepare_token TTL was
 * 600s, but the Go match server enforces exp (token.ErrExpired) and a
 * BR match (waiting island 30s + plane + full battle) runs far past
 * 10 minutes — a mid-match disconnect/reconnect after that was
 * rejected at cmd 440 and the player could not rejoin ("reconnect
 * tidak bisa main"). Token lifetime now has a 4h floor. Also, the
 * suss server_addr was derived ONCE from entries[0] (the captain's
 * socket host) for the whole match: in a host+guest party the guest
 * got 127.0.0.1 and depended on the guest UDP relay for the initial
 * join AND every reconnect, while a guest captain handed the host
 * phone its LAN address. Each player now gets the address of the
 * socket THEY reached us on (gateway stamps mmhost:<uid> at auth;
 * queue mode.host is the fallback). Fleet allocation still picks one
 * shared instance address for everybody.
 *
 * OVERLAY (random map): the start handlers used to collapse the
 * client's multi-map choice to map_ids[0] and drop available_maps
 * (downloaded maps) entirely. The queue mode now carries the full
 * map_ids choice plus available_maps (per party: the intersection of
 * the real members' downloaded maps, stamped identically on every
 * member so a party can never split across queue buckets). When a
 * match forms, formMatch draws ONE map at random from
 * choice ∩ downloaded ∩ matchserver-supported. Supported is honest,
 * not aspirational: for BR only Bermuda (map 1) has proven nav /
 * colliders in the match server, so other BR maps the client picked
 * are excluded from the draw and logged as unsupported instead of
 * being forced into a match the server cannot run; an empty draw
 * falls back to Bermuda, also logged. Once another map's nav is
 * proven, list it in FF22_SUPPORTED_MAPS (comma-separated, in
 * addition to Bermuda) and it joins the draw with no code change.
 * Mode-bound maps keep their proven map (Training 7, Lone Wolf 11,
 * CS/TDM 1); unknown non-BR modes keep the client's map untouched.
 * The queue bucket key uses the effective candidate set, so players
 * whose draws could not satisfy each other never merge into one
 * match, while [1,2] and [2,1] (same candidates) still do.
 *
 * OVERLAY (Training instant handoff): enqueueing Training kicks the
 * matchmaker immediately instead of waiting for the next 1s poll, and
 * start replies report avg_wait_time_sec=0. The queue/tick path remains
 * the fallback for hosted replicas that are not the leader.
 *
 * OVERLAY (ready/cancel cycle repair): enqueue/enqueueParty/cancel/
 * cancelMany return promises and start/stop handlers await them — as
 * fire-and-forget writes, a cancel hdel could land after a re-ready
 * enqueue hset and silently delete the new queue entry, and an
 * enqueue hset could resurrect a just-cancelled queue. formMatch also
 * awaits the group idle transition, which now re-arms member ready
 * flags (groups.setMatchmakingState) so Siap works again after a
 * cancel and after returning from a match.
 *
 * OVERLAY (waiting island): normalizeMode now defaults a missing
 * match_mode to 1 at the same choke point for queue, suss and token.
 * Before, formMatch's suss defaulted match_mode 0 -> 1 while
 * buildPrepareToken kept 0, so the client scene and the match server
 * could disagree on the mode triple.  Every successful BR handoff
 * also logs one explicit [waiting-island] line (phase/match/uid/mode/
 * team/address, never token/secret) so the full log can be joined
 * against the match server's join/countdown/alive lines.
 */

const crypto = require('crypto');
const logger = require('../logger');
const { logEvent } = require('../utils/eventLog');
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
const {
  accountFromLoadoutSnapshot,
  loadoutSnapshot,
  normalizeAccountLoadout,
  profileSkillIds,
  selectedPetInfo
} = require('../handlers/_skillLoadout');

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
const BR_RANKED_MAX_HUMANS = 14;
const BR_TOTAL_ENTITIES = 42;
function isBRRankedLan(mode) {
  return BR_RANKED_LAN_QUEUE && Number(mode && mode.game_mode) === 1
    && Number(mode && mode.match_mode) === 2;
}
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
// Bermuda Remastered kandidat client-side: map5 NeoParadise,
// map21 NeoParadise_MAX. Picker + download pack murni di klien;
// matchserver hanya world/nav Bermuda klasik, jadi menghormati
// 5/21 hanya berarti token/suss membawa map_id itu agar klien
// memuat scene-nya — bukan klaim playable/world Remastered.
const REMASTERED_MAPS = Object.freeze([5, 21]);

function sanitizeMapIdsEarly(list) {
  const out = [];
  for (const v of (Array.isArray(list) ? list : [])) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0 && n !== 99 && !out.includes(n)) out.push(n);
  }
  return out;
}

// Keputusan map BR murni, sama persis Minimal+GM: hanya pilihan
// TUNGGAL 5/21 yang ada di available_maps (sudah download) yang
// lolos; guest belum download / tidak lapor / pilihan multi /
// map lain -> fallback Bermuda klasik tercatat.
function resolveBermudaChoice(mode, availableLists) {
  const m = mode || {};
  const choice = sanitizeMapIdsEarly(m.map_ids).length
    ? sanitizeMapIdsEarly(m.map_ids)
    : [Number(m.map_id) || 1];
  let reported = null;
  const lists = Array.isArray(availableLists) && availableLists.length
    ? availableLists : [m.available_maps];
  for (const l of lists) {
    const clean = sanitizeMapIdsEarly(l);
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
      candidates: [], final: 1, fallback: true,
      reason: reported ? 'remastered-not-downloaded' : 'available-not-reported' };
  }
  if (single === 1) {
    return { map_ids: choice, available_maps: available,
      candidates: [1], final: 1, fallback: false, reason: 'bermuda-classic' };
  }
  return { map_ids: choice, available_maps: available,
    candidates: [1], final: 1, fallback: true,
    reason: choice.length > 1 ? 'multi-choice-bermuda' : 'unsupported-map-bermuda' };
}

function canonicalBRRanked(mode) {
  if (!isBRRankedLan(mode)) return mode;
  const r = resolveBermudaChoice(mode);
  return { ...mode, map_id: r.final, map_ids: r.map_ids,
    available_maps: r.available_maps, candidates: r.candidates,
    fallback: r.fallback, map_reason: r.reason,
    difficulty: 0, group_mode: 0 };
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

const BERMUDA_MAP = 1; // only BR map with proven match-server nav/colliders
const TRAINING_MAP = 7;
const TRAINING_GAME_MODE = 23;
const TRAINING_MATCH_MODE = 5; // tcp.MatchMode.TRAINING
const ROOM_MATCH_MODE = 3;     // tcp.MatchMode.ROOM (custom room)

// Positive integer map ids, de-duplicated, client order preserved.
function sanitizeMapIds(list) {
  const out = [];
  for (const v of (Array.isArray(list) ? list : [])) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}

// Maps the match server is PROVEN to run for this mode, or null when
// we have no evidence either way (unknown non-BR mode: keep the
// client's map, invent no restriction). BR: Bermuda only — its
// nav/colliders are the ones embedded in the match server; other BR
// maps join only via FF22_SUPPORTED_MAPS once their nav is proven.
// Mode-bound maps are the catalogue triples already handed off today.
function supportedMapsForMode(mode) {
  const gm = Number(mode && mode.game_mode) || 0;
  if (gm === TRAINING_GAME_MODE) return [TRAINING_MAP];
  if (gm === 1) {
    const extra = sanitizeMapIds(String(process.env.FF22_SUPPORTED_MAPS || '').split(','));
    return sanitizeMapIds([BERMUDA_MAP, ...extra]);
  }
  if (gm === 15 || gm === 24) return [BERMUDA_MAP]; // CS / TDM catalogue map
  if (gm === 43) return [11]; // Lone Wolf FightClub (setupMatch map 11 + mode 43)
  return null;
}

// Safe map when the draw is empty: Bermuda for BR (and CS/TDM,
// whose catalogue map it is); a mode-bound mode falls back to its
// own proven map, never to Bermuda with a foreign game_mode.
function fallbackMapForMode(mode) {
  const supported = supportedMapsForMode(mode);
  return supported && supported.length === 1 ? supported[0] : BERMUDA_MAP;
}

// Effective draw candidates for ONE queue mode: choice ∩ downloaded ∩
// supported. available_maps is the client's downloaded BR maps, so
// it only restricts BR — a group member record defaulting it to [1]
// must not pull Training (7) or Lone Wolf (11) into a Bermuda
// fallback. Within BR, an empty available_maps means "client did
// not tell us" (old solo start), not "downloaded nothing", so it
// restricts nothing; a non-empty one is honoured strictly.
function candidateMaps(mode) {
  const m = mode || {};
  const choice = sanitizeMapIds(m.map_ids).length
    ? sanitizeMapIds(m.map_ids)
    : [Number(m.map_id) || BERMUDA_MAP];
  const downloaded = Number(m.game_mode) === 1 ? sanitizeMapIds(m.available_maps) : [];
  // Remastered: hanya pilihan tunggal + sudah download (lihat
  // resolveBermudaChoice); pilihan multi tidak pernah mengundi 5/21.
  if (Number(m.game_mode) === 1 && choice.length === 1
      && REMASTERED_MAPS.includes(choice[0])) {
    return downloaded.includes(choice[0]) ? [choice[0]] : [];
  }
  const supported = supportedMapsForMode(m);
  return choice.filter((id) => (!downloaded.length || downloaded.includes(id))
    && (!supported || supported.includes(id))
    && !REMASTERED_MAPS.includes(id));
}

// Canonicalise a mode triple. Training only exists as map 7 + game_mode
// 23 (+ match_mode 5 outside custom rooms); any one of those markers
// arriving with stale companions (default map 1, group-record
// match_mode 1) is repaired to the catalogue triple instead of being
// handed to the match server as a mode it does not recognise. The
// full map_ids choice + available_maps ride along for the random
// draw at formMatch; map_id stays map_ids[0] until that draw, so
// every pre-match consumer (logs, room token) sees what it saw
// before.
function normalizeMode(mode) {
  const m = { ...(mode || {}) };
  const isTraining = Number(m.game_mode) === TRAINING_GAME_MODE
    || Number(m.match_mode) === TRAINING_MATCH_MODE;
  // CS Ranked only exists as map 1 + game_mode 15 + match_mode 6.
  // A partial/stale triple (BR record + match_mode 6, or CS card with
  // game_mode defaulted to 1) must never reach the match server as
  // BR Bermuda with a CS Ranked UI (HP0/EP999 on device).
  const isCsRanked = Number(m.match_mode) === 6;
  m.map_ids = sanitizeMapIds(m.map_ids);
  if (!m.map_ids.length && Number(m.map_id) > 0) m.map_ids = [Number(m.map_id)];
  m.available_maps = sanitizeMapIds(m.available_maps);
  if (isTraining) {
    m.map_id = TRAINING_MAP;
    m.map_ids = [TRAINING_MAP];
    m.game_mode = TRAINING_GAME_MODE;
    if (Number(m.match_mode) !== ROOM_MATCH_MODE) m.match_mode = TRAINING_MATCH_MODE;
  } else if (isCsRanked) {
    m.map_id = BERMUDA_MAP;
    m.map_ids = [BERMUDA_MAP];
    m.game_mode = 15;
    m.match_mode = 6;
  } else {
    if (!m.map_ids.length) m.map_ids = [BERMUDA_MAP];
    // An explicit map_id is the already-drawn (or fallback, or room)
    // map and wins over the choice list — re-deriving it from
    // map_ids[0] here would undo the draw in buildPrepareToken.
    // Only an absent map_id defaults to the first choice.
    if (!(Number(m.map_id) > 0)) m.map_id = m.map_ids[0];
    else m.map_id = Number(m.map_id);
    // Suss used to default a missing match_mode to 1 while the token
    // kept 0.  Default once here so queue bucket, suss and token all
    // carry the same triple (custom room 3 / Training 5 / CS Ranked 6
    // are handled above and never reach this branch as 0).
    m.match_mode = Number(m.match_mode) || 1;
  }
  return m;
}
const isTrainingMode = (mode) => Number(mode && mode.game_mode) === TRAINING_GAME_MODE;

// Draw the match map once, when the match forms: random from the
// intersection of every entry's choice, every entry's downloaded
// maps (unknown = unrestricted), and the match-server-supported
// set. Empty intersection (nothing chosen is both downloaded and
// supported) falls back to Bermuda — never force a map the match
// server has no proven nav for. `unsupported` names chosen+
// downloaded maps excluded only for lack of match-server support,
// so the caller can log that honestly instead of silently dropping
// the player's pick. rng is injectable for tests.
function pickMatchMap(rawMode, entries, rng = Math.random) {
  const mode = normalizeMode(rawMode);
  const list = (Array.isArray(entries) && entries.length) ? entries : [{ mode }];
  let choice = null;
  let downloaded = null; // null = nobody reported downloaded maps
  for (const e of list) {
    const em = normalizeMode((e && e.mode) || mode);
    choice = choice === null ? [...em.map_ids]
      : choice.filter((id) => em.map_ids.includes(id));
    // Downloaded-map restriction is BR-only (see candidateMaps).
    if (Number(mode.game_mode) === 1 && em.available_maps.length) {
      downloaded = downloaded === null ? [...em.available_maps]
        : downloaded.filter((id) => em.available_maps.includes(id));
    }
  }
  const supported = supportedMapsForMode(mode);
  const inDownloaded = (id) => downloaded === null || downloaded.includes(id);
  // Pilihan tunggal Remastered yang terdownload SEMUA entri lolos
  // sebagai satu-satunya kandidat; satu guest belum download ->
  // kandidat kosong -> fallback Bermuda di bawah, tercatat.
  const remasteredSingle = Number(mode.game_mode) === 1
    && (choice || []).length === 1 && REMASTERED_MAPS.includes(choice[0])
    ? choice[0] : 0;
  const candidates = remasteredSingle
    ? (downloaded && downloaded.includes(remasteredSingle) ? [remasteredSingle] : [])
    : (choice || []).filter((id) => inDownloaded(id)
      && (!supported || supported.includes(id))
      && !REMASTERED_MAPS.includes(id));
  const unsupported = supported
    ? (choice || []).filter((id) => inDownloaded(id) && !supported.includes(id)
      && !(remasteredSingle && candidates.includes(id)))
    : [];
  if (candidates.length) {
    const idx = Math.min(candidates.length - 1,
      Math.max(0, Math.floor(rng() * candidates.length)));
    return {
      map_id: candidates[idx], candidates, choice: choice || [],
      downloaded, supported, unsupported, fallback: false
    };
  }
  return {
    map_id: fallbackMapForMode(mode), candidates, choice: choice || [],
    downloaded, supported, unsupported, fallback: true
  };
}

// Queue bucket: mode identity + effective candidate set (sorted, so
// choice order does not fragment the queue; empty draw buckets with
// the Bermuda fallback it will actually play). Players whose
// candidate sets differ never merge — a draw satisfying one could
// strand the other on a map they did not pick or have not
// downloaded. Party members share one stamped mode (see
// enqueueParty), so a party always lands in one bucket.
const modeKey = (m) => {
  // Bucket ranked per map final (Bermuda / Remastered terdownload).
  if (isBRRankedLan(m)) return `2:1:${resolveBermudaChoice(m).final}:0:0`;
  const mode = normalizeMode(m);
  const gm = Number(mode.game_mode || 0);
  const grp = gm === 1 ? Number(mode.group_mode || 0) : 0;
  const cands = candidateMaps(mode);
  const mapPart = (cands.length ? [...cands].sort((a, b) => a - b) : [fallbackMapForMode(mode)]).join('.');
  return `${mode.match_mode}:${gm}:${mapPart}:${mode.difficulty || 0}:${grp}`;
};

function staticAddr(preferredHost) {
  const preferred = preferredHost && !/^(0\.|::)/.test(String(preferredHost))
    ? String(preferredHost) : '';
  // Embedded (phone) build: the address the client already reached us on
  // is the only certainly-reachable match host — it beats env/probe
  // guesses. Hosted deployment: an explicitly configured public host
  // wins, the gateway's local address is only a fallback.
  const matchHost = process.env.FF22_EMBEDDED === '1'
    ? (preferred || (config.domains && config.domains.match) || host)
    : ((config.domains && config.domains.match) || host || preferred);
  const port = (config.protocol && config.protocol.gameServerPort) || '10100';
  if (!matchHost || /^(127\.|0\.0\.0\.0|localhost$)/i.test(matchHost)) {
    logger.warn(`[mm] no public MATCH_PUBLIC_HOST configured; static match address would be ${matchHost || '<empty>'}:${port}`);
  }
  return `${matchHost || '127.0.0.1'}:${port}`;
}

// --- gateway-facing API: write the SHARED queue (no local tick) -------------

function accountSnapshot(account) {
  const loadout = loadoutSnapshot(account || {});
  return {
    uid: Number(account && (account.uid || account.account_id) || 0),
    account_id: Number(account && (account.account_id || account.uid) || 0),
    nickname: (account && account.nickname) || 'Player',
    region: (account && account.region) || '',
    role: (account && account.role) || 0,
    exp: (account && account.exp) || 0,
    rank: (account && account.rank) || 0,
    ranking_points: (account && account.ranking_points) || 0,
    cs_rank: (account && account.cs_rank) || 0,
    cs_ranking_points: (account && account.cs_ranking_points) || 0,
    // Full selected profile + pet state: a repo miss during formMatch must
    // not strand the player with an empty/stale skill loadout.
    selected_items: {
      avatar_id: loadout.avatar_id, skin_color: loadout.skin_color,
      head_pic: loadout.head_pic, banner_id: loadout.banner_id,
      clothes: loadout.clothes, slots: loadout.slots,
      shows: loadout.shows, emotes: loadout.emotes
    },
    profile: loadout.profile,
    skills: loadout.skills,
    selected_pet_id: loadout.selected_pet_id,
    pet: loadout.pet,
    pet_state: loadout.pet_state
  };
}

async function enqueueOne(bus, account, mode, partyId, partySize = 1) {
  const accountId = Number(account.uid || account.account_id || 0);
  // Preserve joinedAt across START retries with the same mode (see header).
  let joinedAt = Date.now();
  try {
    const prevRaw = await bus.hget(QUEUE_KEY, String(accountId));
    if (prevRaw) {
      const prev = JSON.parse(prevRaw);
      if (prev && prev.mode && modeKey(prev.mode) === modeKey(mode)
          && Number(prev.joinedAt) > 0) joinedAt = Number(prev.joinedAt);
    }
  } catch (_) { /* fresh join time */ }
  await bus.hset(QUEUE_KEY, accountId, JSON.stringify({
    node: config.nodeId,
    mode,
    partyId: Number(partyId || 0),
    partySize: Math.max(1, Number(partySize) || 1),
    joinedAt,
    snapshot: accountSnapshot(account)
  }));
  return joinedAt;
}

// enqueue/enqueueParty/cancel/cancelMany return promises (existing
// fire-and-forget callers are unaffected). Start/stop handlers await
// them: when both were fire-and-forget, a cancel hdel could land AFTER
// a re-ready enqueue hset and silently delete the new queue entry
// (state=MATCHMAKING, queue empty, searching forever), and an enqueue
// hset could land after a quick cancel and resurrect a cancelled queue.
function enqueue(account, _gateway, rawMode, partyId = 0) {
  const accountId = account.uid || account.account_id;
  const bus = getBus();
  if (!bus || !accountId) return Promise.resolve();
  const mode = canonicalBRRanked(normalizeMode(rawMode));
  const done = enqueueOne(bus, account, mode, partyId, 1)
    .then(() => { kickTick(); }) // semua mode: match terbentuk seketika saat cukup pemain, tanpa menunggu poll
    .catch((e) => logger.warn(`[mm] enqueue uid=${accountId}: ${e.message}`));
  logger.info(`[mm] enqueue uid=${accountId} mode=${modeKey(mode)} maps=[${mode.map_ids.join(',')}] available=[${mode.available_maps.join(',')}] host=${mode.host || '-'}${partyId ? ` party=${partyId}` : ''}`);
  return done;
}

// availableByAccount (optional Map/object uid -> available_maps):
// each real member's downloaded maps. The party draw can only use
// maps EVERY member has, so the intersection (members who reported
// nothing restrict nothing) is stamped identically on every entry —
// identical mode, one queue bucket, party never splits — while each
// entry also keeps its own list as own_available_maps.
function enqueueParty(accounts, rawMode, partyId, availableByAccount) {
  const bus = getBus();
  if (!bus || !Array.isArray(accounts) || !accounts.length) return Promise.resolve();
  const mode = canonicalBRRanked(normalizeMode(rawMode));
  const pid = Number(partyId || 0);
  const ids = [];
  const partySize = accounts.filter((a) => Number(a && (a.uid || a.account_id) || 0)).length;
  const ownAvailable = (uid) => {
    if (!availableByAccount) return null;
    const v = availableByAccount instanceof Map
      ? availableByAccount.get(uid) : availableByAccount[uid];
    return v == null ? null : sanitizeMapIds(v);
  };
  let partyAvailable = null;
  for (const acc of accounts) {
    const uid = Number(acc && (acc.uid || acc.account_id) || 0);
    const own = uid ? ownAvailable(uid) : null;
    if (own && own.length) {
      partyAvailable = partyAvailable === null ? [...own]
        : partyAvailable.filter((id) => own.includes(id));
    }
  }
  if (partyAvailable !== null) mode.available_maps = partyAvailable;
  const writes = [];
  for (const acc of accounts) {
    const accountId = Number(acc && (acc.uid || acc.account_id) || 0);
    if (!accountId) continue;
    ids.push(accountId);
    const own = ownAvailable(accountId);
    const entryMode = own ? { ...mode, own_available_maps: own } : mode;
    writes.push(enqueueOne(bus, acc, entryMode, pid, partySize)
      .catch((e) => logger.warn(`[mm] enqueueParty uid=${accountId}: ${e.message}`)));
  }
  logger.info(`[mm] enqueueParty party=${pid} players=[${ids.join(',')}] mode=${modeKey(mode)} maps=[${mode.map_ids.join(',')}] available=[${mode.available_maps.join(',')}] host=${mode.host || '-'}`);
  return Promise.all(writes).then(() => { kickTick(); });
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

async function isQueued(accountId) {
  const bus = getBus();
  if (!bus || !accountId) return false;
  return !!(await bus.hget(QUEUE_KEY, String(accountId)).catch(() => null));
}

async function anyQueued(accountIds) {
  for (const id of (Array.isArray(accountIds) ? accountIds : [])) {
    if (await isQueued(id)) return true;
  }
  return false;
}

// True when any of accountIds holds a queue entry for THIS party
// (partyId === group id), as opposed to a solo queue entry. Lets the
// un-ready path cancel a party search even if the group state record
// desynced to idle, without treating a member's solo queue as a party
// search.
async function anyQueuedParty(accountIds, partyId) {
  const bus = getBus();
  const pid = Number(partyId || 0);
  if (!bus || !pid) return false;
  for (const id of (Array.isArray(accountIds) ? accountIds : [])) {
    const raw = await bus.hget(QUEUE_KEY, String(id)).catch(() => null);
    if (!raw) continue;
    try {
      if (Number(JSON.parse(raw).partyId || 0) === pid) return true;
    } catch (_) { /* unreadable entry: not proof of a party search */ }
  }
  return false;
}

async function queueSize() {
  const bus = getBus();
  return bus ? bus.hlen(QUEUE_KEY) : 0;
}

// Build the prepare_token: an HS256 JWT carrying the player's identity and selected
// cosmetics so the (separate-process) Go match-server can build cmd 101 PLAYER_JOIN
// without sharing our account DB. Verified there with the same MATCH_JWT_SECRET.
function buildPrepareToken(account, matchId, team = 0, rawMode = null) {
  const mode = rawMode ? normalizeMode(rawMode) : null;
  const acc = account || {};
  // Every mode funnels through this token.  Normalise first so avatar,
  // show.skills and show.slots can never disagree; starter pseudo-skills
  // (avatar IDs) are excluded by profileSkillIds.
  const prof = normalizeAccountLoadout(acc);
  const sel = acc.selected_items || {};
  const profileSkills = profileSkillIds(prof);
  const pet = selectedPetInfo(acc);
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
    match_mode: mode && mode.match_mode || 0,
    // Non-BR modes are squad-shaped match-side; a solo-queued CS/TDM
    // token carrying group_mode 0 disagreed with the suss (3).
    group_mode: mode && Number(mode.game_mode) !== 1 && !Number(mode.group_mode)
      ? 3
      : (mode && mode.group_mode != null ? Number(mode.group_mode) : 0),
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
      shows: Array.isArray(sel.shows) ? sel.shows : [],
      // Forward-compatible pet loadout.  The current Go match server does
      // not read these fields (verified in its token struct), but keeping
      // them in the signed claims preserves the selected pet/skill through
      // every handoff instead of dropping it at the lobby boundary.
      pet_id: pet ? pet.id : 0,
      pet_skin_id: pet ? pet.skin_id : 0,
      pet_skill_id: pet ? pet.selected_skill_id : 0
    },
    pet: pet ? {
      id: pet.id, name: pet.name, level: pet.level, exp: pet.exp,
      skin_id: pet.skin_id, skills: pet.skills,
      selected_skill_id: pet.selected_skill_id
    } : null
  };
  // 4h floor: the token is re-presented on every reconnect (BattleStart
  // conn#2 and any mid-match rejoin), and the match server rejects an
  // expired exp. 600s killed BR reconnects in any match over ~10 min.
  const ttlSec = Math.max(Number(config.match && config.match.jwtTtlSec) || 0, 4 * 3600);
  const token = jwt.sign(claims, config.match.jwtSecret, { expiresInSec: ttlSec });
  logger.info(`[mm] build_prepare_token aid=${claims.aid} mid=${matchId} `
    + `map=${claims.map_id} game=${claims.game_mode} match_mode=${claims.match_mode} `
    + `group=${claims.group_mode} team=${claims.team} ttlSec=${ttlSec}`);
  return token;
}

// --- matchmaker SERVICE: leader-elected processor of the shared queue --------

let timer = null;       // form-loop timer (runs only while we hold the lease)
let leaseTimer = null;  // leadership loop (acquire/renew the lease)
let ticking = false;
let kickTimer = null;
let kickPending = false;
let isLeader = false;
let leaseToken = null;  // this replica's unique lease token (proves ownership on renew/release)
let serviceRunning = false;

// Overlay optimasi: di mode embedded (satu proses di HP) enqueue selalu
// kickTick() seketika, jadi poll 1 detik saat antrean KOSONG hanya
// membangunkan CPU (hgetall 60x/menit selamanya). Antrean kosong -> poll
// pengaman 10 detik; antrean terisi tetap TICK_MS (pembentukan karena
// timeout butuh ketepatan itu). Jalur hosted/Redis tidak berubah, dan
// MM_TICK_MS eksplisit di bawah 1 detik (tes) selalu dihormati persis.
const IDLE_TICK_MS = 10000;
const adaptiveIdle = () => process.env.FF22_EMBEDDED === '1' && TICK_MS >= 1000;

function scheduleTick(delayMs) {
  if (!serviceRunning) return;
  timer = setTimeout(() => {
    timer = null;
    tick()
      .then((queued) => {
        scheduleTick(adaptiveIdle() && queued === 0 ? IDLE_TICK_MS : TICK_MS);
      })
      .catch((e) => {
        logger.error(`[mm] tick: ${e.message}`);
        scheduleTick(TICK_MS);
      });
  }, delayMs);
  if (timer.unref) timer.unref();
}

function startService() {
  if (serviceRunning) return;
  serviceRunning = true;
  // Unique per PROCESS so two replicas can never collide on the same token.
  leaseToken = `${config.nodeId}#${process.pid}#${crypto.randomBytes(6).toString('hex')}`;
  leaseTimer = setInterval(() => { leadership().catch((e) => logger.error(`[mm] leadership: ${e.message}`)); }, RENEW_MS);
  leadership().catch(() => {}); // try to become leader immediately (a lone replica shouldn't wait a full period)
  scheduleTick(TICK_MS);
  logger.info(`[mm] service up (tick=${TICK_MS}ms lease=${LEASE_MS}ms min=${MIN_PLAYERS} timeout=${TIMEOUT_MS}ms) token=${leaseToken}`);
}

// stopService relinquishes the lease (so a standby takes over INSTANTLY on graceful
// shutdown instead of waiting out the TTL) and stops the loops. Best-effort.
async function stopService() {
  serviceRunning = false;
  if (leaseTimer) { clearInterval(leaseTimer); leaseTimer = null; }
  if (timer) { clearTimeout(timer); timer = null; }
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

// No mode must sit in the queue until the next poll once enough players
// are queued. In the embedded build gateway + matchmaker share this
// process, so an enqueue can wake the leader at once; hosted non-leader
// replicas simply fall through to their normal tick. An early tick that
// finds too few players / no timeout is a no-op, as before.
function kickTick() {
  if (!isLeader) return;
  if (ticking) { kickPending = true; return; }
  if (kickTimer) return;
  kickTimer = setTimeout(() => {
    kickTimer = null;
    tick().catch((e) => logger.error(`[mm] kick tick: ${e.message}`));
  }, 0);
  if (kickTimer.unref) kickTimer.unref();
}

async function tick() {
  if (!isLeader) return -1; // only the lease holder forms matches (no split-brain)
  if (ticking) return -1; // never overlap — a slow tick must not let the next re-form the same players
  const bus = getBus();
  if (!bus) return -1;
  ticking = true;
  try {
    const raw = await bus.hgetall(QUEUE_KEY);
    const ids = Object.keys(raw || {});
    if (!ids.length) return 0;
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
      const enough = entries.length >= MIN_PLAYERS;
      const timedOut = entries.some((e) => now - e.joinedAt >= TIMEOUT_MS);
      // Training is instant-entry: form as soon as the whole party is
      // queued instead of waiting out MIN_PLAYERS/MM_TIMEOUT_MS. The
      // grace covers a lost member write so a party can never wedge.
      const trainingReady = isTrainingMode(entries[0].mode)
        && (entries.length >= Math.max(1, ...entries.map((e) => Number(e.partySize) || 1))
          || entries.some((e) => now - e.joinedAt >= 1500));
      const rankedLan = isBRRankedLan(entries[0].mode);
      if (rankedLan ? decideBRRankedForm(entries, now)
          : (enough || timedOut || trainingReady)) {
        const isBR = entries[0]?.mode && Number(entries[0].mode.game_mode) === 1;
        const size = rankedLan ? BR_RANKED_MAX_HUMANS
          : (isBR ? BR_MATCH_SIZE : MATCH_SIZE);
        await formMatch(entries.slice(0, size));
      }
    }
    return ids.length;
  } finally {
    ticking = false;
    if (kickPending) { kickPending = false; kickTick(); }
  }
}

async function formMatch(entries) {
  const bus = getBus();
  const matchId = await bus.incr(SEQ_KEY);
  // Random map, drawn once for the whole match (see pickMatchMap):
  // suss + every prepare_token below carry this one map_id.
  const rankedLan = isBRRankedLan(entries[0].mode);
  const pick = pickMatchMap(entries[0].mode, entries);
  const mode = rankedLan
    ? { ...normalizeMode(entries[0].mode), map_id: pick.map_id, difficulty: 0, group_mode: 0 }
    : { ...normalizeMode(entries[0].mode), map_id: pick.map_id };
  if (Number(mode.game_mode) === 1) {
    const r = resolveBermudaChoice(
      { map_ids: pick.choice, available_maps: pick.downloaded || [] });
    logger.info(`[map] formMatch map_ids=[${pick.choice.join(',')}] `
      + `available_maps=[${(pick.downloaded || []).join(',')}] `
      + `candidates=[${pick.candidates.join(',')}] final=${pick.map_id} `
      + `fallback=${pick.fallback} reason=${r.reason}`);
    try {
      logEvent('matchmaking', 'map-start', {
        map_ids: pick.choice, available_maps: pick.downloaded || [],
        candidates: pick.candidates, final: pick.map_id,
        fallback: pick.fallback, reason: r.reason
      });
    } catch (_) { /* log tidak memblokir match */ }
  }
  if (pick.unsupported.length) {
    logger.warn(`[mm] map [${pick.unsupported.join(',')}] dipilih+terunduh tapi matchserver belum mendukungnya `
      + `(nav terbukti: [${(pick.supported || []).join(',')}]) — dikeluarkan dari undian, tidak dipaksakan`);
  }
  if (pick.fallback) {
    logger.warn(`[mm] undian map kosong (pilihan=[${pick.choice.join(',')}] `
      + `terunduh=${pick.downloaded === null ? 'tidak dilaporkan' : `[${pick.downloaded.join(',')}]`} `
      + `didukung=${pick.supported === null ? 'tanpa batas bukti' : `[${pick.supported.join(',')}]`}) `
      + `— fallback aman map ${pick.map_id}`);
  } else if (pick.candidates.length > 1) {
    logger.info(`[mm] random map: undian [${pick.candidates.join(',')}] -> map ${pick.map_id}`);
  }
  // Fleet: ONE shared instance address for the whole match. Static
  // (embedded): per-player address below, from each player's own
  // socket host — never the captain's for everybody (see header).
  const fleetAddr = fleet.pickServer();
  const secret = '00112233445566778899aabbccddeeff'; // hex; client does HexStringToByte()
  const ids = entries.map((e) => e.accountId);
  await bus.hdel(QUEUE_KEY, ...ids); // claim: remove from the shared queue so no other tick re-forms
  logger.info(`[mm] waiting-island bots=${Math.max(0, BR_TOTAL_ENTITIES - entries.length)} aliveExpected=${BR_TOTAL_ENTITIES} skin=bot-skin flight=airline`);
  logger.info(`[mm] MATCH #${matchId} mode=${modeKey(mode)} map=${mode.map_id} players=[${ids.join(',')}] -> ${fleetAddr || 'per-player static'}`);
  if (rankedLan) {
    try { logger.info(require('../utils/socialCloud').rankedNetLog(ids[0])); }
    catch (_) { /* log tidak memblokir handoff */ }
  }
  try { logEvent('battle', 'start', { match_id: matchId, mode: modeKey(mode), game_mode: mode.game_mode, match_mode: mode.match_mode, map_id: mode.map_id, humans: ids.length, players: ids.slice(0, 20) }); } catch (_) {}
  try { logEvent('player', 'match-join', { match_id: matchId, players: ids.slice(0, 20), humans: ids.length }); } catch (_) {}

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
  // Match formed = lobby cycle ends: idle + ready flags re-armed (see
  // groups.setMatchmakingState), so returning to the lobby after the
  // match does not leave Siap stuck ready. Awaited before the suss
  // handoff so a fast cancel/re-ready cannot race the reset.
  await Promise.all([...partyIds].map((pid) =>
    groups.setMatchmakingState(pid, false).catch(() => {})));

  for (const e of entries) {
   try {
    // Presence is advisory (see header): an expired presence key must
    // not strand a queued player — push anyway, the relay drops it if
    // the client is truly gone.
    if (!(await bus.getNode(e.accountId))) {
      logger.warn(`[mm] presence miss uid=${e.accountId} — pushing suss anyway`);
    }
    let account = await getRepo().getById(e.accountId).catch(() => null);
    if (!account && e.snapshot && e.snapshot.uid) {
      account = accountFromLoadoutSnapshot(e.snapshot);
      logger.warn(`[mm] uid=${e.accountId} repo miss — handoff from queue snapshot`);
    }
    if (!account) throw new Error('account not found in repo or queue snapshot');
    // Non-BR: respect an explicit group_mode (duo Training/CS token
    // carries 1, so the suss must too); only a missing/solo 0 is
    // raised to squad 3, matching buildPrepareToken.
    const groupMode = isBR
      ? (mode.group_mode != null ? Number(mode.group_mode) : 0)
      : (Number(mode.group_mode) ? Number(mode.group_mode) : 3);
    let team = 0;
    const pid = Number(e.partyId || 0);
    if (isBR) {
      if (pid > 0) {
        if (!partyTeam.has(pid)) partyTeam.set(pid, nextBRTeam++);
        team = partyTeam.get(pid);
      } else if (groupMode > 0 || rankedLan) {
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
    // Address this player can reach: their own gateway socket host
    // (mmhost, stamped at auth) beats the queue stamp, which for a
    // party is the captain's host copied to every member.
    let ownHost = (e.mode && e.mode.host) || (mode && mode.host) || '';
    try {
      const stamped = await bus.hget('mmhost', String(e.accountId));
      if (stamped) ownHost = stamped;
    } catch (_) { /* queue stamp stands */ }
    const serverAddr = fleetAddr || staticAddr(ownHost);
    const content = Suss ? Buffer.from(Suss.encode(Suss.fromObject({
      match_id: matchId,
      server_addr: serverAddr,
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
    // One explicit handoff line per player, joinable against the match
    // server's waiting-island join/countdown/alive logs by match+uid.
    // Token/secret are never logged.
    if (isBR) {
      logger.info(`[mm] waiting-island handoff phase=waiting-join match=${matchId} `
        + `uid=${e.accountId} map=${mode.map_id} game=${mode.game_mode} `
        + `match_mode=${mode.match_mode} group=${groupMode} team=${team} `
        + `party=${pid || 0} players=${entries.length} botsExpected=${Math.max(0, BR_TOTAL_ENTITIES - entries.length)} addr=${serverAddr} `
        + `countdownSec=30 alive=pending-join`);
    } else {
      logger.info(`[mm] handoff phase=waiting-join match=${matchId} `
        + `uid=${e.accountId} map=${mode.map_id} game=${mode.game_mode} `
        + `match_mode=${mode.match_mode} group=${groupMode} team=${team} `
        + `party=${pid || 0} players=${entries.length} addr=${serverAddr}`);
    }
   } catch (err) {
    // Claimed off the queue above: never strand the player on a failed
    // handoff. Requeue with ~1s backoff (joinedAt aged to just before
    // the solo timeout) so the next tick retries the whole handoff.
    const attempts = Number(e.attempts || 0) + 1;
    logger.warn(`[mm] handoff failed uid=${e.accountId} match=${matchId} attempt=${attempts}: ${err.message} — requeued`);
    try {
      const { accountId, ...rest } = e;
      await bus.hset(QUEUE_KEY, e.accountId, JSON.stringify({
        ...rest,
        attempts,
        joinedAt: Date.now() - Math.max(0, TIMEOUT_MS - 1000)
      }));
    } catch (e2) {
      logger.error(`[mm] requeue failed uid=${e.accountId}: ${e2.message}`);
    }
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
  isQueued,
  anyQueued,
  anyQueuedParty,
  queueSize,
  startService,
  stopService,
  kickTick,
  buildPrepareToken,
  accountSnapshot,
  accountFromSnapshot: accountFromLoadoutSnapshot,
  staticAddr,
  nextMatchId,
  normalizeMode,
  isTrainingMode,
  sanitizeMapIds,
  supportedMapsForMode,
  candidateMaps,
  pickMatchMap,
  isBRRankedLan,
  decideBRRankedForm,
  BR_RANKED_AVG_WAIT_SEC,
  modeKey,
  resolveBermudaChoice,
  REMASTERED_MAPS
};

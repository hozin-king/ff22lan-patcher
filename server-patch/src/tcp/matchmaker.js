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
 */

const crypto = require('crypto');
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
  const gm = Number(m.game_mode || 0);
  const grp = gm === 1 ? Number(m.group_mode || 0) : 0;
  return `${m.match_mode}:${gm}:${m.map_id}:${m.difficulty || 0}:${grp}`;
};

const TRAINING_MAP = 7;
const TRAINING_GAME_MODE = 23;
const TRAINING_MATCH_MODE = 5; // tcp.MatchMode.TRAINING
const ROOM_MATCH_MODE = 3;     // tcp.MatchMode.ROOM (custom room)

// Canonicalise a mode triple. Training only exists as map 7 + game_mode
// 23 (+ match_mode 5 outside custom rooms); any one of those markers
// arriving with stale companions (default map 1, group-record
// match_mode 1) is repaired to the catalogue triple instead of being
// handed to the match server as a mode it does not recognise.
function normalizeMode(mode) {
  const m = { ...(mode || {}) };
  const isTraining = Number(m.game_mode) === TRAINING_GAME_MODE
    || Number(m.match_mode) === TRAINING_MATCH_MODE;
  if (isTraining) {
    m.map_id = TRAINING_MAP;
    m.game_mode = TRAINING_GAME_MODE;
    if (Number(m.match_mode) !== ROOM_MATCH_MODE) m.match_mode = TRAINING_MATCH_MODE;
  }
  return m;
}
const isTrainingMode = (mode) => Number(mode && mode.game_mode) === TRAINING_GAME_MODE;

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

function enqueue(account, _gateway, rawMode, partyId = 0) {
  const accountId = account.uid || account.account_id;
  const bus = getBus();
  if (!bus || !accountId) return;
  const mode = normalizeMode(rawMode);
  enqueueOne(bus, account, mode, partyId, 1)
    .catch((e) => logger.warn(`[mm] enqueue uid=${accountId}: ${e.message}`));
  logger.info(`[mm] enqueue uid=${accountId} mode=${modeKey(mode)} host=${mode.host || '-'}${partyId ? ` party=${partyId}` : ''}`);
}

function enqueueParty(accounts, rawMode, partyId) {
  const bus = getBus();
  if (!bus || !Array.isArray(accounts) || !accounts.length) return;
  const mode = normalizeMode(rawMode);
  const pid = Number(partyId || 0);
  const ids = [];
  const partySize = accounts.filter((a) => Number(a && (a.uid || a.account_id) || 0)).length;
  for (const acc of accounts) {
    const accountId = Number(acc && (acc.uid || acc.account_id) || 0);
    if (!accountId) continue;
    ids.push(accountId);
    enqueueOne(bus, acc, mode, pid, partySize)
      .catch((e) => logger.warn(`[mm] enqueueParty uid=${accountId}: ${e.message}`));
  }
  logger.info(`[mm] enqueueParty party=${pid} players=[${ids.join(',')}] mode=${modeKey(mode)} host=${mode.host || '-'}`);
}

function cancel(accountId) {
  const bus = getBus();
  if (!bus || !accountId) return;
  bus.hdel(QUEUE_KEY, accountId).catch((e) => logger.warn(`[mm] cancel uid=${accountId}: ${e.message}`));
}

function cancelMany(accountIds) {
  const bus = getBus();
  const ids = (Array.isArray(accountIds) ? accountIds : []).map(Number).filter(Boolean);
  if (!bus || !ids.length) return;
  bus.hdel(QUEUE_KEY, ...ids).catch((e) => logger.warn(`[mm] cancelMany: ${e.message}`));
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
      const enough = entries.length >= MIN_PLAYERS;
      const timedOut = entries.some((e) => now - e.joinedAt >= TIMEOUT_MS);
      // Training is instant-entry: form as soon as the whole party is
      // queued instead of waiting out MIN_PLAYERS/MM_TIMEOUT_MS. The
      // grace covers a lost member write so a party can never wedge.
      const trainingReady = isTrainingMode(entries[0].mode)
        && (entries.length >= Math.max(1, ...entries.map((e) => Number(e.partySize) || 1))
          || entries.some((e) => now - e.joinedAt >= 1500));
      if (enough || timedOut || trainingReady) {
        const isBR = entries[0]?.mode && Number(entries[0].mode.game_mode) === 1;
        const size = isBR ? BR_MATCH_SIZE : MATCH_SIZE;
        await formMatch(entries.slice(0, size));
      }
    }
  } finally {
    ticking = false;
  }
}

async function formMatch(entries) {
  const bus = getBus();
  const matchId = await bus.incr(SEQ_KEY);
  const mode = normalizeMode(entries[0].mode);
  // Fleet: ONE shared instance address for the whole match. Static
  // (embedded): per-player address below, from each player's own
  // socket host — never the captain's for everybody (see header).
  const fleetAddr = fleet.pickServer();
  const secret = '00112233445566778899aabbccddeeff'; // hex; client does HexStringToByte()
  const ids = entries.map((e) => e.accountId);
  await bus.hdel(QUEUE_KEY, ...ids); // claim: remove from the shared queue so no other tick re-forms
  logger.info(`[mm] MATCH #${matchId} mode=${modeKey(mode)} players=[${ids.join(',')}] -> ${fleetAddr || 'per-player static'}`);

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
      } else if (groupMode > 0) {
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
  queueSize,
  startService,
  stopService,
  buildPrepareToken,
  accountSnapshot,
  accountFromSnapshot: accountFromLoadoutSnapshot,
  staticAddr,
  nextMatchId,
  normalizeMode,
  isTrainingMode
};

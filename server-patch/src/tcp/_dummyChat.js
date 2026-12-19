'use strict';

/**
 * _dummyChat.js — FF22 LAN dummy world-chat ("chat global ramai").
 *
 * Audit summary (why it is built this way):
 *  - GetLoginData advertises chat_addr=host:10200 (CHAT_PORT) and
 *    notification_channel=host:10300, but the stock server only listens on
 *    10300 (src/servers/tcp.js) and has NO handler for EProtocol.CHANNEL(18):
 *    world chat frames were "unrouted" and dropped, and nothing listened on
 *    the chat port at all.
 *  - The proven server->client push path is the TCP gateway's MessageNotify
 *    framing (gateway.notify / rooms.broadcast / groups.broadcast). Dummy
 *    chat rides exactly that path as CHANNEL/TEXT_MSG_NTF(2) carrying a
 *    tcp.TextMsgReq — the same message a real player's world-chat send is
 *    relayed as by handlers/ChannelChat.js.
 *  - No fake sessions: dummy players never connect, never get a token, and
 *    are never written to the DB (same rule as handlers/_dummy.js). A dummy
 *    message is just a TextMsgReq whose sender_id/profile come from the
 *    static dummy roster, emitted by the host process itself.
 *  - Host-only scheduler: start() is called only from the TCP gateway
 *    process (createGateway/createChatGateway), never from the HTTP tier.
 *    In the embedded phone build that is the single host process; in a
 *    multi-gateway deployment set FF22_DUMMY_CHAT_HOST=0 on non-host nodes.
 *  - Deterministic schedule: the ambient message for a time slot is a pure
 *    function of the slot number (speaker rotation + line + in-slot offset),
 *    so restarts/replays produce the same sequence and tests can simulate
 *    any moment without timers. Replies are rate-limited and never chain
 *    (only a real player's message can trigger one).
 *
 * Flags: requires FF22_DUMMY=1 (roster flag); FF22_DUMMY_CHAT=0 disables
 * dummy chat only (real player world chat keeps working).
 * FF22_DUMMY_CHAT_INTERVAL_MS tunes ambient cadence (default 45000,
 * clamped 20000..300000).
 */

const dummy = require('../handlers/_dummy');
const { normalizeAccountRank } = require('../db/rank');
const moderation = require('./_chatModeration');

// tcp.EProtocol.Proto.CHANNEL / tcp.EChannel.Proto / tcp.EChannel.ChannelType
const PROTOCOL_CHANNEL = 18;
const SUBCMD_TEXT_MSG_NTF = 2;
const CHANNEL_TYPE_WHISPER = 2;
const CHANNEL_TYPE_WORLD = 5;
const DEFAULT_WORLD_CHANNEL_ID = 1;

// World-chat history kept for the life of the server process so a player who
// opens chat global (JOIN_CHANNEL) immediately sees a living channel instead
// of an empty box until the next ambient slot (up to ~67s later — on device
// that read as "chat global tidak ada/tidak tampil").
const WORLD_HISTORY_MAX = 60;
const WORLD_HISTORY_REPLAY = 30;
const WORLD_SEED_BACKLOG = 12;

const DEFAULT_INTERVAL_MS = 45000;
const MIN_INTERVAL_MS = 20000;
const MAX_INTERVAL_MS = 300000;
// Reply anti-spam: a named dummy answers readily, keyword-only chatter is
// answered at most once per global window, and no sender can farm replies.
const REPLY_GLOBAL_COOLDOWN_MS = 15000;
const REPLY_SENDER_COOLDOWN_MS = 20000;
const REPLY_NAMED_SENDER_COOLDOWN_MS = 8000;

function chatEnabled(env = process.env) {
  if (!dummy.enabled(env)) return false;
  const v = String((env && env.FF22_DUMMY_CHAT) || '').trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'no' || v === 'off');
}

function hostEnabled(env = process.env) {
  const v = String((env && env.FF22_DUMMY_CHAT_HOST) || '').trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'no' || v === 'off');
}

function intervalMs(env = process.env) {
  const n = Number(env && env.FF22_DUMMY_CHAT_INTERVAL_MS);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_INTERVAL_MS;
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.floor(n)));
}

// --- deterministic helpers ---------------------------------------------------
function hash32(seed) {
  let h = (seed >>> 0) || 1;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

// Deterministic permutation of [0..n) for one rotation block, so every dummy
// speaks once per block but the order changes block to block.
function permutation(n, block) {
  const idx = Array.from({ length: n }, (_, i) => i);
  let s = hash32(0x9e3779b9 ^ Math.imul(block + 1, 2654435761));
  for (let i = n - 1; i > 0; i--) {
    s = hash32(s ^ i);
    const j = s % (i + 1);
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx;
}

// --- ambient lines (natural Indonesian, lobby chatter) -----------------------
// {guild} = speaker's guild, {other} = another dummy's nickname.
const AMBIENT = Object.freeze({
  mabar: [
    'mabar BR yuk, kurang satu nih',
    'ada yang mau push rank bareng? gas',
    'squad santai aja, yang penting kompak',
    'mabar CS yuk, lagi pengen main cepat',
    'siapa on? butuh teman duo nih',
    'gas mabar, jangan afk ya wkwk',
    'main BR ranked yuk, poin lagi naik nih',
    'ada slot kosong di squad, yang mau join chat aja',
    'mabar santai dulu pemanasan, habis itu ranked',
    'yuk mabar, aku bawa medkit banyak nih'
  ],
  guild: [
    'guild {guild} masih buka member, yang aktif merapat',
    'yang belum punya guild, {guild} lagi rekrut nih',
    'nanti malam kumpul guild ya, jangan lupa',
    'honor guild naik terus, mantap tim {guild}',
    'ada yang mau bantu misi guild hari ini?',
    '{guild} santai tapi aktif, cocok buat yang main malam'
  ],
  room: [
    'ada yang buka custom room? ikut dong',
    'bikin room CS yuk, 4 lawan 4 seru nih',
    'room lagi sepi, ayo ramaikan',
    'siapa mau custom BR? biar latihan aim',
    'kalau ada room jangan lupa undang ya',
    'custom room yuk, map bebas yang penting seru'
  ],
  match: [
    'baru booyah, deg-degan di zona terakhir wkwk',
    'tadi hampir booyah, kalah duel jarak dekat',
    'kill 8 barusan, lagi hoki nih',
    'zona jahat banget match tadi',
    'headshot terakhir mantap, langsung booyah',
    'match tadi rusuh banget di peak',
    'baru turun langsung ketemu squad, langsung kabur',
    'revive teman di detik terakhir, untung selamat',
    'loot bagus tapi aim lagi kacau, sayang banget',
    'CS tadi comeback, sempat kalah 0-3 dulu'
  ],
  greeting: [
    'halo semua, selamat malam',
    'hai, ada yang baru login juga?',
    'salam kenal dari {guild}',
    'halo {other}, baru kelihatan lagi',
    'malam semua, lobby lagi ramai ya',
    'hai hai, semangat mainnya'
  ],
  general: [
    'ping lagi enak nih, main ranked enak',
    'ada yang sudah coba mode baru?',
    'senjata favorit kalian apa buat jarak dekat?',
    '{other} kemarin booyah terus, ajari dong',
    'jangan lupa klaim hadiah harian ya',
    'main santai aja, yang penting happy',
    'ada tips biar aim lebih stabil?',
    'kostum baru keren juga ya',
    'lagi nabung buat beli bundle, sabar dulu',
    'server LAN enak, tidak pakai kuota wkwk'
  ]
});
const AMBIENT_CATEGORIES = Object.keys(AMBIENT);
const ALL_LINES = AMBIENT_CATEGORIES.flatMap((c) => AMBIENT[c].map((text) => ({ category: c, text })));

function roster(region) {
  return dummy.dummyAccounts(region);
}

function shortName(nickname) {
  // Bare given name of a CamelCase nickname (RakaPratama -> Raka), so a
  // player can summon a speaker by first name as well as full nickname.
  const m = String(nickname || '').match(/^[A-Z][a-z]+/);
  return m ? m[0] : String(nickname || '');
}

function fillLine(text, speaker, other) {
  return text
    .replace('{guild}', (speaker.clan && speaker.clan.name) || 'guild kami')
    .replace('{other}', other ? other.nickname : 'teman-teman');
}

/**
 * The ambient message scheduled for `slot` (pure/deterministic).
 * Speaker: rotation order for the block, preferring a dummy whose simulated
 * presence is online at that moment (falls forward in the rotation).
 */
// --- recruitment ("tab Rekrut") ---------------------------------------------
// A recruit message is a world TextMsgReq carrying the recruiter's
// group_id (the client files group_id != 0 messages under the Rekrut tab
// with a join button; GROUP/JOIN on that id materialises the dummy
// captain's group — see ZDummySocialTcp). Dummy chat used to send only
// group_id=0 chatter, so the Rekrut tab was permanently empty. Every
// third ambient slot is now a recruit post from a rotating dummy captain
// (group_id = captain uid, joinable), and the seeded backlog contains
// recruit posts too, so the tab is alive the moment it is opened.
const RECRUIT_LINES = Object.freeze([
  'rekrut squad BR, kurang 2 nih, yang aktif gas join',
  'butuh teman mabar CS 4v4, langsung masuk grup ya',
  'rekrut duo push rank, santai tapi kompak',
  'squad kami kurang satu, yang mau mabar join aja',
  'rekrut teman custom room CS, gas merapat',
  'butuh 1 pemain lagi buat squad, join grupku ya',
  'mabar BR ranked yuk, slot masih kosong nih',
  'rekrut squad santai malam ini, yang on join'
]);
const RECRUIT_EVERY_SLOTS = 3;
function isRecruitSlot(slot) {
  return ((slot % RECRUIT_EVERY_SLOTS) + RECRUIT_EVERY_SLOTS) % RECRUIT_EVERY_SLOTS === RECRUIT_EVERY_SLOTS - 1;
}
function recruitForSlot(slot, region) {
  const captains = roster(region).filter(
    (a) => a.ff22_dummy_member_type === dummy.MEMBER_TYPE.CAPTAIN);
  const pool = captains.length ? captains : roster(region);
  const speaker = pool[hash32(Math.imul(slot + 1, 2654435761) ^ 0x9e37) % pool.length];
  const content = RECRUIT_LINES[hash32(slot ^ 0x51ab) % RECRUIT_LINES.length];
  // A real recruit post (tombol Rekrut) carries extra_info alongside
  // group_id; dummy posts shipped extra_info='' and the client filed
  // them as plain world chat, leaving the Rekrut tab empty
  // ("TIDAK ADA PESAN!") even though the posts were broadcast. Carry
  // the same recruit payload shape: group + mode + seats, so a client
  // filtering/parsing extra_info files the post under Rekrut with its
  // join button. group_mode 3 = QUAD, game_mode 1 = BattleRoyale,
  // matching the materialised dummy group (ZDummySocialTcp).
  const extraInfo = JSON.stringify({
    group_id: Number(speaker.uid), group_mode: 3, game_mode: 1,
    member_num: 2, max_member_num: 4, recruit: 1
  });
  return { speaker, category: 'recruit', content, groupId: Number(speaker.uid), extraInfo, recruit: true };
}

function ambientForSlot(slot, region) {
  if (isRecruitSlot(slot)) return recruitForSlot(slot, region);
  const players = roster(region);
  const n = players.length;
  const block = Math.floor(slot / n);
  const order = permutation(n, block);
  const start = ((slot % n) + n) % n;
  const slotMs = slot * DEFAULT_INTERVAL_MS; // presence bucket reference only
  let speaker = players[order[start]];
  for (let k = 0; k < n; k++) {
    const cand = players[order[(start + k) % n]];
    const online = typeof dummy.onlineNow === 'function'
      ? dummy.onlineNow(cand.uid, slotMs)
      : dummy.isOnline(cand.uid);
    if (online || k === n - 1) { speaker = cand; break; }
  }
  const line = ALL_LINES[hash32(Math.imul(slot + 1, 40503) ^ 0x51ab) % ALL_LINES.length];
  const other = players[(players.indexOf(speaker) + 1 + (hash32(slot ^ 0x77) % (n - 1))) % n];
  return { speaker, category: line.category, content: fillLine(line.text, speaker, other) };
}

function slotForTime(nowMs, ivl = intervalMs()) {
  return Math.floor(nowMs / ivl);
}

// In-slot send offset (0 .. ivl/2) so messages do not land on a metronome.
function slotDueMs(slot, ivl = intervalMs()) {
  return slot * ivl + (hash32(slot ^ 0x2c1b) % Math.floor(ivl / 2));
}

// --- wire message --------------------------------------------------------------
function briefProfile(account) {
  const si = (account && account.selected_items) || {};
  let rank = 1;
  try { rank = normalizeAccountRank(account).rank || 1; } catch (e) { /* keep 1 */ }
  return {
    nickname: moderation.censorText(String((account && account.nickname) || 'Player').slice(0, 32)).text,
    head_pic: si.head_pic || 902000011,
    banner_id: si.banner_id || 901000036,
    rank,
    pin_id: 0,
    role: 0
  };
}

function buildTextMsg(account, content, opts = {}) {
  return {
    sender_id: Number(account.uid),
    channel_id: Number(opts.channelId) || DEFAULT_WORLD_CHANNEL_ID,
    channel_type: opts.channelType != null ? Number(opts.channelType) : CHANNEL_TYPE_WORLD,
    content: moderation.censorText(String(content).slice(0, 240)).text,
    send_at: Math.floor((opts.nowMs || Date.now()) / 1000),
    group_id: Number(opts.groupId) || 0,
    msg_type: Number(opts.msgType) || 0, // EChannel.MsgType.DEFAULT
    extra_info: opts.extraInfo || '',
    profile: briefProfile(account),
    channel_lang: opts.lang || 'id'
  };
}

// --- world history -------------------------------------------------------------
// Module-level (one gateway/host process owns chat). Every world message that
// is actually broadcast — ambient, dummy reply, real player — is recorded
// here exactly once at its creation point; replays never re-record.
const worldHistoryStore = [];
let worldSeeded = false;

function recordWorldMessage(msg) {
  if (!msg || Number(msg.channel_type) !== CHANNEL_TYPE_WORLD) return null;
  const copy = Object.assign({}, msg, {
    content: moderation.censorText(String(msg.content || '')).text,
    profile: Object.assign({}, msg.profile || {})
  });
  worldHistoryStore.push(copy);
  while (worldHistoryStore.length > WORLD_HISTORY_MAX) worldHistoryStore.shift();
  return copy;
}

function worldHistory(limit = WORLD_HISTORY_REPLAY) {
  return worldHistoryStore.slice(-Math.max(0, limit));
}

/**
 * Seed a believable backlog from the deterministic ambient schedule when the
 * server just started and no world message exists yet, so the first player
 * to open chat global sees recent chatter (timestamps spread over the past
 * slots) instead of an empty channel. No-op once real history exists or
 * dummy chat is disabled.
 */
function seedWorldHistory(nowMs = Date.now(), region, env = process.env) {
  if (worldSeeded || worldHistoryStore.length || !chatEnabled(env)) return 0;
  worldSeeded = true;
  const ivl = intervalMs(env);
  const slot = slotForTime(nowMs, ivl);
  let seeded = 0;
  for (let i = WORLD_SEED_BACKLOG; i >= 1; i--) {
    const s = slot - i;
    const amb = ambientForSlot(s, region);
    // Timestamps are compressed into the last ~2.5 minutes instead of the
    // literal past slots (up to ~9 min old at the 45s cadence): a client
    // that filters the Rekrut tab / chat list by recency must not file
    // the whole seeded backlog as stale and show an empty tab. Order and
    // speaker/line determinism are unchanged; the freshest seeded recruit
    // post is at most ~36s old.
    recordWorldMessage(buildTextMsg(amb.speaker, amb.content, {
      nowMs: nowMs - i * 12000, groupId: amb.groupId || 0, extraInfo: amb.extraInfo || ''
    }));
    seeded += 1;
  }
  return seeded;
}

// A joiner must always see at least one FRESH recruit post: the Rekrut
// tab is the first thing players check and an all-stale backlog reads as
// "Rekrut kosong" even when global chat itself works. If no recruit post
// (group_id != 0) exists in history from the last 3 minutes, record one
// now (rotating dummy captain, joinable group_id) so the replay below
// carries it; ambient recruit slots keep it alive for everyone after.
const RECRUIT_FRESH_MS = 180000;
function ensureFreshRecruit(nowMs = Date.now(), region, env = process.env) {
  if (!chatEnabled(env)) return null;
  const fresh = worldHistoryStore.some((m) => Number(m.group_id) !== 0
    && nowMs - Number(m.send_at || 0) * 1000 <= RECRUIT_FRESH_MS);
  if (fresh) return null;
  const slot = slotForTime(nowMs, intervalMs(env));
  // Nearest recruit slot at/after now keeps speaker/line deterministic.
  let s = slot;
  while (!isRecruitSlot(s)) s += 1;
  const amb = recruitForSlot(s, region);
  return recordWorldMessage(buildTextMsg(amb.speaker, amb.content, {
    nowMs, groupId: amb.groupId || 0, extraInfo: amb.extraInfo || ''
  }));
}

function clearWorldHistory() {
  worldHistoryStore.length = 0;
  worldSeeded = false;
}

/**
 * Replay recent world history to one session entry (the joiner), rewriting
 * channel_id/lang to the channel that entry actually joined — a client that
 * filters by its joined channel/lang must not drop the backlog. Returns the
 * number of messages sent.
 */
function replayWorldHistory(gateway, entry, opts = {}) {
  if (!gateway || !entry || typeof gateway.notifyEntry !== 'function') return 0;
  seedWorldHistory(opts.nowMs || Date.now(), entry.account && entry.account.region, opts.env);
  ensureFreshRecruit(opts.nowMs || Date.now(), entry.account && entry.account.region, opts.env);
  const channelId = Number(entry.worldChannelId) || DEFAULT_WORLD_CHANNEL_ID;
  const lang = entry.worldLang || 'id';
  let sent = 0;
  for (const msg of worldHistory(opts.limit || WORLD_HISTORY_REPLAY)) {
    if (moderation.isHidden(entry.account && entry.account.uid, msg.sender_id, CHANNEL_TYPE_WORLD)) continue;
    if (moderation.isMessageHidden(msg.sender_id, msg.content)) continue;
    const copy = Object.assign({}, msg, {
      channel_id: channelId, channel_lang: lang,
      content: moderation.censorText(String(msg.content || '')).text
    });
    if (gateway.notifyEntry(entry, PROTOCOL_CHANNEL, SUBCMD_TEXT_MSG_NTF, 'tcp.TextMsgReq', copy)) sent += 1;
  }
  return sent;
}

/**
 * Broadcast a world-chat message to every connected real player, exactly once
 * per account. Socket choice adapts to what the client actually does: the
 * socket the client itself used for CHANNEL traffic (entry.chatVia, set by
 * ChannelChat on JOIN/TEXT) wins; otherwise the chat-port socket; otherwise
 * the notification socket. channel_id/channel_lang are rewritten per
 * recipient to the channel that session joined, so a client filtering on
 * its joined channel/lang does not silently drop ambient messages that were
 * built with the default channel. Sessions that left the world channel
 * (worldChat === false) are skipped. Returns recipient count.
 */
function entryRank(entry, isChat) {
  if (entry && entry.chatVia) return 3;
  if (isChat) return 2;
  return 1;
}

// Tie-break inside one rank: the most recently active socket wins. A
// reconnected client leaves its old chat socket half-open; first-seen
// used to win forever, so echo/ambient went to the dead socket and the
// live chat UI stayed empty even though the server "sent" everything.
function entryFreshness(entry) {
  return Math.max(Number(entry && entry.chatViaAt) || 0,
    Number(entry && entry.lastSeen) || 0);
}

function pickEntry(gateway, uid) {
  let best = null;
  let bestRank = 0;
  let bestFresh = -1;
  const consider = (entry, isChat) => {
    if (!entry || !entry.account || Number(entry.account.uid) !== Number(uid)) return;
    const rank = entryRank(entry, isChat);
    const fresh = entryFreshness(entry);
    if (rank > bestRank || (rank === bestRank && fresh > bestFresh)) {
      best = entry; bestRank = rank; bestFresh = fresh;
    }
  };
  if (gateway && gateway.sessions) for (const entry of gateway.sessions.values()) consider(entry, false);
  if (gateway && gateway.chatSessions) for (const entry of gateway.chatSessions.values()) consider(entry, true);
  return best;
}

function broadcastViaGateway(gateway, msg) {
  if (!gateway) return 0;
  // Recruit posts (group_id != 0) are delivered even to a session that
  // sent LEAVE_CHANNEL for the world channel: switching from the World
  // tab to the Rekrut tab is exactly when the client may leave world,
  // and skipping the chatVia socket then diverted every recruit post
  // to the notification socket, which the chat UI does not read — the
  // Rekrut tab stayed empty while the server logged successful sends.
  // Plain world chatter still honours LEAVE. Rank still prefers the
  // chatVia socket, so the post lands where the chat UI listens.
  const isRecruitMsg = Number(msg && msg.group_id) !== 0;
  const byUid = new Map();
  const consider = (entry, isChat) => {
    if (!entry || !entry.account) return;
    if (entry.worldChat === false && !isRecruitMsg) return;
    const uid = Number(entry.account.uid);
    if (!uid || dummy.isDummyPlayerId(uid)) return; // never to a dummy (none connect anyway)
    const rank = entryRank(entry, isChat);
    const fresh = entryFreshness(entry);
    const prev = byUid.get(uid);
    if (!prev || rank > prev.rank
      || (rank === prev.rank && fresh > prev.fresh)) {
      byUid.set(uid, { entry, rank, fresh });
    }
  };
  if (gateway.sessions) for (const entry of gateway.sessions.values()) consider(entry, false);
  if (gateway.chatSessions) for (const entry of gateway.chatSessions.values()) consider(entry, true);
  let sent = 0;
  for (const { entry } of byUid.values()) {
    if (moderation.isHidden(entry.account.uid, msg.sender_id, CHANNEL_TYPE_WORLD)) continue;
    if (Number(entry.account.uid) !== Number(msg.sender_id)
        && moderation.isMessageHidden(msg.sender_id, msg.content)) continue;
    const copy = Object.assign({}, msg, {
      channel_id: Number(entry.worldChannelId) || msg.channel_id,
      channel_lang: entry.worldLang || msg.channel_lang
    });
    let ok = false;
    if (typeof gateway.notifyEntry === 'function') {
      ok = gateway.notifyEntry(entry, PROTOCOL_CHANNEL, SUBCMD_TEXT_MSG_NTF, 'tcp.TextMsgReq', copy);
    } else if (typeof gateway.notify === 'function') {
      ok = gateway.notify(Number(entry.account.uid), PROTOCOL_CHANNEL, SUBCMD_TEXT_MSG_NTF, 'tcp.TextMsgReq', copy);
    }
    if (ok) sent += 1;
  }
  return sent;
}

// --- replies -------------------------------------------------------------------
const INTENTS = [
  { intent: 'greeting', words: ['halo', 'hai', 'hello', 'pagi', 'siang', 'sore', 'malam', 'assalamualaikum', 'permisi'] },
  { intent: 'guild', words: ['guild', 'clan', 'klan', 'gabung guild', 'join guild', 'rekrut'] },
  { intent: 'room', words: ['room', 'custom', 'kostum room', 'buka room'] },
  { intent: 'mabar', words: ['mabar', 'main bareng', 'push rank', 'ranked', 'duo', 'squad', 'party', 'invite', 'undang', 'gas main', 'main yuk', 'cs yuk', 'br yuk'] },
  { intent: 'win', words: ['booyah', 'menang', 'win', 'juara'] },
  { intent: 'lose', words: ['kalah', 'lose', 'zonk', 'mati terus', 'turun rank'] },
  { intent: 'thanks', words: ['makasih', 'terima kasih', 'thanks', 'thank you'] },
  { intent: 'question', words: ['gimana', 'bagaimana', 'kenapa', 'apa', 'siapa', 'kapan', 'dimana', 'di mana', '?'] }
];

const REPLIES = Object.freeze({
  greeting: [
    'halo juga {name}, baru login ya?',
    'hai {name}, salam kenal',
    'halo {name}, lagi mau main apa nih?'
  ],
  guild: [
    '{name} lagi cari guild? {guild} masih ada slot, santai tapi aktif',
    'kalau mau gabung {guild} chat aja ya {name}, tidak pakai syarat ribet',
    'guild kami {guild} lagi rekrut member aktif nih {name}'
  ],
  room: [
    'custom room yuk {name}, aku ikut kalau dibuka',
    'buka room aja {name}, nanti aku merapat',
    'room CS seru tuh {name}, gas bikin'
  ],
  mabar: [
    'gas mabar {name}, aku lagi on nih',
    'yuk {name}, squad santai aja ya',
    'boleh {name}, push rank pelan-pelan yang penting kompak',
    'aku ikut {name}, jangan afk ya wkwk'
  ],
  win: [
    'mantap {name}, booyah terus ya',
    'keren {name}, tadi match-nya seru pasti',
    'selamat {name}, pertahankan streak-nya'
  ],
  lose: [
    'sabar {name}, match berikutnya balas',
    'tidak apa-apa {name}, zona memang kadang jahat',
    'semangat {name}, habis ini mabar biar tidak sendirian'
  ],
  thanks: [
    'sama-sama {name}',
    'siap {name}, santai aja',
    'dengan senang hati {name}'
  ],
  question: [
    'menurutku santai aja dulu {name}, nanti juga ketemu ritmenya',
    'coba tanya di guild juga {name}, biasanya ada yang tahu',
    'aku juga lagi belajar {name}, kita sama-sama coba ya'
  ],
  named: [
    'iya {name}, aku di sini, kenapa?',
    'halo {name}, ada apa nih?',
    'siap {name}, lagi on kok, mau mabar?'
  ]
});

function sanitizeName(name) {
  return String(name || 'teman').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24) || 'teman';
}

/**
 * Decide whether/how a dummy answers a real player's world-chat text.
 * Returns { speaker, intent, named, content } or null. Pure except for the
 * roster presence rotation; `seed` makes speaker/line choice deterministic.
 */
function planReply(text, senderAccount, seed = 0, region) {
  const raw = String(text || '');
  const lower = ` ${raw.toLowerCase()} `;
  if (!raw.trim()) return null;
  const players = roster(region || (senderAccount && senderAccount.region));

  // Named dummy: full nickname or bare given name as a whole word.
  let named = null;
  for (const p of players) {
    const full = p.nickname.toLowerCase();
    const bare = shortName(p.nickname).toLowerCase();
    if (lower.includes(full) || new RegExp(`(^|[^a-z])${bare}([^a-z]|$)`).test(lower)) { named = p; break; }
  }

  let intent = null;
  for (const rule of INTENTS) {
    if (rule.words.some((w) => (w === '?' ? raw.includes('?') : lower.includes(w)))) { intent = rule.intent; break; }
  }
  if (!named && !intent) return null;
  if (named && !intent) intent = 'named';

  const h = hash32(seed ^ hash32(raw.length * 131 + Number(senderAccount && senderAccount.uid || 0)));
  let speaker = named;
  if (!speaker) {
    // Prefer an online dummy; deterministic walk from a hashed start.
    const start = h % players.length;
    speaker = players[start];
    for (let k = 0; k < players.length; k++) {
      const cand = players[(start + k) % players.length];
      const online = typeof dummy.onlineNow === 'function'
        ? dummy.onlineNow(cand.uid, seed * 1000)
        : dummy.isOnline(cand.uid);
      if (online) { speaker = cand; break; }
    }
  }
  const pool = REPLIES[intent] || REPLIES.named;
  const line = pool[h % pool.length];
  const content = line
    .replace('{name}', sanitizeName(senderAccount && senderAccount.nickname))
    .replace('{guild}', (speaker.clan && speaker.clan.name) || 'guild kami');
  return { speaker, intent, named: !!named, content };
}

// --- scheduler / runtime ---------------------------------------------------------
function createDummyChat(deps = {}) {
  const logger = deps.logger || console;
  const now = deps.now || (() => Date.now());
  const setTimeoutFn = deps.setTimeoutFn || setTimeout;
  const broadcast = deps.broadcast; // (msgObj) => recipientCount
  const env = deps.env || process.env;
  let lastSlotSent = null;
  let lastReplyAt = 0;
  let lastAmbientAt = 0;
  const lastReplyBySender = new Map();
  const lastJoinBurstByUid = new Map();
  let timer = null;

  function tick() {
    if (!chatEnabled(env) || !hostEnabled(env) || typeof broadcast !== 'function') return 0;
    const ivl = intervalMs(env);
    const t = now();
    const slot = slotForTime(t, ivl);
    if (slot === lastSlotSent || t < slotDueMs(slot, ivl)) return 0;
    lastSlotSent = slot; // mark even if nobody is online: never burst-catch-up
    const { speaker, category, content, groupId, extraInfo } = ambientForSlot(slot);
    const msg = buildTextMsg(speaker, content, {
      nowMs: t, channelId: state.channelId, lang: state.lang, groupId: groupId || 0, extraInfo: extraInfo || ''
    });
    const sent = broadcast(msg) || 0;
    if (sent > 0) {
      lastAmbientAt = t;
      recordWorldMessage(msg);
      logger.info(`[dummy-chat] slot=${slot} ${speaker.nickname} (${category}) -> ${sent} player(s): ${content}`);
    }
    return sent;
  }

  // A player just opened chat global: if the channel has been quiet, one
  // dummy speaks within a few seconds so the channel visibly lives (history
  // replay alone can look frozen). Rate-limited per account and globally.
  function onWorldJoin(account) {
    if (!chatEnabled(env) || !hostEnabled(env) || typeof broadcast !== 'function') return null;
    if (!account || dummy.isDummyPlayerId(account.uid)) return null;
    const t = now();
    if (t - lastAmbientAt < 20000) return null;
    if (t - (lastJoinBurstByUid.get(Number(account.uid)) || 0) < 60000) return null;
    lastJoinBurstByUid.set(Number(account.uid), t);
    lastAmbientAt = t; // reserve the slot so joins cannot farm bursts
    const slot = slotForTime(t, intervalMs(env));
    const { speaker, category, content, groupId, extraInfo } = ambientForSlot(slot + 7919, account.region);
    const delay = 2000 + (hash32(slot ^ Number(account.uid)) % 3000); // 2–5s
    const handle = setTimeoutFn(() => {
      if (!chatEnabled(env)) return;
      const msg = buildTextMsg(speaker, content, {
        nowMs: now(), channelId: state.channelId, lang: state.lang, groupId: groupId || 0, extraInfo: extraInfo || ''
      });
      const sent = broadcast(msg) || 0;
      if (sent > 0) {
        recordWorldMessage(msg);
        logger.info(`[dummy-chat] join-burst ${speaker.nickname} (${category}) -> ${sent}: ${content}`);
      }
    }, delay);
    if (handle && typeof handle.unref === 'function') handle.unref();
    return { speaker, category, content, delay };
  }

  const state = { channelId: DEFAULT_WORLD_CHANNEL_ID, lang: 'id' };

  function noteWorldChannel(channelId, lang) {
    if (Number(channelId)) state.channelId = Number(channelId);
    if (lang) state.lang = String(lang).slice(0, 8);
  }

  // Called by ChannelChat after relaying a real player's world message.
  function onPlayerMessage(account, content) {
    if (!chatEnabled(env) || !hostEnabled(env) || typeof broadcast !== 'function') return null;
    if (!account || dummy.isDummyPlayerId(account.uid)) return null; // dummies never trigger replies
    const t = now();
    const plan = planReply(content, account, Math.floor(t / 1000), account.region);
    if (!plan) return null;
    const senderCooldown = plan.named ? REPLY_NAMED_SENDER_COOLDOWN_MS : REPLY_SENDER_COOLDOWN_MS;
    if (t - (lastReplyBySender.get(Number(account.uid)) || 0) < senderCooldown) return null;
    if (!plan.named && t - lastReplyAt < REPLY_GLOBAL_COOLDOWN_MS) return null;
    lastReplyBySender.set(Number(account.uid), t);
    lastReplyAt = t;
    const delay = 2500 + (hash32(Math.floor(t / 1000) ^ Number(account.uid)) % 3500); // 2.5–6s, human-ish
    const handle = setTimeoutFn(() => {
      if (!chatEnabled(env)) return;
      const msg = buildTextMsg(plan.speaker, plan.content, {
        nowMs: now(), channelId: state.channelId, lang: state.lang
      });
      const sent = broadcast(msg) || 0;
      if (sent > 0) {
        recordWorldMessage(msg);
        logger.info(`[dummy-chat] reply ${plan.speaker.nickname} (${plan.intent}) -> ${sent}: ${plan.content}`);
      }
    }, delay);
    if (handle && typeof handle.unref === 'function') handle.unref();
    return plan;
  }

  // Overlay optimasi: bangun tepat saat slot berikutnya jatuh tempo,
  // bukan polling tiap 5 detik (12 bangun/menit -> ~1,3/menit pada
  // interval 45 detik). Pesan ambient tetap per slot yang sama; hanya
  // keterlambatan kirim 0-5 detik sesudah due yang hilang.
  function scheduleNext() {
    const ivl = intervalMs(env);
    const t = now();
    const slot = slotForTime(t, ivl);
    let due = slotDueMs(slot, ivl);
    if (slot === lastSlotSent || due <= t) due = slotDueMs(slot + 1, ivl);
    const delay = Math.min(ivl, Math.max(250, due - t));
    timer = setTimeout(() => { timer = null; tick(); if (started) scheduleNext(); }, delay);
    if (timer.unref) timer.unref();
    return timer;
  }
  let started = false;
  function start() {
    if (started) return timer;
    started = true;
    scheduleNext();
    logger.info(`[dummy-chat] scheduler up (host-only, interval=${intervalMs(env)}ms, enabled=${chatEnabled(env)})`);
    return timer;
  }
  function stop() { started = false; if (timer) { clearTimeout(timer); timer = null; } }

  return { tick, onPlayerMessage, onWorldJoin, noteWorldChannel, start, stop, state };
}

// Process-wide singleton bound to the gateway (host process only).
let singleton = null;
function startForGateway(gateway, logger) {
  if (singleton) return singleton;
  singleton = createDummyChat({
    logger,
    broadcast: (msg) => broadcastViaGateway(gateway, msg)
  });
  singleton.start();
  return singleton;
}
function forGateway(gateway, logger) {
  return singleton || startForGateway(gateway, logger);
}

module.exports = {
  PROTOCOL_CHANNEL,
  SUBCMD_TEXT_MSG_NTF,
  CHANNEL_TYPE_WHISPER,
  CHANNEL_TYPE_WORLD,
  DEFAULT_WORLD_CHANNEL_ID,
  WORLD_HISTORY_MAX,
  recordWorldMessage,
  worldHistory,
  seedWorldHistory,
  ensureFreshRecruit,
  clearWorldHistory,
  replayWorldHistory,
  pickEntry,
  AMBIENT,
  REPLIES,
  chatEnabled,
  hostEnabled,
  intervalMs,
  hash32,
  permutation,
  ambientForSlot,
  recruitForSlot,
  isRecruitSlot,
  RECRUIT_LINES,
  slotForTime,
  slotDueMs,
  briefProfile,
  buildTextMsg,
  broadcastViaGateway,
  planReply,
  createDummyChat,
  startForGateway,
  forGateway
};

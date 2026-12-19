'use strict';

/**
 * _friendChat.js — friend DM (whisper) chat for FF22 LAN.
 *
 * Why this exists: ChannelChat only routed the WORLD channel; every
 * TEXT_MSG with channel_type=WHISPER(2) was logged and dropped, so sending
 * a message to a friend did nothing at all — no echo for the sender, no
 * delivery to the friend, no dummy reply, no history. This module is the
 * whisper counterpart:
 *
 *   send    TEXT_MSG(1) channel_type=2, channel_id=<peer account id>
 *           -> echo TEXT_MSG_NTF(2) back to the sender (channel_id=peer)
 *           -> deliver TEXT_MSG_NTF to the peer when it is a real player
 *              online (channel_id=<sender id>, so the peer's client threads
 *              it under the sender)
 *           -> store in the pair history (server-process lifetime)
 *           -> when the peer is a dummy friend, it answers naturally after
 *              a human-ish delay (contextual lines, never the same line
 *              twice in a row, spam coalesced into one reply)
 *   history JOIN_CHANNEL channel_type=2 (opening the DM thread), a world
 *           JOIN, or chat-port auth replays the stored pair history to
 *           that session (once per pair per session, so no duplicates on
 *           the same socket). Offline real peers get their history the
 *           same way when they next connect/open chat.
 *
 * Identity is always rebuilt from the authenticated session (sender_id /
 * profile are never trusted from the client), exactly like world chat.
 * Dummy peers never get a session/token/DB row: their reply is a
 * TextMsgReq built from the static roster, pushed by the host process.
 * With FF22_DUMMY off, real-to-real DM still works; only dummy replies
 * (and dummy peers themselves) disappear.
 *
 * Peer-id assumption: channel_id carries the peer account id (group_id is
 * accepted as a fallback). The raw fields are logged by ChannelChat so a
 * device log can prove/disprove this on the next test.
 */

const dummy = require('../handlers/_dummy');
const dummyChat = require('./_dummyChat');
const moderation = require('./_chatModeration');

const PROTOCOL_CHANNEL = dummyChat.PROTOCOL_CHANNEL; // 18
const SUBCMD_TEXT_MSG_NTF = dummyChat.SUBCMD_TEXT_MSG_NTF; // 2
const CHANNEL_TYPE_WHISPER = dummyChat.CHANNEL_TYPE_WHISPER; // 2

const HISTORY_PER_PAIR_MAX = 100;
const HISTORY_REPLAY_PER_PAIR = 30;
const HISTORY_REPLAY_PAIRS_MAX = 20;
const PAIRS_MAX = 500; // bound memory on a long-lived host process
const REPLY_DELAY_MIN_MS = 1800;
const REPLY_DELAY_SPREAD_MS = 3200; // 1.8–5s, human-ish

// pairKey -> { messages: [{sender_id, content, send_at, profile}],
//              lastReplyText, replyCount, pendingTimer, pendingText }
const pairs = new Map();

function pairKey(a, b) {
  const x = Number(a); const y = Number(b);
  return x < y ? `${x}:${y}` : `${y}:${x}`;
}

function pairStore(a, b) {
  const key = pairKey(a, b);
  let store = pairs.get(key);
  if (!store) {
    if (pairs.size >= PAIRS_MAX) {
      // Drop the oldest pair (Map keeps insertion order).
      const oldest = pairs.keys().next().value;
      if (oldest) pairs.delete(oldest);
    }
    store = { messages: [], lastReplyText: '', replyCount: 0, pendingTimer: null, pendingText: '' };
    pairs.set(key, store);
  }
  return store;
}

function recordDm(senderId, peerId, msg) {
  const store = pairStore(senderId, peerId);
  store.messages.push({
    sender_id: Number(senderId),
    content: moderation.censorText(String(msg.content || '')).text,
    send_at: Number(msg.send_at) || Math.floor(Date.now() / 1000),
    profile: Object.assign({}, msg.profile || {})
  });
  while (store.messages.length > HISTORY_PER_PAIR_MAX) store.messages.shift();
  return store;
}

function dmHistory(a, b, limit = HISTORY_REPLAY_PER_PAIR) {
  const store = pairs.get(pairKey(a, b));
  return store ? store.messages.slice(-Math.max(0, limit)) : [];
}

function clearDmHistory() {
  for (const store of pairs.values()) {
    if (store.pendingTimer) clearTimeout(store.pendingTimer);
  }
  pairs.clear();
}

// --- dummy DM replies ----------------------------------------------------------
// A DM is addressed to the dummy personally, so it always answers (unlike
// world chat, where silence is natural). Lines are contextual: greeting,
// mabar invite, guild, room, win/lose, thanks, question, farewell, and a
// rotating casual pool for everything else. {name} = the real player.
const DM_REPLIES = Object.freeze({
  greeting: [
    'halo {name}, baru on nih, apa kabar?',
    'hai {name}, tumben chat, mau mabar?',
    'halo juga {name}, lagi santai di lobby nih',
    'hai hai {name}, sehat kan?'
  ],
  mabar: [
    'gas {name}, aku lagi on, invite aja',
    'boleh banget, squad santai ya {name}',
    'yuk mabar {name}, aku siap nih, jangan afk ya wkwk',
    'oke {name}, push rank pelan-pelan aja yang penting kompak',
    'siap {name}, aku bawa medkit banyak nih'
  ],
  guild: [
    'guildku masih ada slot kok {name}, mau gabung?',
    'kalau mau masuk guildku chat aja {name}, santai tidak ribet',
    'guild lagi aktif-aktifnya nih {name}, merapat aja'
  ],
  room: [
    'buka custom room aja {name}, aku ikut',
    'room CS yuk {name}, 4 lawan 4 seru tuh',
    'gas bikin room {name}, nanti aku merapat'
  ],
  win: [
    'mantap {name}, booyah terus ya',
    'keren {name}, match tadi pasti seru',
    'selamat {name}, ajari dong biar bisa booyah juga wkwk'
  ],
  lose: [
    'sabar {name}, match berikutnya kita balas bareng',
    'tidak apa-apa {name}, zona memang kadang jahat',
    'semangat {name}, habis ini mabar biar tidak sendirian'
  ],
  thanks: [
    'sama-sama {name}, santai aja',
    'siap {name}, kapan-kapan mabar lagi ya',
    'dengan senang hati {name}'
  ],
  question: [
    'menurutku santai aja dulu {name}, nanti juga ketemu ritmenya',
    'hmm, aku juga lagi belajar itu {name}, kita coba bareng aja yuk',
    'coba tanya anak guild juga {name}, biasanya ada yang tahu'
  ],
  farewell: [
    'oke {name}, sampai ketemu di lobby ya',
    'siap {name}, istirahat dulu, nanti mabar lagi',
    'dadah {name}, jangan lupa klaim hadiah harian'
  ],
  casual: [
    'iya {name}, aku juga lagi santai di lobby',
    'wkwk iya juga ya {name}',
    'oh gitu, terus gimana {name}?',
    'siap {name}, aku dengerin kok',
    'haha bisa aja kamu {name}',
    'iya nih {name}, lagi nunggu teman on buat mabar',
    'betul {name}, yang penting happy mainnya',
    'nanti kalau on lagi kabari ya {name}, kita mabar'
  ]
});

const DM_INTENTS = [
  { intent: 'farewell', words: ['dadah', 'bye', 'off dulu', 'tidur dulu', 'istirahat dulu', 'sampai jumpa', 'cabut dulu'] },
  { intent: 'greeting', words: ['halo', 'hai', 'hello', 'pagi', 'siang', 'sore', 'malam', 'assalamualaikum', 'permisi', 'woi', 'oi'] },
  { intent: 'guild', words: ['guild', 'clan', 'klan', 'gabung', 'join guild', 'rekrut'] },
  { intent: 'room', words: ['room', 'custom', 'buka room'] },
  { intent: 'mabar', words: ['mabar', 'main bareng', 'push rank', 'ranked', 'duo', 'squad', 'party', 'invite', 'undang', 'gas main', 'main yuk', 'cs yuk', 'br yuk', 'main'] },
  { intent: 'win', words: ['booyah', 'menang', 'win', 'juara'] },
  { intent: 'lose', words: ['kalah', 'lose', 'zonk', 'mati terus', 'turun rank'] },
  { intent: 'thanks', words: ['makasih', 'terima kasih', 'thanks', 'thank you'] },
  { intent: 'question', words: ['gimana', 'bagaimana', 'kenapa', 'apa', 'siapa', 'kapan', 'dimana', 'di mana', '?'] }
];

function sanitizeName(name) {
  return String(name || 'teman').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24) || 'teman';
}

/**
 * Plan a dummy's DM answer. Pure: seed + avoidText make it deterministic
 * and non-repeating. Returns { intent, content } (always answers a DM).
 */
function planDmReply(text, senderAccount, seed = 0, avoidText = '') {
  const raw = String(text || '');
  const lower = ` ${raw.toLowerCase()} `;
  let intent = 'casual';
  for (const rule of DM_INTENTS) {
    if (rule.words.some((w) => (w === '?' ? raw.includes('?') : lower.includes(w)))) {
      intent = rule.intent;
      break;
    }
  }
  const pool = DM_REPLIES[intent] || DM_REPLIES.casual;
  const name = sanitizeName(senderAccount && senderAccount.nickname);
  const h = dummyChat.hash32(seed ^ dummyChat.hash32(raw.length * 131 + Number(senderAccount && senderAccount.uid || 0)));
  let content = pool[h % pool.length].replace('{name}', name);
  if (content === avoidText && pool.length > 1) {
    content = pool[(h + 1) % pool.length].replace('{name}', name);
  }
  return { intent, content };
}

// --- delivery --------------------------------------------------------------------
function buildWhisperMsg(account, peerId, content, opts = {}) {
  return dummyChat.buildTextMsg(account, content, {
    channelId: Number(peerId),
    channelType: CHANNEL_TYPE_WHISPER,
    lang: opts.lang,
    nowMs: opts.nowMs
  });
}

/**
 * Deliver a whisper message to a real account's best session (the socket it
 * uses for CHANNEL traffic, else chat-port, else notification). Returns
 * true when a live session accepted it.
 */
function deliverToAccount(gateway, uid, msg) {
  if (!gateway) return false;
  // Block/mute pribadi penerima: pesan pengirim itu tidak dikirim
  // (echo pengirim sendiri tidak pernah disembunyikan).
  if (msg && moderation.isHidden(uid, msg.sender_id, msg.channel_type)) return false;
  if (msg && Number(uid) !== Number(msg.sender_id)
      && moderation.isMessageHidden(msg.sender_id, msg.content)) return false;
  const entry = dummyChat.pickEntry(gateway, uid);
  if (entry && typeof gateway.notifyEntry === 'function') {
    return !!gateway.notifyEntry(entry, PROTOCOL_CHANNEL, SUBCMD_TEXT_MSG_NTF, 'tcp.TextMsgReq', msg);
  }
  if (typeof gateway.notify === 'function') {
    return !!gateway.notify(Number(uid), PROTOCOL_CHANNEL, SUBCMD_TEXT_MSG_NTF, 'tcp.TextMsgReq', msg);
  }
  return false;
}

/**
 * Handle one whisper send from an authenticated session.
 * deps: { gateway, logger, account, entry, peerId, content, lang,
 *         nowMs?, setTimeoutFn?, env? }
 * Returns { echoed, delivered, dummyReplyScheduled, peerIsDummy }.
 */
function handleWhisper(deps) {
  const {
    gateway, logger, account, entry, content, lang,
    nowMs = Date.now(), setTimeoutFn = setTimeout, env = process.env
  } = deps;
  const peerId = Number(deps.peerId);
  const senderId = Number(account.uid);
  const result = { echoed: false, delivered: false, dummyReplyScheduled: false, peerIsDummy: false };
  if (!peerId || peerId === senderId || !content) return result;

  const echoMsg = buildWhisperMsg(account, peerId, content, { lang, nowMs });
  const store = recordDm(senderId, peerId, echoMsg);

  // Echo to the sender on the socket it sent from (its chat UI), so the
  // message appears in the thread immediately.
  if (entry && gateway && typeof gateway.notifyEntry === 'function') {
    result.echoed = !!gateway.notifyEntry(entry, PROTOCOL_CHANNEL, SUBCMD_TEXT_MSG_NTF, 'tcp.TextMsgReq', echoMsg);
  }
  if (!result.echoed) result.echoed = deliverToAccount(gateway, senderId, echoMsg);

  result.peerIsDummy = dummy.isDummyPlayerId(peerId);
  if (result.peerIsDummy) {
    if (!dummy.enabled(env)) return result;
    // Coalesce spam: one pending reply per pair, answering the latest text.
    store.pendingText = content;
    if (store.pendingTimer) return Object.assign(result, { dummyReplyScheduled: true });
    const delay = REPLY_DELAY_MIN_MS +
      (dummyChat.hash32(Math.floor(nowMs / 1000) ^ senderId ^ peerId) % REPLY_DELAY_SPREAD_MS);
    store.pendingTimer = setTimeoutFn(() => {
      store.pendingTimer = null;
      if (!dummy.enabled(env)) return;
      const dummyAcc = dummy.dummyAccountById(peerId, account.region);
      if (!dummyAcc) return;
      store.replyCount += 1;
      const plan = planDmReply(store.pendingText, account,
        Math.floor(Date.now() / 1000) + store.replyCount * 104729, store.lastReplyText);
      store.lastReplyText = plan.content;
      // channel_id = the dummy: for the receiving client the thread key is
      // always the other party, exactly like a real peer's delivery.
      const replyMsg = buildWhisperMsg(dummyAcc, peerId, plan.content, { lang });
      recordDm(peerId, senderId, replyMsg);
      const sent = deliverToAccount(gateway, senderId, replyMsg);
      if (logger) {
        logger.info(`[dm] dummy reply ${dummyAcc.nickname} -> uid=${senderId} (${plan.intent}, delivered=${sent}): ${plan.content}`);
      }
    }, delay);
    if (store.pendingTimer && typeof store.pendingTimer.unref === 'function') store.pendingTimer.unref();
    result.dummyReplyScheduled = true;
    return result;
  }

  // Real peer: deliver live when online (threaded under the sender);
  // otherwise the stored history is replayed when they next open chat.
  const peerMsg = buildWhisperMsg(account, senderId, content, { lang, nowMs });
  result.delivered = deliverToAccount(gateway, peerId, peerMsg);
  return result;
}

/**
 * Replay stored DM history to one session entry. With opts.peerId only
 * that pair is replayed (opening that thread); without it, every pair
 * involving the account (chat opened / chat-port auth). Each pair is
 * replayed at most once per session entry, so auth + join + thread-open
 * on the same socket cannot duplicate messages. Returns messages sent.
 */
function replayDmHistory(gateway, entry, opts = {}) {
  if (!gateway || !entry || !entry.account || typeof gateway.notifyEntry !== 'function') return 0;
  const uid = Number(entry.account.uid);
  if (!uid) return 0;
  if (!entry.dmReplayedPairs) entry.dmReplayedPairs = new Set();
  const wanted = [];
  if (opts.peerId) {
    wanted.push(Number(opts.peerId));
  } else {
    for (const key of pairs.keys()) {
      const [a, b] = key.split(':').map(Number);
      if (a === uid) wanted.push(b);
      else if (b === uid) wanted.push(a);
      if (wanted.length >= HISTORY_REPLAY_PAIRS_MAX) break;
    }
  }
  let sent = 0;
  for (const peerId of wanted) {
    const key = pairKey(uid, peerId);
    if (entry.dmReplayedPairs.has(key)) continue;
    const history = dmHistory(uid, peerId, opts.limit || HISTORY_REPLAY_PER_PAIR);
    if (!history.length) continue;
    entry.dmReplayedPairs.add(key);
    for (const m of history) {
      if (moderation.isHidden(uid, m.sender_id, CHANNEL_TYPE_WHISPER)) continue;
      if (moderation.isMessageHidden(m.sender_id, m.content)) continue;
      const msg = {
        sender_id: m.sender_id,
        channel_id: peerId, // thread key for this client is always the peer
        channel_type: CHANNEL_TYPE_WHISPER,
        content: moderation.censorText(String(m.content || '')).text,
        send_at: m.send_at,
        group_id: 0,
        msg_type: 0,
        extra_info: '',
        profile: m.profile,
        channel_lang: entry.worldLang || 'id'
      };
      if (gateway.notifyEntry(entry, PROTOCOL_CHANNEL, SUBCMD_TEXT_MSG_NTF, 'tcp.TextMsgReq', msg)) sent += 1;
    }
  }
  return sent;
}

module.exports = {
  CHANNEL_TYPE_WHISPER,
  DM_REPLIES,
  pairKey,
  recordDm,
  dmHistory,
  clearDmHistory,
  planDmReply,
  buildWhisperMsg,
  deliverToAccount,
  handleWhisper,
  replayDmHistory
};

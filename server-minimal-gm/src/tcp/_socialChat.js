'use strict';

/**
 * Chat social NYATA antar player host/guest (v2.40, Minimal+GM).
 *
 * Stock server tidak punya handler CHANNEL sama sekali dan tidak
 * mendengarkan chat port yang diiklankannya (chat_addr), jadi chat
 * global + DM teman mati walau lobby jalan. Modul ini versi tanpa
 * dummy dari jalur yang sama di overlay penuh (_dummyChat/_friendChat):
 * hanya player asli yang terhubung ke server host yang menerima,
 * tidak ada balasan/ambient karangan.
 *
 * - World (channel_type 5): broadcast ke semua sesi asli (satu socket
 *   terbaik per akun), riwayat proses disimpan terbatas untuk replay
 *   saat join. Post Rekrut (group_id != 0) payload-nya dipertahankan.
 * - Whisper/DM (channel_type 2): echo pengirim, kirim live ke teman
 *   asli bila online, riwayat pasangan terbatas di-replay saat thread
 *   dibuka / chat join (sekali per pasangan per sesi).
 * - Group (channel_type lain dengan group_id): hanya anggota grup
 *   lobby itu (dicek pemanggil lewat groups), tidak bocor global.
 *
 * Identitas selalu dibangun dari sesi terautentikasi, bukan field
 * klien. Isi pesan TIDAK ditulis ke log kejadian (hanya uid/jumlah).
 * Semua kegagalan kirim ditelan per penerima: social tidak pernah
 * memblokir lobby/matchmaking/BR (offline solo tetap jalan).
 */

const fs = require('fs');
const path = require('path');
const { normalizeAccountRank } = require('../db/rank');
const moderation = require('./_chatModeration');

const PROTOCOL_CHANNEL = 18;
const SUBCMD_TEXT_MSG_NTF = 2;
const CHANNEL_TYPE_WHISPER = 2;
const CHANNEL_TYPE_WORLD = 5;
const DEFAULT_WORLD_CHANNEL_ID = 1;
const WORLD_HISTORY_MAX = 60;
const WORLD_HISTORY_REPLAY = 30;
const DM_HISTORY_PER_PAIR_MAX = 100;
const DM_HISTORY_REPLAY = 30;
const DM_PAIRS_MAX = 500;

const worldHistoryStore = [];
const dmPairs = new Map(); // "a:b" -> [{sender_id, content, send_at, profile}]

// Cache offline social: riwayat chat global + DM disimpan terbatas
// di folder data server (di luar pohon kode) supaya tetap terbaca
// saat offline/restart; pesan baru saat online memperbaruinya.
// Tulis async ter-debounce, semua kegagalan ditelan — cache tidak
// pernah memblokir lobby/BR/chat.
let cacheLoaded = false;
let cacheTimer = null;
function cacheFile() {
  const dir = process.env.FF22_DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(dir, 'social-cache.json');
}
function ensureCacheLoaded() {
  if (cacheLoaded) return;
  cacheLoaded = true;
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
    for (const m of (Array.isArray(raw.world) ? raw.world : []).slice(-WORLD_HISTORY_MAX)) {
      if (m && m.content) worldHistoryStore.push(m);
    }
    for (const [key, msgs] of Object.entries(raw.dm || {})) {
      if (Array.isArray(msgs) && msgs.length) {
        dmPairs.set(key, msgs.slice(-DM_HISTORY_PER_PAIR_MAX));
      }
      if (dmPairs.size >= DM_PAIRS_MAX) break;
    }
  } catch (_) { /* belum ada cache: mulai kosong, cepat */ }
}
function scheduleCacheSave() {
  if (cacheTimer) return;
  cacheTimer = setTimeout(() => {
    cacheTimer = null;
    try {
      const file = cacheFile();
      const payload = JSON.stringify({
        world: worldHistoryStore.slice(-WORLD_HISTORY_MAX),
        dm: Object.fromEntries([...dmPairs.entries()].slice(-DM_PAIRS_MAX))
      });
      fs.mkdir(path.dirname(file), { recursive: true }, () => {
        fs.writeFile(file + '.tmp', payload, () => {
          fs.rename(file + '.tmp', file, () => {});
        });
      });
    } catch (_) { /* cache gagal != game gagal */ }
  }, 1000);
  if (cacheTimer.unref) cacheTimer.unref();
}

function briefProfile(account) {
  const si = (account && account.selected_items) || {};
  let rank = 1;
  try { rank = normalizeAccountRank(account).rank || 1; } catch (_) { /* tetap 1 */ }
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
    msg_type: Number(opts.msgType) || 0,
    extra_info: opts.extraInfo || '',
    profile: briefProfile(account),
    channel_lang: opts.lang || 'id'
  };
}

function recordWorldMessage(msg) {
  ensureCacheLoaded();
  if (!msg || Number(msg.channel_type) !== CHANNEL_TYPE_WORLD) return null;
  const copy = Object.assign({}, msg, {
    content: moderation.censorText(String(msg.content || '')).text,
    profile: Object.assign({}, msg.profile || {})
  });
  worldHistoryStore.push(copy);
  while (worldHistoryStore.length > WORLD_HISTORY_MAX) worldHistoryStore.shift();
  scheduleCacheSave();
  return copy;
}

function worldHistory(limit = WORLD_HISTORY_REPLAY) {
  ensureCacheLoaded();
  return worldHistoryStore.slice(-Math.max(0, limit));
}

function clearWorldHistory() { worldHistoryStore.length = 0; }

function entryRank(entry, isChat) {
  if (entry && entry.chatVia) return 3;
  if (isChat) return 2;
  return 1;
}

function entryFreshness(entry) {
  return Math.max(Number(entry && entry.chatViaAt) || 0,
    Number(entry && entry.lastSeen) || 0);
}

function eachEntry(gateway, fn) {
  if (!gateway) return;
  if (gateway.sessions) for (const e of gateway.sessions.values()) fn(e, false);
  if (gateway.chatSessions) for (const e of gateway.chatSessions.values()) fn(e, true);
}

function pickEntry(gateway, uid) {
  let best = null; let bestRank = 0; let bestFresh = -1;
  eachEntry(gateway, (entry, isChat) => {
    if (!entry || !entry.account || Number(entry.account.uid) !== Number(uid)) return;
    const rank = entryRank(entry, isChat);
    const fresh = entryFreshness(entry);
    if (rank > bestRank || (rank === bestRank && fresh > bestFresh)) {
      best = entry; bestRank = rank; bestFresh = fresh;
    }
  });
  return best;
}

function sendToEntry(gateway, entry, msg) {
  try {
    if (entry && typeof gateway.notifyEntry === 'function') {
      return !!gateway.notifyEntry(entry, PROTOCOL_CHANNEL, SUBCMD_TEXT_MSG_NTF, 'tcp.TextMsgReq', msg);
    }
    if (typeof gateway.notify === 'function') {
      return !!gateway.notify(Number(entry.account.uid), PROTOCOL_CHANNEL,
        SUBCMD_TEXT_MSG_NTF, 'tcp.TextMsgReq', msg);
    }
  } catch (_) { /* satu penerima gagal tidak menghentikan yang lain */ }
  return false;
}

function deliverToAccount(gateway, uid, msg) {
  if (!gateway) return false;
  // Block/mute pribadi penerima: pesan pengirim itu tidak dikirim.
  if (msg && moderation.isHidden(uid, msg.sender_id, msg.channel_type)) return false;
  if (msg && Number(uid) !== Number(msg.sender_id)
      && moderation.isMessageHidden(msg.sender_id, msg.content)) return false;
  const entry = pickEntry(gateway, uid);
  if (entry) return sendToEntry(gateway, entry, msg);
  try {
    if (typeof gateway.notify === 'function') {
      return !!gateway.notify(Number(uid), PROTOCOL_CHANNEL, SUBCMD_TEXT_MSG_NTF, 'tcp.TextMsgReq', msg);
    }
  } catch (_) { /* offline: riwayat DM tetap tersimpan */ }
  return false;
}

/** Broadcast world: tepat satu socket per akun asli yang terhubung. */
function broadcastWorld(gateway, msg) {
  if (!gateway) return 0;
  const isRecruitMsg = Number(msg && msg.group_id) !== 0;
  const byUid = new Map();
  eachEntry(gateway, (entry, isChat) => {
    if (!entry || !entry.account) return;
    if (entry.worldChat === false && !isRecruitMsg) return;
    const uid = Number(entry.account.uid);
    if (!uid) return;
    const rank = entryRank(entry, isChat);
    const fresh = entryFreshness(entry);
    const prev = byUid.get(uid);
    if (!prev || rank > prev.rank || (rank === prev.rank && fresh > prev.fresh)) {
      byUid.set(uid, { entry, rank, fresh });
    }
  });
  let sent = 0;
  for (const { entry } of byUid.values()) {
    if (moderation.isHidden(entry.account.uid, msg.sender_id, CHANNEL_TYPE_WORLD)) continue;
    if (Number(entry.account.uid) !== Number(msg.sender_id)
        && moderation.isMessageHidden(msg.sender_id, msg.content)) continue;
    const copy = Object.assign({}, msg, {
      channel_id: Number(entry.worldChannelId) || msg.channel_id,
      channel_lang: entry.worldLang || msg.channel_lang
    });
    if (sendToEntry(gateway, entry, copy)) sent += 1;
  }
  return sent;
}

/** Kirim ke daftar uid tertentu saja (chat grup lobby). */
function sendToAccounts(gateway, uids, msg) {
  let sent = 0;
  for (const uid of new Set((uids || []).map(Number).filter(Boolean))) {
    if (deliverToAccount(gateway, uid, msg)) sent += 1;
  }
  return sent;
}

function replayWorldHistory(gateway, entry, opts = {}) {
  if (!gateway || !entry || typeof gateway.notifyEntry !== 'function') return 0;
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
    if (sendToEntry(gateway, entry, copy)) sent += 1;
  }
  return sent;
}

// --- DM teman asli -----------------------------------------------------------

function pairKey(a, b) {
  const x = Number(a); const y = Number(b);
  return x < y ? `${x}:${y}` : `${y}:${x}`;
}

function recordDm(senderId, peerId, msg) {
  const key = pairKey(senderId, peerId);
  let store = dmPairs.get(key);
  if (!store) {
    if (dmPairs.size >= DM_PAIRS_MAX) dmPairs.delete(dmPairs.keys().next().value);
    store = [];
    dmPairs.set(key, store);
  }
  store.push({
    sender_id: Number(senderId),
    content: moderation.censorText(String(msg.content || '')).text,
    send_at: Number(msg.send_at) || Math.floor(Date.now() / 1000),
    profile: Object.assign({}, msg.profile || {})
  });
  while (store.length > DM_HISTORY_PER_PAIR_MAX) store.shift();
  scheduleCacheSave();
  return store;
}

function dmHistory(a, b, limit = DM_HISTORY_REPLAY) {
  ensureCacheLoaded();
  const store = dmPairs.get(pairKey(a, b));
  return store ? store.slice(-Math.max(0, limit)) : [];
}

function clearDmHistory() { dmPairs.clear(); }

/**
 * Satu kirim DM: echo pengirim (channel_id=peer), live ke peer asli
 * (channel_id=pengirim, thread klien peer), riwayat pasangan.
 * Peer offline tidak error: riwayat di-replay saat ia buka chat.
 */
function handleWhisper(deps) {
  const { gateway, account, entry, content, lang, nowMs = Date.now() } = deps;
  const peerId = Number(deps.peerId);
  const senderId = Number(account.uid);
  const result = { echoed: false, delivered: false };
  if (!peerId || peerId === senderId || !content) return result;
  const echoMsg = buildTextMsg(account, content, {
    channelId: peerId, channelType: CHANNEL_TYPE_WHISPER, lang, nowMs
  });
  recordDm(senderId, peerId, echoMsg);
  if (entry) result.echoed = sendToEntry(gateway, entry, echoMsg);
  if (!result.echoed) result.echoed = deliverToAccount(gateway, senderId, echoMsg);
  const peerMsg = buildTextMsg(account, content, {
    channelId: senderId, channelType: CHANNEL_TYPE_WHISPER, lang, nowMs
  });
  result.delivered = deliverToAccount(gateway, peerId, peerMsg);
  return result;
}

function replayDmHistory(gateway, entry, opts = {}) {
  ensureCacheLoaded();
  if (!gateway || !entry || !entry.account
      || typeof gateway.notifyEntry !== 'function') return 0;
  const uid = Number(entry.account.uid);
  if (!uid) return 0;
  if (!entry.dmReplayedPairs) entry.dmReplayedPairs = new Set();
  const wanted = [];
  if (opts.peerId) {
    wanted.push(Number(opts.peerId));
  } else {
    for (const key of dmPairs.keys()) {
      const [a, b] = key.split(':').map(Number);
      if (a === uid) wanted.push(b);
      else if (b === uid) wanted.push(a);
      if (wanted.length >= 20) break;
    }
  }
  let sent = 0;
  for (const peerId of wanted) {
    const key = pairKey(uid, peerId);
    if (entry.dmReplayedPairs.has(key)) continue;
    const history = dmHistory(uid, peerId, opts.limit || DM_HISTORY_REPLAY);
    if (!history.length) continue;
    entry.dmReplayedPairs.add(key);
    for (const m of history) {
      if (moderation.isHidden(uid, m.sender_id, CHANNEL_TYPE_WHISPER)) continue;
      if (moderation.isMessageHidden(m.sender_id, m.content)) continue;
      const msg = {
        sender_id: m.sender_id,
        channel_id: peerId,
        channel_type: CHANNEL_TYPE_WHISPER,
        content: moderation.censorText(String(m.content || '')).text,
        send_at: m.send_at,
        group_id: 0,
        msg_type: 0,
        extra_info: '',
        profile: m.profile,
        channel_lang: entry.worldLang || 'id'
      };
      if (sendToEntry(gateway, entry, msg)) sent += 1;
    }
  }
  return sent;
}

module.exports = {
  PROTOCOL_CHANNEL,
  SUBCMD_TEXT_MSG_NTF,
  CHANNEL_TYPE_WHISPER,
  CHANNEL_TYPE_WORLD,
  DEFAULT_WORLD_CHANNEL_ID,
  briefProfile,
  buildTextMsg,
  recordWorldMessage,
  worldHistory,
  clearWorldHistory,
  pickEntry,
  deliverToAccount,
  broadcastWorld,
  sendToAccounts,
  replayWorldHistory,
  pairKey,
  recordDm,
  dmHistory,
  clearDmHistory,
  handleWhisper,
  replayDmHistory
};

'use strict';

/**
 * _dummy_activity.js — simulated social activity for the FF22_DUMMY roster.
 *
 * The 20 dummy players have no account row, token or TCP session (see
 * _dummy.js), so they cannot literally send anything. This module simulates
 * their social activity at the response/push layer, deterministically:
 *
 *  - Time is cut into buckets (default 15 min, FF22_DUMMY_PERIOD_MIN). Every
 *    surface below is a pure function of (caller uid, bucket), so repeated
 *    polls inside one bucket always agree and nothing needs a scheduler:
 *    activity is materialised lazily when the caller next polls an HTTP
 *    social endpoint (GetFriend / GetFriendRequestList / GetMailList /
 *    GetScrollMarquee / GetRecommendedFriend / GetRoomList) via touch().
 *  - The ONLY persisted state lives on the CALLER's own account document
 *    (ff22_dummy_social) plus the caller's `liked` counter. Dummy players
 *    are never written to the accounts DB. Turning FF22_DUMMY off stops all
 *    of it; the leftover state field is inert.
 *  - Idempotent: each bucket grants its likes / friend request / invite at
 *    most once, however often the caller polls. Missing buckets are NOT
 *    back-filled (no like farming by staying offline).
 *
 * Cadence (bucket = 15 min by default):
 *  - likes:          1-3 per bucket from rotating online dummies
 *  - friend request: one pending at a time, rotating dummy, expires after
 *                    4 buckets unanswered; accept/decline resolves it and
 *                    the next arrives next bucket. The pending requester is
 *                    excluded from the friend list until resolved.
 *  - invite:         every 2 buckets, alternating group / custom-room
 *                    invite from a rotating dummy captain. Sejak v2.24.0
 *                    push gw.push-nya dimatikan (tersangka popup
 *                    "Jaringan Sedang Sibuk"); undangan tetap terlihat
 *                    lewat mail/marquee/daftar room. The invite target
 *                    is always joinable (deterministic group_id = dummy
 *                    uid, room_id = reserved dummy room).
 */

const dummy = require('./_dummy');
const rich = require('./_richtext');
const { getBus } = require('../bus/instance');
const { lookup } = require('../protocol/protos');

// Reserved id spaces (real room ids come from the room:seq counter starting
// at 1, real mail ids are small; dummy players are 990000001+, guilds
// 880000001+ — see _dummy.js).
const DUMMY_ROOM_ID_BASE = 770000001;
const DUMMY_MAIL_ID_BASE = 770100001;

const FRIEND_REQUEST_TTL_BUCKETS = 4;
const INVITE_EVERY_BUCKETS = 2;

function periodMs(env = process.env) {
  const min = Number(env && env.FF22_DUMMY_PERIOD_MIN);
  const clamped = Number.isFinite(min) && min > 0 ? Math.min(1440, Math.max(1, min)) : 15;
  return clamped * 60 * 1000;
}

function bucket(nowMs = Date.now()) {
  return Math.floor(nowMs / periodMs());
}

function hash(seed, b) {
  let h = (Number(seed) ^ Math.imul(Number(b) + 1, 2654435761)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}

// ---------------------------------------------------------------------------
// Per-caller state (account.ff22_dummy_social). Sanitised on every read so a
// hand-edited / stale document can never break a handler.
// ---------------------------------------------------------------------------
function socialState(account) {
  if (!account.ff22_dummy_social || typeof account.ff22_dummy_social !== 'object') {
    account.ff22_dummy_social = {};
  }
  const s = account.ff22_dummy_social;
  if (!Number.isInteger(s.last_like_bucket)) s.last_like_bucket = -1;
  if (!Number.isInteger(s.next_friend_bucket)) s.next_friend_bucket = 0;
  if (!s.friend_request || !dummy.isDummyPlayerId(s.friend_request.dummy_id)) s.friend_request = null;
  if (!Number.isInteger(s.invite_seq)) s.invite_seq = -1;
  if (!s.invite || typeof s.invite !== 'object') s.invite = null;
  if (!s.mail_status || typeof s.mail_status !== 'object') s.mail_status = {};
  if (!s.applicant_decisions || typeof s.applicant_decisions !== 'object') s.applicant_decisions = {};
  if (!s.clan_extra_members || typeof s.clan_extra_members !== 'object') s.clan_extra_members = {};
  if (!Array.isArray(s.sent_likes)) s.sent_likes = [];
  return s;
}

function roster(account) {
  return dummy.dummyAccounts(account && account.region);
}

/** Rotating pick: deterministic in (uid, bucket), scans forward past `skip`. */
function rotatingDummy(account, b, salt, skip) {
  const all = roster(account);
  const start = hash(Number(account.uid) ^ salt, b) % all.length;
  for (let i = 0; i < all.length; i += 1) {
    const acc = all[(start + i) % all.length];
    if (skip && skip.has(Number(acc.uid))) continue;
    return acc;
  }
  return null;
}

/**
 * Materialise this bucket's activity on the caller. Returns
 * { changed, likesGranted, likeFrom, friendRequest, friendRequestIsNew,
 *   invite, inviteIsNew }. Caller must savePlayer() when changed.
 */
function ensureSocial(account, nowMs = Date.now()) {
  const out = {
    changed: false, likesGranted: 0, likeFrom: [],
    friendRequest: null, friendRequestIsNew: false,
    invite: null, inviteIsNew: false
  };
  if (!account || !dummy.enabled()) return out;
  const s = socialState(account);
  const b = bucket(nowMs);
  const hidden = dummy.hiddenDummyFriendIds(account);

  // --- periodic likes -------------------------------------------------------
  if (s.last_like_bucket < b) {
    const amount = 1 + (hash(Number(account.uid) ^ 0x11ce, b) % 3);
    const skip = new Set(hidden);
    for (let i = 0; i < amount; i += 1) {
      const from = rotatingDummy(account, b, 0x11ce + i * 7919, skip);
      if (!from) break;
      skip.add(Number(from.uid));
      out.likeFrom.push(Number(from.uid));
    }
    out.likesGranted = out.likeFrom.length;
    if (out.likesGranted) {
      account.liked = Math.max(0, Number(account.liked || 0)) + out.likesGranted;
      s.total_dummy_likes = Math.max(0, Number(s.total_dummy_likes || 0)) + out.likesGranted;
    }
    s.last_like_bucket = b;
    out.changed = true;
  }

  // --- rotating incoming friend request -------------------------------------
  if (s.friend_request && b >= Number(s.friend_request.since_bucket || 0) + FRIEND_REQUEST_TTL_BUCKETS) {
    // Unanswered for a full TTL: the dummy gives up (and is a normal friend
    // again) and a different dummy asks instead.
    s.friend_request = null;
    s.next_friend_bucket = b;
    out.changed = true;
  }
  if (!s.friend_request && b >= s.next_friend_bucket) {
    const skip = new Set(hidden);
    if (s.last_friend_requester) skip.add(Number(s.last_friend_requester));
    const asker = rotatingDummy(account, b, 0xf21e, skip);
    if (asker) {
      s.friend_request = { dummy_id: Number(asker.uid), since_bucket: b };
      s.last_friend_requester = Number(asker.uid);
      out.friendRequestIsNew = true;
      out.changed = true;
    }
  }
  out.friendRequest = s.friend_request;

  // --- alternating group / room invite ---------------------------------------
  const seq = Math.floor(b / INVITE_EVERY_BUCKETS);
  if (s.invite_seq < seq) {
    const kind = seq % 2 === 0 ? 'group' : 'room';
    const captains = roster(account).filter((a) => a.ff22_dummy_member_type === dummy.MEMBER_TYPE.CAPTAIN);
    const captain = captains[hash(Number(account.uid) ^ 0x1a17, seq) % captains.length];
    const room = kind === 'room' ? dummyRooms(nowMs)[hash(Number(account.uid) ^ 0x700, seq) % dummyRooms(nowMs).length] : null;
    s.invite = {
      seq, kind, bucket: b,
      dummy_id: Number(captain.uid),
      group_id: kind === 'group' ? Number(captain.uid) : 0,
      room_id: room ? room.id : 0,
      game_mode: room ? room.game_mode : 1
    };
    s.invite_seq = seq;
    out.inviteIsNew = true;
    out.changed = true;
  }
  out.invite = s.invite;
  return out;
}

function pendingFriendRequestId(account) {
  if (!account || !dummy.enabled()) return 0;
  const s = socialState(account);
  return s.friend_request ? Number(s.friend_request.dummy_id) : 0;
}

/** Accept/decline the pending (or any) dummy friend request. Idempotent. */
function resolveFriendRequest(account, dummyId, accept, nowMs = Date.now()) {
  if (!account || !dummy.isDummyPlayerId(dummyId)) return false;
  const s = socialState(account);
  let changed = accept
    ? dummy.unhideDummyFriend(account, dummyId)
    : dummy.hideDummyFriend(account, dummyId);
  if (s.friend_request && Number(s.friend_request.dummy_id) === Number(dummyId)) {
    s.friend_request = null;
    s.next_friend_bucket = bucket(nowMs) + 1;
    changed = true;
  }
  return changed;
}

/** Record a like the caller sent; true only the first time per key. */
function recordSentLike(account, key) {
  const s = socialState(account);
  const k = String(key).slice(0, 80);
  if (s.sent_likes.includes(k)) return false;
  s.sent_likes.push(k);
  if (s.sent_likes.length > 100) s.sent_likes = s.sent_likes.slice(-100);
  return true;
}

// ---------------------------------------------------------------------------
// Wire-shape builders shared by HTTP pushes and TCP handlers.
// ---------------------------------------------------------------------------
function groupMemberInfo(acc, mapIds) {
  const sel = acc.selected_items || {};
  return {
    account_id: Number(acc.uid),
    nickname: acc.nickname || 'Player',
    region: acc.region || 'ID',
    join_time: Math.floor(Date.now() / 1000),
    level: acc.level || 1,
    avatar_id: sel.avatar_id || 101000001,
    skin_color: sel.skin_color || 38,
    clothes: Array.isArray(sel.clothes) ? sel.clothes : [],
    ready: true,
    rank: acc.rank || 1,
    ranking_points: acc.ranking_points || 0,
    banner_id: sel.banner_id || 0,
    head_pic: sel.head_pic || 0,
    role: 0,
    shows: Array.isArray(sel.shows) ? [...sel.shows] : [],
    available_maps: Array.isArray(mapIds) && mapIds.length ? mapIds : [1],
    cs_rank: acc.cs_rank || 1,
    cs_ranking_points: acc.cs_ranking_points || 0,
    using_version: 0,
    is_emulator: false
  };
}

function roomPlayerInfo(acc, groupId, mapId) {
  const sel = acc.selected_items || {};
  return {
    group_id: groupId || 1,
    account_id: Number(acc.uid),
    nickname: acc.nickname || 'Player',
    head_pic: sel.head_pic || 0,
    ready: true,
    banner_id: sel.banner_id || 0,
    role: 1,
    available_maps: mapId ? [mapId] : [1],
    rank: acc.rank || 1,
    ranking_points: acc.ranking_points || 0,
    cs_rank: 1,
    cs_ranking_points: 0
  };
}

/** Best-effort gw.push to the caller's notification channel. */
async function pushToCaller(account, protocol, cmd, typeName, obj, logger) {
  try {
    const bus = getBus();
    if (!bus) return false;
    const T = lookup(typeName);
    if (!T) return false;
    const content = Buffer.from(T.encode(T.fromObject(obj)).finish());
    // Log pembeda push (tanpa isi): protocol/cmd/tipe/ukuran cukup
    // untuk mencocokkan push mana yang mendahului error klien.
    if (logger) {
      logger.info(`[dummy] push protocol=${protocol} cmd=${cmd} ` +
        `type=${typeName} bytes=${content.length} -> uid=${account.uid}`);
    }
    await bus.publishPS('gw.push', 'GatewayPush', {
      target_account_id: Number(account.uid), protocol, cmd, content
    });
    return true;
  } catch (e) {
    if (logger) logger.warn(`[dummy] push ${typeName} -> uid=${account.uid} failed: ${e.message}`);
    return false;
  }
}

/**
 * HTTP poll hook: materialise activity, persist if changed, and push the
 * one-shot notifications (friend request / invite) for anything new.
 * Fire-and-forget safe; never throws into the handler.
 */
async function touch(ctx, nowMs = Date.now()) {
  const account = ctx && ctx.account;
  if (!account || !dummy.enabled()) return null;
  try {
    const ev = ensureSocial(account, nowMs);
    if (ev.changed && typeof ctx.savePlayer === 'function') ctx.savePlayer();
    // Push REQUEST_NTF (protocol=6 cmd=1, AccountInfoBasic) SENGAJA
    // tidak dikirim sejak v2.23.0. Di log perangkat 18 dan 19 Des,
    // ProtoException deserialisasi TCP muncul 12-21 ms sesudah push
    // ini; push undangan sesudahnya berubah (room/grup), push ini
    // konstan. Daftar request tetap terbaca klien lewat HTTP
    // GetFriendRequestList, jadi tidak ada yang hilang selain
    // notifikasi real-time-nya.
    if (ev.friendRequestIsNew && ev.friendRequest && ctx.logger) {
      ctx.logger.info(`[dummy] friend request pending dummy=` +
        `${ev.friendRequest.dummy_id} (push REQUEST_NTF dimatikan)`);
    }
    // Push undangan grup/room juga SENGAJA tidak dikirim sejak
    // v2.24.0. Log perangkat 19 Des 07:44 (v2.23.0): ProtoException
    // sudah hilang, tetapi popup "Jaringan Sedang Sibuk" tetap muncul
    // dan satu-satunya gw.push sesi itu adalah ROOM/INVITE_NTF
    // (protocol=14 cmd=23, tcp.RoomInviteNtf, 70 byte) 137 ms sesudah
    // auth notify, sebelum lobby siap. Server asli tidak pernah
    // mengirim RoomInviteNtf; tipenya tebakan dari nama proto dan
    // room_type diisi nilai di luar enum SimpleJSON.Type. Undangan
    // grup dimatikan sekalian agar satu variabel bersih: state
    // undangan, mail, marquee, daftar room, dan jalur accept tetap
    // hidup, yang hilang hanya notifikasi real-time-nya.
    if (ev.inviteIsNew && ev.invite && ctx.logger) {
      ctx.logger.info(`[dummy] invite pending kind=${ev.invite.kind} ` +
        `dummy=${ev.invite.dummy_id} (push INVITE_NTF dimatikan)`);
    }
    if (ctx.logger && (ev.likesGranted || ev.friendRequestIsNew || ev.inviteIsNew)) {
      ctx.logger.info(`[dummy] activity uid=${account.uid} likes=+${ev.likesGranted} ` +
        `friendReq=${ev.friendRequestIsNew ? ev.friendRequest.dummy_id : '-'} ` +
        `invite=${ev.inviteIsNew ? `${ev.invite.kind}:${ev.invite.dummy_id}` : '-'}`);
    }
    return ev;
  } catch (e) {
    if (ctx.logger) ctx.logger.warn(`[dummy] touch failed uid=${account.uid}: ${e.message}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Guild news / applicants. News types: ClanNews.NewsType (proto.proto):
// JOIN=1, CHANGE_TYPE=2, LEVEL_UP=5, CSRANKING_DIAMOND=8, OTHERS=6.
// ---------------------------------------------------------------------------
function clanNews(account, clanId, nowMs = Date.now()) {
  if (!dummy.isDummyClanId(clanId)) return [];
  const b = bucket(nowMs);
  const rows = dummy.dummyClanMemberRows(clanId, account && account.region) || [];
  const types = [1, 5, 2, 8, 6, 5];
  const periodSec = Math.floor(periodMs() / 1000);
  const bucketStartSec = Math.floor(nowMs / 1000) - (Math.floor(nowMs / 1000) % periodSec);
  return types.map((type, i) => {
    const row = rows[(hash(Number(clanId) ^ i * 131, b) + i) % rows.length];
    return {
      type,
      content: {
        account_id: Number(row.account.uid),
        member_type: row.member_type,
        level: row.account.level
      },
      // Staggered inside the current + previous buckets, newest first.
      update_time: bucketStartSec - i * Math.floor(periodSec / 2) + (hash(Number(clanId), b + i) % 300)
    };
  }).sort((a, c) => c.update_time - a.update_time);
}

/** Rotating applicants for a dummy guild: dummies from other guilds. */
function clanApplicants(account, clanId, nowMs = Date.now()) {
  if (!account || !dummy.isDummyClanId(clanId)) return [];
  const s = socialState(account);
  const decided = (s.applicant_decisions[String(clanId)] || {});
  const memberIds = new Set((dummy.dummyClanMemberRows(clanId, account.region) || [])
    .map((r) => Number(r.account.uid)));
  const extra = new Set((s.clan_extra_members[String(clanId)] || []).map(Number));
  const pool = roster(account).filter((a) =>
    !memberIds.has(Number(a.uid)) && !extra.has(Number(a.uid)) && !decided[String(a.uid)]);
  if (!pool.length) return [];
  const b = bucket(nowMs);
  const count = Math.min(pool.length, 2 + (hash(Number(clanId) ^ 0xa991, b) % 2)); // 2-3
  const start = hash(Number(clanId) ^ 0xa991, b) % pool.length;
  const out = [];
  for (let i = 0; i < count; i += 1) out.push(pool[(start + i * 3) % pool.length]);
  return [...new Map(out.map((a) => [Number(a.uid), a])).values()];
}

/** Approve/decline an applicant (or a dummy invited to the guild). */
function decideApplicant(account, clanId, dummyId, approve) {
  if (!account || !dummy.isDummyClanId(clanId) || !dummy.isDummyPlayerId(dummyId)) return false;
  const s = socialState(account);
  const key = String(clanId);
  s.applicant_decisions[key] = s.applicant_decisions[key] || {};
  let changed = false;
  const verdict = approve ? 'approved' : 'declined';
  if (s.applicant_decisions[key][String(dummyId)] !== verdict) {
    s.applicant_decisions[key][String(dummyId)] = verdict;
    changed = true;
  }
  if (approve) {
    const extra = new Set((s.clan_extra_members[key] || []).map(Number));
    if (!extra.has(Number(dummyId))) {
      extra.add(Number(dummyId));
      s.clan_extra_members[key] = [...extra].sort((a, c) => a - c);
      changed = true;
    }
  }
  return changed;
}

/** Dummy ids approved/invited into this guild in the caller's view. */
function clanExtraMemberIds(account, clanId) {
  if (!account) return [];
  const s = socialState(account);
  return (s.clan_extra_members[String(clanId)] || []).map(Number)
    .filter((id) => dummy.isDummyPlayerId(id));
}

// ---------------------------------------------------------------------------
// Dummy mail + marquee. Mail has no attachment (no economy grant) and its
// read/deleted status is stored on the caller, keyed by deterministic id.
// ---------------------------------------------------------------------------
function isDummyMailId(id) {
  const n = Number(id);
  return Number.isInteger(n) && n >= DUMMY_MAIL_ID_BASE && n < DUMMY_MAIL_ID_BASE + 100000;
}

function dummyMails(account, nowMs = Date.now()) {
  if (!account || !dummy.enabled()) return [];
  const s = socialState(account);
  const day = Math.floor(nowMs / 86400000);
  const b = bucket(nowMs);
  const sender = rotatingDummy(account, b, 0x9a11, new Set());
  const clanInfo = sender ? dummy.dummyClanInfoById(sender.clan.id, account) : null;
  const invite = s.invite;
  const inviter = invite ? dummy.dummyAccountById(invite.dummy_id, account.region) : null;
  const defs = [
    {
      // Never in the future: early UTC hours would otherwise hide this
      // mail until 01:00 UTC (08:00 WIB) on the client.
      slot: 1, at: Math.min(day * 86400 + 3600, Math.floor(nowMs / 1000) - 3600),
      title: 'Selamat datang di FF22 LAN',
      content: 'Server LAN aktif dan lobby lagi ramai. Teman-teman di lobby memberi like, ' +
        'mengirim permintaan teman, dan mengajak mabar secara berkala. Selamat bermain!',
      sender: null
    },
    {
      slot: 2, at: Math.floor(nowMs / 1000) - (b % 4) * 900,
      title: sender ? `Salam dari ${sender.nickname}` : 'Salam dari teman guild',
      content: sender
        ? `${sender.nickname} dari ${clanInfo ? clanInfo.clan_name : 'guild kami'} menyapa. ` +
          `Sudah ${Math.max(0, Number(s.total_dummy_likes || 0))} like terkumpul untukmu. ` +
          'Mampir ke daftar room, banyak custom room yang menunggu pemain.'
        : 'Teman-teman guild aktif hari ini.',
      sender
    },
    {
      slot: 3, at: Math.floor(nowMs / 1000) - 600,
      title: inviter ? `Undangan main dari ${inviter.nickname}` : 'Undangan main bareng',
      content: invite
        ? (invite.kind === 'group'
          ? `${inviter ? inviter.nickname : 'Temanmu'} mengundangmu ke grup ${invite.group_id}. ` +
            'Terima undangan grup di lobby untuk bergabung.'
          : `${inviter ? inviter.nickname : 'Temanmu'} mengundangmu ke custom room ${invite.room_id}. ` +
            'Buka daftar room dan masuk untuk bergabung.')
        : 'Undangan main berikutnya segera datang.',
      sender: inviter
    }
  ];
  return defs
    .map((d) => {
      const mailId = DUMMY_MAIL_ID_BASE + (day % 10000) * 10 + d.slot;
      const status = Number(s.mail_status[String(mailId)] || 0);
      return {
        mail_id: mailId,
        type: 0,
        title: d.title,
        content: d.content,
        ...(d.sender ? {
          sender_info: {
            sender_id: Number(d.sender.uid),
            sender_nick: d.sender.nickname,
            clan_id: Number(d.sender.clan.id),
            clan_name: d.sender.clan.name,
            region: account.region || d.sender.region || ''
          }
        } : {}),
        receive_time: d.at,
        status,
        source: 0,
        action_type: 0
      };
    })
    .filter((m) => m.status !== 2);
}

/** Mark dummy mail read/deleted on the caller. Returns true if changed. */
function setDummyMailStatus(account, mailIds, status) {
  const s = socialState(account);
  let changed = false;
  for (const id of mailIds || []) {
    if (!isDummyMailId(id)) continue;
    if (Number(s.mail_status[String(id)] || 0) !== Number(status)) {
      s.mail_status[String(id)] = Number(status);
      changed = true;
    }
  }
  const keys = Object.keys(s.mail_status);
  if (keys.length > 60) {
    for (const k of keys.slice(0, keys.length - 60)) delete s.mail_status[k];
  }
  return changed;
}

function marqueeLines(account, nowMs = Date.now()) {
  if (!account || !dummy.enabled()) return [];
  const b = bucket(nowMs);
  const s = socialState(account);
  const online = roster(account).filter((a) => a.ff22_dummy_online);
  const rooms = dummyRooms(nowMs);
  const pick = (salt) => (online.length
    ? online[hash(Number(account.uid) ^ salt, b) % online.length] : null);
  const star = pick(0x9a90);
  const mate = pick(0x51f7);
  const rival = pick(0x77c3);
  const room = rooms.length ? rooms[hash(Number(account.uid) ^ 0x2b6d, b) % rooms.length] : null;
  // Sapaan nama Kas berwarna-warni blink-blink (fase warna bergeser tiap
  // poll, lihat _richtext.js), lalu info lobby yang hidup.
  const lines = [
    `Selamat datang ${rich.colorfulName(account.nickname, nowMs)} di FF22 LAN! ` +
      `${online.length} pemain online, 4 guild aktif, ${rooms.length} custom room ` +
      'menunggu pemain di daftar room.'
  ];
  if (star) {
    lines.push(`${star.nickname} (${star.clan.name}) sedang online — ajak main atau terima undangannya.`);
  }
  if (s.friend_request) {
    const asker = dummy.dummyAccountById(s.friend_request.dummy_id, account.region);
    if (asker) lines.push(`${asker.nickname} mengirim permintaan pertemanan. Cek daftar teman untuk menerima.`);
  }
  // Informasi random realistis bergiliran per bucket: tips, event, guild,
  // room, push rank — terasa seperti teks berjalan server asli. Dipilih
  // deterministik dari (uid, bucket) agar poll dalam satu bucket sepakat.
  const pool = [
    'Tips: mendarat di Peak atau Factory untuk loot cepat, tapi siap-siap rebutan senjata.',
    'Event harian aktif: selesaikan misi di tab Event untuk hadiah koin dan voucher.',
    'Push rank BR-Ranked bareng squad lebih aman: satu rusher, satu support, satu sniper.',
    'Clash Squad: beli armor dan helm dulu sebelum senjata mahal, ronde awal menentukan.',
    'Training Ground buka: latih aim dan gloo wall, portal merah masuk arena pertempuran.',
    'Luck Royale berganti berkala — cek toko untuk bundle dan skin senjata terbaru.',
    'Guild war dan clan race berjalan: sumbang poin guild dengan main bareng anggota guild.',
    'Jangan lupa klaim hadiah login dan Elite Pass di lobby sebelum mulai match.',
    'Lone Wolf 1v1/2v2 cocok buat adu aim cepat tanpa menunggu lama.',
    'Pet dan skill karakter bisa diganti di lobby; sesuaikan dengan gaya mainmu.',
    'Custom room Casual dan League terisi pemain — spectate dulu juga boleh.',
    'Weekend Boost: koin dan XP dobel serta rank shield di akhir pekan.',
    mate ? `${mate.nickname} dari ${mate.clan.name} lagi cari teman mabar — cek tab Rekrut.` : null,
    rival ? `${rival.nickname} (${rival.clan.name}) sedang push rank, kejar posisinya di leaderboard.` : null,
    room ? `Room "${room.name}" menunggu pemain — buka daftar room untuk bergabung.` : null,
    star ? `Guild ${star.clan.name} membuka rekrutmen anggota aktif, daftar lewat tab Guild.` : null
  ].filter(Boolean);
  const start = hash(Number(account.uid) ^ 0x3d91, b) % pool.length;
  for (let i = 0; i < 3; i += 1) lines.push(pool[(start + i) % pool.length]);
  return lines;
}

// ---------------------------------------------------------------------------
// Dummy custom rooms (room list). Mode/map pairs follow this server's
// catalogue + gamemode_and_map_config: BR map1/mode1, CS map1/mode15,
// TDM map1/mode24, Training map7/mode23, Lone Wolf map11/mode43,
// Pet Mania (Werewolves) map8/mode37, Pet Rumble (Rushing Pets)
// map12/mode44. The mode is handed to RoomStart as-is; whether the match
// server can actually run each mode is the match layer's concern.
//
// room_type is LOAD-BEARING (tcp.ERoom.Type: CASUAL=1, LEAGUE_NORMAL=2,
// WEREWOLVES=7, RUSHING_PETS=9): the client's room-list tabs filter on it
// (TabType NORMAL=1/LEAGUE=2/WEREWOLVES=3/RUSHING_PETS=5, mirrored in
// RoomListReq.room_type/room_tab_type). Dummy rooms used to ship
// room_type=0, which belongs to NO tab — the Casual tab rendered empty
// even though the server returned 8 rooms. Every spec below therefore
// carries the room_type of the tab it belongs to, and mergeRoomList
// applies the same room_type/tab/game_modes filters the client asks for.
// ---------------------------------------------------------------------------
const ROOM_TYPE = Object.freeze({ CASUAL: 1, LEAGUE: 2, WEREWOLVES: 7, WORKSHOP: 8, RUSHING_PETS: 9 });
// RoomListReq.room_tab_type (tcp.ERoom.TabType) -> room_types shown there.
const TAB_ROOM_TYPES = Object.freeze({
  1: [1],        // NORMAL (Casual)
  2: [2, 6],     // LEAGUE (normal + batch)
  3: [7],        // WEREWOLVES (Pet Mania)
  4: [8],        // WORKSHOP
  5: [9]         // RUSHING_PETS (Pet Rumble)
});
const ROOM_SPECS = Object.freeze([
  // --- Casual (room_type 1) -------------------------------------------------
  { name: 'BR Santai Mabar', map_id: 1, game_mode: 1, group_mode: 3, room_type: 1, max_member_num: 8, base_members: 5, base_spectators: 1 },
  { name: 'CS 4v4 Seru', map_id: 1, game_mode: 15, group_mode: 3, room_type: 1, max_member_num: 8, base_members: 6, base_spectators: 1 },
  { name: 'CS Santai Aja', map_id: 1, game_mode: 15, group_mode: 3, room_type: 1, max_member_num: 8, base_members: 4, base_spectators: 0 },
  { name: 'TDM Latihan Aim', map_id: 1, game_mode: 24, group_mode: 3, room_type: 1, max_member_num: 8, base_members: 5, base_spectators: 0 },
  { name: 'Training Ground Santai', map_id: 7, game_mode: 23, group_mode: 3, room_type: 1, max_member_num: 8, base_members: 3, base_spectators: 0 },
  { name: 'Lone Wolf 1v1', map_id: 11, game_mode: 43, group_mode: 0, room_type: 1, max_member_num: 4, base_members: 2, base_spectators: 1 },
  { name: 'Room Anak Jambi', map_id: 1, game_mode: 15, group_mode: 3, room_type: 1, max_member_num: 8, base_members: 6, base_spectators: 1 },
  { name: 'BR Malam Santai', map_id: 1, game_mode: 1, group_mode: 3, room_type: 1, max_member_num: 8, base_members: 4, base_spectators: 1 },
  // --- League (room_type 2) -------------------------------------------------
  { name: 'BR Push Rank', map_id: 1, game_mode: 1, group_mode: 3, room_type: 2, max_member_num: 8, base_members: 6, base_spectators: 1 },
  { name: 'CS League Seru', map_id: 1, game_mode: 15, group_mode: 3, room_type: 2, max_member_num: 8, base_members: 6, base_spectators: 1 },
  { name: 'CS League Santai', map_id: 1, game_mode: 15, group_mode: 3, room_type: 2, max_member_num: 8, base_members: 4, base_spectators: 0 },
  { name: 'TDM League Aim', map_id: 1, game_mode: 24, group_mode: 3, room_type: 2, max_member_num: 8, base_members: 5, base_spectators: 0 },
  { name: 'Lone Wolf League', map_id: 11, game_mode: 43, group_mode: 0, room_type: 2, max_member_num: 4, base_members: 2, base_spectators: 0 },
  // --- Pet Mania / Werewolves (room_type 7, map 8, mode 37) -----------------
  { name: 'Pet Mania Santai', map_id: 8, game_mode: 37, group_mode: 3, room_type: 7, max_member_num: 8, base_members: 5, base_spectators: 1 },
  { name: 'Pet Mania Rame', map_id: 8, game_mode: 37, group_mode: 3, room_type: 7, max_member_num: 8, base_members: 6, base_spectators: 0 },
  // --- Pet Rumble / Rushing Pets (room_type 9, map 12, mode 44) -------------
  { name: 'Pet Rumble Santai', map_id: 12, game_mode: 44, group_mode: 3, room_type: 9, max_member_num: 8, base_members: 4, base_spectators: 1 },
  { name: 'Pet Rumble Rame', map_id: 12, game_mode: 44, group_mode: 3, room_type: 9, max_member_num: 8, base_members: 6, base_spectators: 0 },
  // --- Workshop (room_type 8; tab 4 was empty) ------------------------------
  { name: 'Workshop CS Kreasi', map_id: 1, game_mode: 15, group_mode: 3, room_type: 8, max_member_num: 8, base_members: 4, base_spectators: 1 },
  { name: 'Workshop BR Kreasi', map_id: 1, game_mode: 1, group_mode: 3, room_type: 8, max_member_num: 8, base_members: 5, base_spectators: 0 }
]);
const MAX_SPECTATORS = 4;

function isDummyRoomId(id) {
  const n = Number(id);
  return Number.isInteger(n) && n >= DUMMY_ROOM_ID_BASE && n < DUMMY_ROOM_ID_BASE + ROOM_SPECS.length;
}

/** Member count drifts by bucket but always leaves at least one free seat. */
function roomMemberCount(spec, index, nowMs = Date.now()) {
  const drift = hash(DUMMY_ROOM_ID_BASE + index, bucket(nowMs)) % 3; // 0..2
  return Math.min(spec.max_member_num - 1, Math.max(2, spec.base_members + drift - 1));
}

function dummyRooms(nowMs = Date.now()) {
  if (!dummy.enabled()) return [];
  return ROOM_SPECS.map((spec, i) => ({
    id: DUMMY_ROOM_ID_BASE + i,
    name: spec.name,
    map_id: spec.map_id,
    game_mode: spec.game_mode,
    group_mode: spec.group_mode,
    cur_member_num: roomMemberCount(spec, i, nowMs),
    max_member_num: spec.max_member_num,
    cur_spectator_num: Math.min(MAX_SPECTATORS - 1, spec.base_spectators || 0),
    max_spectator_num: MAX_SPECTATORS,
    state: 0, // WAITING
    need_code: false,
    room_type: spec.room_type,
    level_visual_style: 0,
    is_cs_advanced: false,
    room_setting: 0
  }));
}

function dummyRoomSpec(roomId, nowMs = Date.now()) {
  if (!isDummyRoomId(roomId)) return null;
  const i = Number(roomId) - DUMMY_ROOM_ID_BASE;
  return { ...ROOM_SPECS[i], index: i, id: Number(roomId),
    cur_member_num: roomMemberCount(ROOM_SPECS[i], i, nowMs),
    cur_spectator_num: Math.min(MAX_SPECTATORS - 1, ROOM_SPECS[i].base_spectators || 0),
    max_spectator_num: MAX_SPECTATORS };
}

/** Dummy member accounts seated in a dummy room (deterministic slice). */
function dummyRoomMemberAccounts(roomId, region, nowMs = Date.now()) {
  const spec = dummyRoomSpec(roomId, nowMs);
  if (!spec) return [];
  const all = dummy.dummyAccounts(region);
  const start = (spec.index * 3) % all.length;
  const out = [];
  for (let i = 0; i < spec.cur_member_num; i += 1) out.push(all[(start + i) % all.length]);
  return out;
}

/** Dummy spectator accounts (the slice right after the members). */
function dummyRoomSpectatorAccounts(roomId, region, nowMs = Date.now()) {
  const spec = dummyRoomSpec(roomId, nowMs);
  if (!spec || !spec.cur_spectator_num) return [];
  const all = dummy.dummyAccounts(region);
  const start = ((spec.index * 3) + spec.cur_member_num) % all.length;
  const memberIds = new Set(dummyRoomMemberAccounts(roomId, region, nowMs).map((a) => Number(a.uid)));
  const out = [];
  for (let i = 0; out.length < spec.cur_spectator_num && i < all.length; i += 1) {
    const acc = all[(start + i) % all.length];
    if (!memberIds.has(Number(acc.uid))) out.push(acc);
  }
  return out;
}

/** Room record in src/tcp/rooms.js shape, ready to seed into the bus. */
function dummyRoomRecord(roomId, region, nowMs = Date.now()) {
  const spec = dummyRoomSpec(roomId, nowMs);
  if (!spec) return null;
  const members = dummyRoomMemberAccounts(roomId, region, nowMs);
  const spectators = dummyRoomSpectatorAccounts(roomId, region, nowMs);
  const recordOf = (acc, i, role) => {
    const sel = acc.selected_items || {};
    return {
      account_id: Number(acc.uid),
      nickname: acc.nickname,
      head_pic: sel.head_pic || 0,
      banner_id: sel.banner_id || 0,
      role, // tcp.ERoom.PlayerRole: MEMBER=1, SPECTATOR=2
      group_id: role === 2 ? 0 : (i % 2) + 1,
      seat: role === 2 ? -1 : Math.floor(i / 2),
      ready: true,
      rank: acc.rank || 1,
      cs_rank: 1
    };
  };
  return {
    id: spec.id,
    name: spec.name,
    owner: members.length ? Number(members[0].uid) : 0,
    code: '',
    map_id: spec.map_id,
    game_mode: spec.game_mode,
    group_mode: spec.group_mode,
    max_member_num: spec.max_member_num,
    max_spectator_num: MAX_SPECTATORS,
    state: 0,
    room_type: spec.room_type,
    enable_death_spectate: true,
    level_visual_style: 0,
    room_setting: 0,
    room_setting2: 0,
    is_cs_advanced: false,
    cs_advanced_b64: '',
    members: [
      ...members.map((acc, i) => recordOf(acc, i, 1)),
      ...spectators.map((acc, i) => recordOf(acc, i, 2))
    ],
    createdAt: nowMs,
    ff22_dummy: true
  };
}

/**
 * Does a RoomBasicInfo belong to the list the client asked for?
 * RoomListReq carries room_id / room_type / game_modes / room_tab_type;
 * honour every filter that is set (the client ALSO filters locally, so a
 * room that fails here would render as an empty tab, not as a wrong row).
 */
function roomMatchesListReq(room, req) {
  if (!req) return true;
  if (Number(req.room_id)) return Number(room.id) === Number(req.room_id);
  const tabTypes = TAB_ROOM_TYPES[Number(req.room_tab_type)];
  if (tabTypes && !tabTypes.includes(Number(room.room_type))) return false;
  if (Number(req.room_type) && Number(room.room_type) !== Number(req.room_type)) return false;
  const modes = Array.isArray(req.game_modes) ? req.game_modes.map(Number).filter(Boolean) : [];
  if (modes.length && !modes.includes(Number(room.game_mode))) return false;
  return true;
}

/** Merge real + dummy room basics, dedupe by id (real wins), apply filter. */
function mergeRoomList(realList, req, nowMs = Date.now()) {
  const byId = new Map();
  for (const r of dummyRooms(nowMs)) byId.set(Number(r.id), r);
  for (const r of realList || []) {
    // Heal stale records with room_type 0 (no tab) at display time.
    byId.set(Number(r.id), Number(r.room_type) ? r : { ...r, room_type: 1 });
  } // materialised room wins
  return [...byId.values()]
    .filter((r) => roomMatchesListReq(r, req))
    .sort((a, c) => Number(a.id) - Number(c.id));
}

module.exports = {
  DUMMY_ROOM_ID_BASE,
  DUMMY_MAIL_ID_BASE,
  periodMs,
  bucket,
  socialState,
  ensureSocial,
  touch,
  pendingFriendRequestId,
  resolveFriendRequest,
  recordSentLike,
  groupMemberInfo,
  roomPlayerInfo,
  pushToCaller,
  clanNews,
  clanApplicants,
  decideApplicant,
  clanExtraMemberIds,
  isDummyMailId,
  dummyMails,
  setDummyMailStatus,
  marqueeLines,
  isDummyRoomId,
  dummyRooms,
  dummyRoomSpec,
  dummyRoomMemberAccounts,
  dummyRoomSpectatorAccounts,
  roomMatchesListReq,
  ROOM_TYPE,
  TAB_ROOM_TYPES,
  dummyRoomRecord,
  mergeRoomList
};

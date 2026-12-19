'use strict';

/**
 * CHANNEL (EProtocol 18) — world chat ("chat global") + friend DM (whisper).
 *
 * Stock server had no CHANNEL handler at all: JOIN_CHANNEL / TEXT_MSG frames
 * were logged "unrouted" and dropped, so chat was dead even between real
 * players. This handler implements:
 *
 *   JOIN_CHANNEL(3)  ChannelIDReq
 *     channel_type=WORLD(5)   -> JOIN_WORLD_CHAN_NTF(5) to the joiner, then
 *                                recent world history replayed (seeded with
 *                                dummy backlog on a fresh server) so the
 *                                channel is visibly alive the moment it is
 *                                opened, DM history replayed once, and a
 *                                dummy may speak within seconds (join burst).
 *     channel_type=WHISPER(2) -> opening a DM thread: stored pair history
 *                                replayed to the joiner.
 *   LEAVE_CHANNEL(4) ChannelIDReq -> marks the session left (no reply).
 *   TEXT_MSG(1)      TextMsgReq
 *     channel_type=WORLD(5)   -> relayed as TEXT_MSG_NTF(2) to every
 *                                connected real player (including the
 *                                sender, as the echo), recorded in world
 *                                history, then the dummy roster may answer
 *                                (see ../_dummyChat.js).
 *     channel_type=WHISPER(2) -> friend DM (see ../_friendChat.js): echo to
 *                                sender, live delivery to a real friend,
 *                                stored pair history, natural dummy reply
 *                                when the friend is a dummy. Previously
 *                                dropped — "kirim pesan ke teman tidak
 *                                work".
 *
 * Other channel types (group/clan/room/…) are deliberately NOT relayed
 * here: broadcasting them globally would leak private chat, and their
 * membership routing lives elsewhere / is not implemented. They are logged
 * and dropped, exactly as before.
 *
 * sender_id/profile are always rebuilt from the authenticated session —
 * client-supplied sender fields are never trusted (no impersonation of
 * another player or of a dummy). The socket a client uses for CHANNEL
 * traffic is remembered (entry.chatVia) so pushes go to the socket its
 * chat UI actually listens on.
 *
 * Recruitment ("tombol Rekrut" / tab Rekrut): a recruit post is a world
 * TextMsgReq carrying group_id (+ extra_info/msg_type). The relay used to
 * rebuild the message with group_id=0/extra_info='' — the post landed as
 * plain world chat, never filed under Rekrut, with no join button. Those
 * fields are now preserved (sanitised), dummy captains post recruit
 * messages on the ambient schedule (see _dummyChat), and when a real
 * player recruits, a dummy answers by joining their group (ready), so
 * the button visibly works even alone on the LAN.
 */

const { EProtocol, enumValues } = require('../protocol');
const dummyChat = require('../_dummyChat');
const friendChat = require('../_friendChat');
const moderation = require('../_chatModeration');
let eventLog = null;
try { eventLog = require('../../utils/eventLog'); } catch (_) { eventLog = null; }
const groups = require('../groups');
const dummy = require('../../handlers/_dummy');
const { EGroup } = require('../protocol');
let socialCloud; try { socialCloud = require('../../utils/socialCloud'); } catch (e) { socialCloud = { mirrorChat(){}, refresh(){}, getCached(){ return null; } }; }

const EChannel = enumValues('tcp.EChannel.Proto'); // TEXT_MSG=1 TEXT_MSG_NTF=2 JOIN=3 LEAVE=4 JOIN_WORLD=5
const WORLD = dummyChat.CHANNEL_TYPE_WORLD; // 5
const WHISPER = dummyChat.CHANNEL_TYPE_WHISPER; // 2
const MAX_CONTENT = 1000;

function cleanContent(raw) {
  return String(raw || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
}

function isWorld(reqObj, entry) {
  if (Number(reqObj.channel_type) === WORLD) return true;
  // Some clients may omit channel_type after joining: accept only when the
  // session explicitly joined this exact world channel id.
  return !!(entry && entry.worldChat && Number(reqObj.channel_type || 0) === 0 &&
    Number(reqObj.channel_id || 0) === Number(entry.worldChannelId || 0) &&
    Number(entry.worldChannelId || 0) !== 0);
}


// Moderasi chat LAN: perintah /block /mute /report ditelan di sini,
// pesan lain disensor "***"/diblokir sebelum relay+riwayat+mirror.
// Log ringkas hanya uid/kanal/kategori/aksi, tanpa isi pesan.
function handleModCommand(ctx, content) {
  const cmd = moderation.handleCommand(ctx.account.uid, content);
  if (!cmd) return false;
  ctx.logger.info(`[chat-mod] command=${cmd.action} uid=${ctx.account.uid} target=${cmd.targetId} ok=${cmd.ok}` +
    (cmd.risk != null ? ` risk=${cmd.risk} priority=${cmd.priority} reportAction=${cmd.reportAction}` : ''));
  try { eventLog && eventLog.logEvent('social', 'chat-command', { uid: ctx.account.uid, action: cmd.action, target: cmd.targetId, ok: cmd.ok }); } catch (_) {}
  return true;
}
// Perintah guild /guild (promote/demote/transfer tidak punya
// endpoint klien 1.70; semua operasi guild juga bisa dari sini).
// Balasan hanya ke pengirim, tidak disiarkan/dicerminkan.
async function handleGuildCommand(ctx, content, reqObj) {
  if (!/^\/(guild|clan)\b/i.test(content)) return false;
  let reply = null;
  try {
    reply = await require('../../utils/guild')
      .handleChatCommand(ctx.account, content);
  } catch (e) {
    ctx.logger.warn(`[guild] perintah chat uid=${ctx.account.uid} gagal: ${e.message}`);
    reply = '[Guild] Terjadi kesalahan, coba lagi.';
  }
  if (!reply) return false;
  const channelId = Number(reqObj && reqObj.channel_id)
    || (ctx.entry && ctx.entry.worldChannelId)
    || dummyChat.DEFAULT_WORLD_CHANNEL_ID;
  for (let i = 0; i < reply.length; i += 230) {
    const msg = dummyChat.buildTextMsg(ctx.account, reply.slice(i, i + 230), {
      channelId, lang: (reqObj && reqObj.channel_lang) || 'id'
    });
    notifyEntry(ctx, ctx.entry, 2, 'tcp.TextMsgReq', msg);
  }
  ctx.logger.info(`[guild] perintah chat uid=${ctx.account.uid} dibalas ${reply.length} char`);
  try { eventLog && eventLog.logEvent('social', 'guild-command', { uid: ctx.account.uid }); } catch (_) {}
  return true;
}
function moderate(ctx, content, channel, isRecruit) {
  const d = moderation.moderateMessage({ uid: ctx.account.uid, content, channel, isRecruit: !!isRecruit });
  if (d.action !== 'allow') {
    ctx.logger.info(`[chat-mod] ${d.action} uid=${ctx.account.uid} channel=${channel} ` +
      `categories=${d.categories.join(',') || '-'} reason=${d.reason || '-'} strikes=${d.strikes} muteUntil=${d.muteUntil || 0}`);
    try {
      eventLog && eventLog.logEvent('social', 'chat-mod', {
        uid: ctx.account.uid, channel, action: d.action,
        categories: d.categories.join(','), reason: d.reason || '',
        strikes: d.strikes, mute_until: d.muteUntil || 0
      });
    } catch (_) {}
  }
  return d;
}

function notifyEntry(ctx, entry, subcmd, typeName, obj) {
  if (entry && ctx.gateway && typeof ctx.gateway.notifyEntry === 'function') {
    return ctx.gateway.notifyEntry(entry, EProtocol.CHANNEL, subcmd, typeName, obj);
  }
  if (ctx.gateway && typeof ctx.gateway.notify === 'function') {
    return ctx.gateway.notify(ctx.account.uid, EProtocol.CHANNEL, subcmd, typeName, obj);
  }
  return false;
}

async function joinHandler(reqObj, ctx) {
  const entry = ctx.entry || null;
  const channelType = Number(reqObj.channel_type);
  if (entry) { entry.chatVia = true; entry.chatViaAt = Date.now(); } // this socket carries the client's chat UI
  ctx.logger.info(`[tcp] CHANNEL join type=${channelType} channel=${reqObj.channel_id} ` +
    `lang=${reqObj.channel_lang || ''} uid=${ctx.account.uid} via=${ctx.connKind || 'notify'}`);

  if (channelType === WHISPER) {
    // Opening a DM thread: channel_id is the peer account id.
    const peerId = Number(reqObj.channel_id) || 0;
    if (entry && peerId) {
      const sent = friendChat.replayDmHistory(ctx.gateway, entry, { peerId });
      if (sent) ctx.logger.info(`[tcp] CHANNEL whisper join uid=${ctx.account.uid} peer=${peerId} history=${sent}`);
    }
    return null;
  }

  if (channelType !== WORLD) {
    ctx.logger.info(`[tcp] CHANNEL join non-world type=${channelType} uid=${ctx.account.uid} (dropped)`);
    return null;
  }
  const channelId = Number(reqObj.channel_id) || dummyChat.DEFAULT_WORLD_CHANNEL_ID;
  if (entry) {
    entry.worldChat = true;
    entry.worldJoinedExplicit = true;
    entry.worldChannelId = channelId;
    entry.worldLang = reqObj.channel_lang || entry.worldLang || 'id';
  }
  const engine = dummyChat.forGateway(ctx.gateway, ctx.logger);
  engine.noteWorldChannel(channelId, reqObj.channel_lang);
  const ntf = {
    channel_id: channelId,
    left_talk_times_default: 999,
    left_talk_times_fast: 999,
    daily_msg_limit_default: 999,
    daily_msg_limit_fast: 999,
    enable_custom_msg: true
  };
  notifyEntry(ctx, entry, EChannel.JOIN_WORLD_CHAN_NTF, 'tcp.JoinWorldChanNtf', ntf);
  // Immediately show a living channel: recent history (seeded dummy backlog
  // on a fresh server), then DM history once, then a possible join burst.
  if (entry) {
    try {
      const replayed = dummyChat.replayWorldHistory(ctx.gateway, entry);
      const dmReplayed = friendChat.replayDmHistory(ctx.gateway, entry);
      ctx.logger.info(`[tcp] CHANNEL join world uid=${ctx.account.uid} channel=${channelId} ` +
        `via=${ctx.connKind || 'notify'} history=${replayed} dmHistory=${dmReplayed}`);
    } catch (e) {
      ctx.logger.warn(`[tcp] CHANNEL history replay failed: ${e.message}`);
    }
  }
  try {
    engine.onWorldJoin(ctx.account);
  } catch (e) {
    ctx.logger.warn(`[tcp] dummy-chat join burst failed: ${e.message}`);
  }
  return null; // the NTF above is the reply; no TEXT/JOIN echo
}

async function leaveHandler(reqObj, ctx) {
  if (ctx.entry && Number(reqObj.channel_type) === WORLD) ctx.entry.worldChat = false;
  return null;
}

// Dummy answers a real recruit post by joining the recruiter's group.
// Rate-limited per recruiter; group_mode grows when the recruiter leads.
const recruitAnswerAt = new Map();
function scheduleDummyRecruitJoin(reqObj, ctx, groupId) {
  if (!dummy.enabled() || !dummyChat.chatEnabled()) return;
  const uid = Number(ctx.account.uid);
  const now = Date.now();
  if (now - (recruitAnswerAt.get(uid) || 0) < 60000) return;
  recruitAnswerAt.set(uid, now);
  const delay = Number(process.env.FF22_DUMMY_CHAT_DELAY_MS) >= 0
    && process.env.FF22_DUMMY_CHAT_DELAY_MS !== ''
    ? Number(process.env.FF22_DUMMY_CHAT_DELAY_MS)
    : 3000 + (uid % 4000);
  const run = async () => {
    try {
      let group = (groupId ? await groups.get(groupId).catch(() => null) : null)
        || await groups.getByAccount(uid);
      if (!group) return;
      if (groups.capacityForMode(group.group_mode) <= group.members.length) {
        const captainId = group.members[0] && Number(group.members[0].account_id);
        if (captainId !== uid) return; // full and not ours to grow
        group = await groups.change(uid, {
          group_id: group.id,
          group_mode: Math.max(0, Math.min(3, group.members.length))
        });
      }
      const seated = new Set(group.members.map((m) => Number(m.account_id)));
      const cand = dummy.dummyAccounts(ctx.account.region)
        .find((a) => !seated.has(Number(a.uid)));
      if (!cand) return;
      const { group: joined } = await groups.accept(cand, {
        group_id: group.id, available_maps: group.map_ids
      });
      const healed = await groups.setReady(cand.uid, true).catch(() => joined);
      groups.broadcast(healed, null, EGroup.JOIN_NTF, 'tcp.GroupInfo', groups.toGroupInfo(healed));
      ctx.logger.info(`[dummy] recruit answer: ${cand.nickname} joined group=${group.id} of uid=${uid}`);
    } catch (e) {
      ctx.logger.warn(`[dummy] recruit answer uid=${uid} failed: ${e.message}`);
    }
  };
  if (delay > 0) { const t = setTimeout(run, delay); if (t.unref) t.unref(); }
  else run();
}

async function textHandler(reqObj, ctx) {
  const content = cleanContent(reqObj.content);
  const recruitGroupId = Number(reqObj.group_id) || 0;
  const extraInfo = cleanContent(reqObj.extra_info).slice(0, 512);
  const isRecruit = recruitGroupId !== 0 || extraInfo !== '';
  if (content.length > MAX_CONTENT) return null;
  if (!content && !isRecruit) return null;
  if (ctx.entry) { ctx.entry.chatVia = true; ctx.entry.chatViaAt = Date.now(); }
  if (!isRecruit && handleModCommand(ctx, content)) return null;
  if (!isRecruit && await handleGuildCommand(ctx, content, reqObj)) return null;
  const channelType = Number(reqObj.channel_type);

  if (channelType === WHISPER) {
    // Friend DM. channel_id carries the peer account id (group_id is a
    // fallback); raw fields are logged so a device log proves the mapping.
    const peerId = Number(reqObj.channel_id) || Number(reqObj.group_id) || 0;
    ctx.logger.info(`[tcp] CHANNEL whisper uid=${ctx.account.uid} peer=${peerId} ` +
      `channel_id=${reqObj.channel_id} group_id=${reqObj.group_id || 0} ` +
      `len=${content.length} via=${ctx.connKind || 'notify'}`);
    if (!peerId || peerId === Number(ctx.account.uid)) {
      ctx.logger.warn(`[tcp] CHANNEL whisper uid=${ctx.account.uid} dropped: no valid peer id`);
      return null;
    }
    const mod = moderate(ctx, content, 'dm', false);
    if (mod.action === 'block') return null;
    const res = friendChat.handleWhisper({
      gateway: ctx.gateway,
      logger: ctx.logger,
      account: ctx.account,
      entry: ctx.entry,
      peerId,
      content: mod.content,
      lang: reqObj.channel_lang || (ctx.entry && ctx.entry.worldLang) || 'id'
    });
    ctx.logger.info(`[tcp] CHANNEL whisper uid=${ctx.account.uid} -> peer=${peerId} ` +
      `echo=${res.echoed} delivered=${res.delivered} dummy=${res.peerIsDummy} reply=${res.dummyReplyScheduled}`);
    return null; // TEXT_MSG_NTF echo/delivery above is the response
  }

  if ((channelType === 0 || channelType === 6) && !recruitGroupId) {
    // Chat satu lobby (GROUP/GROUP_FAST): hanya anggota grup itu.
    const groupId = Number(reqObj.channel_id) || 0;
    let group = groupId ? await groups.get(groupId).catch(() => null) : null;
    if (!group) group = await groups.getByAccount(ctx.account.uid).catch(() => null);
    const memberIds = group && Array.isArray(group.members)
      ? group.members.map((m) => Number(m.account_id)).filter(Boolean) : [];
    if (!group || !memberIds.includes(Number(ctx.account.uid))) {
      ctx.logger.warn(`[social] chat-grup uid=${ctx.account.uid} group=${groupId} dibuang: bukan anggota`);
      return null;
    }
    const mod = moderate(ctx, content, 'group', false);
    if (mod.action === 'block') return null;
    const gmsg = dummyChat.buildTextMsg(ctx.account, mod.content, {
      channelId: Number(group.id) || groupId,
      channelType,
      groupId: Number(group.id) || groupId,
      lang: reqObj.channel_lang || (ctx.entry && ctx.entry.worldLang) || 'id',
      msgType: Math.max(0, Math.min(4, Number(reqObj.msg_type) || 0))
    });
    let sent = 0;
    for (const uid of new Set(memberIds)) {
      if (friendChat.deliverToAccount(ctx.gateway, uid, gmsg)) sent += 1;
    }
    ctx.logger.info(`[social] chat-grup uid=${ctx.account.uid} group=${group.id} -> ${sent}/${memberIds.length} anggota`);
    return null;
  }

  if (!isWorld(reqObj, ctx.entry)) {
    // Layered bypass for the Rekrut button: a recruit-shaped post
    // (group_id != 0) is a public lobby recruitment, never private
    // group/clan/room chat, whatever channel_type the client stamped
    // on it. Dropping it for a non-WORLD type made the Rekrut button
    // silently do nothing; relay it as a world recruit post instead
    // (payload preserved below). Plain non-world chatter still drops.
    if (!recruitGroupId) {
      ctx.logger.info(`[tcp] CHANNEL text non-world type=${channelType} uid=${ctx.account.uid} group=${recruitGroupId} extra=${extraInfo.slice(0, 80)} (dropped)`);
      return null;
    }
    ctx.logger.info(`[tcp] CHANNEL recruit non-world type=${channelType} uid=${ctx.account.uid} group=${recruitGroupId} (relayed as world recruit)`);
  }
  const mod = moderate(ctx, content, isRecruit ? 'recruit' : 'world', isRecruit);
  if (mod.action === 'block') return null;
  const channelId = Number(reqObj.channel_id) ||
    (ctx.entry && ctx.entry.worldChannelId) || dummyChat.DEFAULT_WORLD_CHANNEL_ID;
  // Layered bypass: a client whose chat UI opened without a JOIN_CHANNEL
  // reaching us (join lost pre-auth, sent on a socket that died, or the
  // UI simply never joins) would send into a void — no JOIN_WORLD_CHAN_NTF,
  // no history, and its own echo may be dropped by a UI that does not
  // consider itself in the channel. The first world TEXT_MSG on a socket
  // that never explicitly joined therefore performs the join sequence
  // first (NTF + history incl. fresh recruit posts), then the echo.
  if (ctx.entry && !ctx.entry.worldJoinedExplicit) {
    ctx.entry.worldChat = true;
    ctx.entry.worldJoinedExplicit = true;
    ctx.entry.worldChannelId = channelId;
    ctx.entry.worldLang = reqObj.channel_lang || ctx.entry.worldLang || 'id';
    dummyChat.forGateway(ctx.gateway, ctx.logger)
      .noteWorldChannel(channelId, ctx.entry.worldLang);
    notifyEntry(ctx, ctx.entry, EChannel.JOIN_WORLD_CHAN_NTF, 'tcp.JoinWorldChanNtf', {
      channel_id: channelId,
      left_talk_times_default: 999,
      left_talk_times_fast: 999,
      daily_msg_limit_default: 999,
      daily_msg_limit_fast: 999,
      enable_custom_msg: true
    });
    try {
      const replayed = dummyChat.replayWorldHistory(ctx.gateway, ctx.entry);
      ctx.logger.info(`[tcp] CHANNEL implicit join on first TEXT_MSG uid=${ctx.account.uid} ` +
        `channel=${channelId} via=${ctx.connKind || 'notify'} history=${replayed}`);
    } catch (e) {
      ctx.logger.warn(`[tcp] CHANNEL implicit-join history replay failed: ${e.message}`);
    }
  }
  const msg = dummyChat.buildTextMsg(ctx.account, mod.content, {
    channelId,
    lang: reqObj.channel_lang || (ctx.entry && ctx.entry.worldLang) || 'id',
    // Preserve the recruit payload exactly (group_id files the post under
    // the Rekrut tab and drives its join button; extra_info/msg_type are
    // the client's own recruit encoding — relayed, never invented).
    groupId: recruitGroupId,
    extraInfo,
    msgType: Math.max(0, Math.min(4, Number(reqObj.msg_type) || 0))
  });
  const sent = dummyChat.broadcastViaGateway(ctx.gateway, msg);
  if (sent > 0) dummyChat.recordWorldMessage(msg);
  ctx.logger.info(`[tcp] CHANNEL world uid=${ctx.account.uid} -> ${sent} player(s) via=${ctx.connKind || 'notify'} len=${mod.content.length}` +
    `${isRecruit ? ` RECRUIT group=${recruitGroupId} msg_type=${msg.msg_type}` : ''}`);
  if (isRecruit) {
    scheduleDummyRecruitJoin(reqObj, ctx, recruitGroupId);
    return null;
  }
  // Dummy reply (gated + rate-limited inside; no-op when dummy chat is off).
  try {
    dummyChat.forGateway(ctx.gateway, ctx.logger).onPlayerMessage(ctx.account, mod.content);
  } catch (e) {
    ctx.logger.warn(`[tcp] dummy-chat reply failed: ${e.message}`);
  }
  return null; // TEXT_MSG_NTF broadcast (incl. sender) is the echo
}

module.exports = [
  {
    protocol: EProtocol.CHANNEL, // 18
    subcmd: EChannel.JOIN_CHANNEL, // 3
    reqType: 'tcp.ChannelIDReq',
    handler: joinHandler
  },
  {
    protocol: EProtocol.CHANNEL,
    subcmd: EChannel.LEAVE_CHANNEL, // 4
    reqType: 'tcp.ChannelIDReq',
    handler: leaveHandler
  },
  {
    protocol: EProtocol.CHANNEL,
    subcmd: EChannel.TEXT_MSG, // 1
    reqType: 'tcp.TextMsgReq',
    handler: textHandler
  }
];

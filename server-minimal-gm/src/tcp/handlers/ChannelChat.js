'use strict';

/**
 * CHANNEL (EProtocol 18) social nyata host/guest (v2.40 Minimal+GM):
 * chat global (WORLD 5), DM teman (WHISPER 2), chat grup lobby
 * (GROUP 0 / GROUP_FAST 6, hanya anggota grup itu).
 *
 * Stock tidak punya handler ini: JOIN/TEXT unrouted, chat mati.
 * Tanpa dummy: hanya player asli di server host yang menerima.
 * Rekrut (group_id != 0 di world) payload dipertahankan apa adanya.
 * Social hanya hidup saat jaringan host/guest hidup; kegagalan chat
 * tidak pernah memblokir lobby/BR offline (semua jalur ditelan+log
 * ringkas tanpa isi pesan).
 */

const { EProtocol, enumValues } = require('../protocol');
const social = require('../_socialChat');
const moderation = require('../_chatModeration');
const groups = require('../groups');
const { logEvent } = require('../../utils/eventLog');
let socialCloud; try { socialCloud = require('../../utils/socialCloud'); } catch (e) { socialCloud = { mirrorChat(){}, refresh(){}, getCached(){ return null; } }; }

const EChannel = enumValues('tcp.EChannel.Proto');
const WORLD = social.CHANNEL_TYPE_WORLD;
const WHISPER = social.CHANNEL_TYPE_WHISPER;
const GROUP_TYPES = new Set([0, 6]); // GROUP, GROUP_FAST
const MAX_CONTENT = 1000;

function cleanContent(raw) {
  return String(raw || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
}


// Moderasi chat LAN: perintah /block /mute /report ditelan di sini,
// pesan lain disensor "***"/diblokir sebelum relay+riwayat+mirror.
// Log ringkas hanya uid/kanal/kategori/aksi, tanpa isi pesan.
function handleModCommand(ctx, content) {
  const cmd = moderation.handleCommand(ctx.account.uid, content);
  if (!cmd) return false;
  ctx.logger.info(`[chat-mod] command=${cmd.action} uid=${ctx.account.uid} target=${cmd.targetId} ok=${cmd.ok}` +
    (cmd.risk != null ? ` risk=${cmd.risk} priority=${cmd.priority} reportAction=${cmd.reportAction}` : ''));
  try { logEvent('social', 'chat-command', { uid: ctx.account.uid, action: cmd.action, target: cmd.targetId, ok: cmd.ok }); } catch (_) {}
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
    || social.DEFAULT_WORLD_CHANNEL_ID;
  for (let i = 0; i < reply.length; i += 230) {
    const msg = social.buildTextMsg(ctx.account, reply.slice(i, i + 230), {
      channelId, lang: (reqObj && reqObj.channel_lang) || 'id'
    });
    notifyEntry(ctx, ctx.entry, 2, 'tcp.TextMsgReq', msg);
  }
  ctx.logger.info(`[guild] perintah chat uid=${ctx.account.uid} dibalas ${reply.length} char`);
  try { logEvent('social', 'guild-command', { uid: ctx.account.uid }); } catch (_) {}
  return true;
}
function moderate(ctx, content, channel, isRecruit) {
  const d = moderation.moderateMessage({ uid: ctx.account.uid, content, channel, isRecruit: !!isRecruit });
  if (d.action !== 'allow') {
    ctx.logger.info(`[chat-mod] ${d.action} uid=${ctx.account.uid} channel=${channel} ` +
      `categories=${d.categories.join(',') || '-'} reason=${d.reason || '-'} strikes=${d.strikes} muteUntil=${d.muteUntil || 0}`);
    try {
      logEvent('social', 'chat-mod', {
        uid: ctx.account.uid, channel, action: d.action,
        categories: d.categories.join(','), reason: d.reason || '',
        strikes: d.strikes, mute_until: d.muteUntil || 0
      });
    } catch (_) {}
  }
  return d;
}

function notifyEntry(ctx, entry, subcmd, typeName, obj) {
  try {
    if (entry && ctx.gateway && typeof ctx.gateway.notifyEntry === 'function') {
      return ctx.gateway.notifyEntry(entry, EProtocol.CHANNEL, subcmd, typeName, obj);
    }
    if (ctx.gateway && typeof ctx.gateway.notify === 'function') {
      return ctx.gateway.notify(ctx.account.uid, EProtocol.CHANNEL, subcmd, typeName, obj);
    }
  } catch (_) { /* social tidak memblokir */ }
  return false;
}

function joinWorld(ctx, entry, channelId, lang) {
  if (entry) {
    entry.worldChat = true;
    entry.worldJoinedExplicit = true;
    entry.worldChannelId = channelId;
    entry.worldLang = lang || entry.worldLang || 'id';
  }
  notifyEntry(ctx, entry, EChannel.JOIN_WORLD_CHAN_NTF, 'tcp.JoinWorldChanNtf', {
    channel_id: channelId,
    left_talk_times_default: 999,
    left_talk_times_fast: 999,
    daily_msg_limit_default: 999,
    daily_msg_limit_fast: 999,
    enable_custom_msg: true
  });
  let history = 0; let dmHistory = 0;
  if (entry) {
    try {
      history = social.replayWorldHistory(ctx.gateway, entry);
      dmHistory = social.replayDmHistory(ctx.gateway, entry);
    } catch (e) {
      ctx.logger.warn(`[social] replay chat gagal uid=${ctx.account.uid}: ${e.message}`);
    }
  }
  ctx.logger.info(`[social] chat-global join uid=${ctx.account.uid} channel=${channelId} history=${history} dm=${dmHistory}`);
  try { logEvent('social', 'chat-join', { uid: ctx.account.uid, channel_id: channelId, history, dm_history: dmHistory }); } catch (_) {}
}

async function joinHandler(reqObj, ctx) {
  const entry = ctx.entry || null;
  const channelType = Number(reqObj.channel_type);
  if (entry) { entry.chatVia = true; entry.chatViaAt = Date.now(); }
  if (channelType === WHISPER) {
    const peerId = Number(reqObj.channel_id) || 0;
    let sent = 0;
    if (entry && peerId) {
      try { sent = social.replayDmHistory(ctx.gateway, entry, { peerId }); } catch (_) {}
    }
    ctx.logger.info(`[social] dm join uid=${ctx.account.uid} peer=${peerId} history=${sent}`);
    return null;
  }
  if (channelType !== WORLD) {
    ctx.logger.info(`[social] channel join type=${channelType} uid=${ctx.account.uid} (tanpa relay)`);
    return null;
  }
  joinWorld(ctx, entry,
    Number(reqObj.channel_id) || social.DEFAULT_WORLD_CHANNEL_ID,
    reqObj.channel_lang);
  return null;
}

async function leaveHandler(reqObj, ctx) {
  if (ctx.entry && Number(reqObj.channel_type) === WORLD) ctx.entry.worldChat = false;
  return null;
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
  const lang = reqObj.channel_lang || (ctx.entry && ctx.entry.worldLang) || 'id';

  try {
    if (channelType === WHISPER) {
      const peerId = Number(reqObj.channel_id) || Number(reqObj.group_id) || 0;
      if (!peerId || peerId === Number(ctx.account.uid)) {
        ctx.logger.warn(`[social] dm uid=${ctx.account.uid} dibuang: peer tidak valid`);
        return null;
      }
      const mod = moderate(ctx, content, 'dm', false);
      if (mod.action === 'block') return null;
      const res = social.handleWhisper({
        gateway: ctx.gateway, account: ctx.account, entry: ctx.entry,
        peerId, content: mod.content, lang
      });
      socialCloud.mirrorChat('dm', mod.content, peerId, ctx.account);
      ctx.logger.info(`[social] dm uid=${ctx.account.uid} -> peer=${peerId} echo=${res.echoed} delivered=${res.delivered}`);
      try { logEvent('social', 'dm', { uid: ctx.account.uid, peer: peerId, delivered: res.delivered }); } catch (_) {}
      return null;
    }

    if (GROUP_TYPES.has(channelType) && !isRecruit) {
      // Chat satu lobby: hanya anggota grup pengirim yang menerima.
      const groupId = Number(reqObj.channel_id) || recruitGroupId;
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
      const msg = social.buildTextMsg(ctx.account, mod.content, {
        channelId: Number(group.id) || groupId,
        channelType,
        groupId: Number(group.id) || groupId,
        lang,
        msgType: Math.max(0, Math.min(4, Number(reqObj.msg_type) || 0))
      });
      const sent = social.sendToAccounts(ctx.gateway, memberIds, msg);
      ctx.logger.info(`[social] chat-grup uid=${ctx.account.uid} group=${group.id} -> ${sent}/${memberIds.length} anggota`);
      try { logEvent('social', 'group-chat', { uid: ctx.account.uid, group_id: group.id, sent, members: memberIds.length }); } catch (_) {}
      return null;
    }

    const joinedWorld = !!(ctx.entry && ctx.entry.worldChat
      && Number(reqObj.channel_type || 0) === 0
      && Number(reqObj.channel_id || 0) === Number(ctx.entry.worldChannelId || 0)
      && Number(ctx.entry.worldChannelId || 0) !== 0);
    if (channelType !== WORLD && !joinedWorld && !recruitGroupId) {
      ctx.logger.info(`[social] channel text type=${channelType} uid=${ctx.account.uid} (tanpa relay)`);
      return null;
    }
    const mod = moderate(ctx, content, isRecruit ? 'recruit' : 'world', isRecruit);
    if (mod.action === 'block') return null;
    const channelId = Number(reqObj.channel_id)
      || (ctx.entry && ctx.entry.worldChannelId) || social.DEFAULT_WORLD_CHANNEL_ID;
    // Join implisit pada TEXT pertama (JOIN hilang/tidak dikirim klien).
    if (ctx.entry && !ctx.entry.worldJoinedExplicit) {
      joinWorld(ctx, ctx.entry, channelId, lang);
    }
    const msg = social.buildTextMsg(ctx.account, mod.content, {
      channelId,
      lang,
      groupId: recruitGroupId,
      extraInfo,
      msgType: Math.max(0, Math.min(4, Number(reqObj.msg_type) || 0))
    });
    const sent = social.broadcastWorld(ctx.gateway, msg);
    if (!isRecruit) socialCloud.mirrorChat('global', mod.content, 0, ctx.account);
    if (sent > 0) social.recordWorldMessage(msg);
    ctx.logger.info(`[social] chat-global uid=${ctx.account.uid} -> ${sent} player${isRecruit ? ` rekrut group=${recruitGroupId}` : ''}`);
    try { logEvent('social', isRecruit ? 'recruit' : 'world-chat', { uid: ctx.account.uid, sent, group_id: recruitGroupId }); } catch (_) {}
  } catch (e) {
    // Social gagal != lobby/BR gagal.
    ctx.logger.warn(`[social] chat uid=${ctx.account.uid} gagal (diabaikan): ${e.message}`);
  }
  return null;
}

module.exports = [
  { protocol: EProtocol.CHANNEL, subcmd: EChannel.JOIN_CHANNEL, reqType: 'tcp.ChannelIDReq', handler: joinHandler },
  { protocol: EProtocol.CHANNEL, subcmd: EChannel.LEAVE_CHANNEL, reqType: 'tcp.ChannelIDReq', handler: leaveHandler },
  { protocol: EProtocol.CHANNEL, subcmd: EChannel.TEXT_MSG, reqType: 'tcp.TextMsgReq', handler: textHandler }
];

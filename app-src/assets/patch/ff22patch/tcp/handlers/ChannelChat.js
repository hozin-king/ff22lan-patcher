'use strict';

/**
 * CHANNEL (EProtocol 18) — world chat ("chat global").
 *
 * Stock server had no CHANNEL handler at all: JOIN_CHANNEL / TEXT_MSG frames
 * were logged "unrouted" and dropped, so world chat was dead even between
 * real players. This handler implements the WORLD channel only:
 *
 *   JOIN_CHANNEL(3)  ChannelIDReq  -> JOIN_WORLD_CHAN_NTF(5) JoinWorldChanNtf
 *                                     to the joiner; marks the session joined.
 *   LEAVE_CHANNEL(4) ChannelIDReq  -> marks the session left (no reply).
 *   TEXT_MSG(1)      TextMsgReq    -> relayed as TEXT_MSG_NTF(2) TextMsgReq
 *                                     to every connected real player
 *                                     (including the sender, as the echo),
 *                                     then the dummy roster may answer
 *                                     (see ../_dummyChat.js).
 *
 * Non-world channel types (group/clan/whisper/room/…) are deliberately NOT
 * relayed here: broadcasting them globally would leak private chat, and
 * their membership routing is not implemented. They are logged and dropped,
 * exactly as before this handler existed.
 *
 * sender_id/profile are always rebuilt from the authenticated session —
 * client-supplied sender fields are never trusted (no impersonation of
 * another player or of a dummy).
 */

const { EProtocol, enumValues } = require('../protocol');
const dummyChat = require('../_dummyChat');

const EChannel = enumValues('tcp.EChannel.Proto'); // TEXT_MSG=1 TEXT_MSG_NTF=2 JOIN=3 LEAVE=4 JOIN_WORLD=5
const WORLD = dummyChat.CHANNEL_TYPE_WORLD; // 5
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

async function joinHandler(reqObj, ctx) {
  const entry = ctx.entry || null;
  if (Number(reqObj.channel_type) !== WORLD) {
    ctx.logger.info(`[tcp] CHANNEL join non-world type=${reqObj.channel_type} uid=${ctx.account.uid} (dropped)`);
    return null;
  }
  const channelId = Number(reqObj.channel_id) || dummyChat.DEFAULT_WORLD_CHANNEL_ID;
  if (entry) {
    entry.worldChat = true;
    entry.worldChannelId = channelId;
    entry.worldLang = reqObj.channel_lang || entry.worldLang || 'id';
  }
  dummyChat.forGateway(ctx.gateway, ctx.logger).noteWorldChannel(channelId, reqObj.channel_lang);
  const ntf = {
    channel_id: channelId,
    left_talk_times_default: 999,
    left_talk_times_fast: 999,
    daily_msg_limit_default: 999,
    daily_msg_limit_fast: 999,
    enable_custom_msg: true
  };
  if (entry && ctx.gateway && typeof ctx.gateway.notifyEntry === 'function') {
    ctx.gateway.notifyEntry(entry, EProtocol.CHANNEL, EChannel.JOIN_WORLD_CHAN_NTF, 'tcp.JoinWorldChanNtf', ntf);
  } else if (ctx.gateway && typeof ctx.gateway.notify === 'function') {
    ctx.gateway.notify(ctx.account.uid, EProtocol.CHANNEL, EChannel.JOIN_WORLD_CHAN_NTF, 'tcp.JoinWorldChanNtf', ntf);
  }
  ctx.logger.info(`[tcp] CHANNEL join world uid=${ctx.account.uid} channel=${channelId} via=${ctx.connKind || 'notify'}`);
  return null; // the NTF above is the reply; no TEXT/JOIN echo
}

async function leaveHandler(reqObj, ctx) {
  if (ctx.entry && Number(reqObj.channel_type) === WORLD) ctx.entry.worldChat = false;
  return null;
}

async function textHandler(reqObj, ctx) {
  const content = cleanContent(reqObj.content);
  if (!content || content.length > MAX_CONTENT) return null;
  if (!isWorld(reqObj, ctx.entry)) {
    ctx.logger.info(`[tcp] CHANNEL text non-world type=${reqObj.channel_type} uid=${ctx.account.uid} (dropped)`);
    return null;
  }
  const channelId = Number(reqObj.channel_id) ||
    (ctx.entry && ctx.entry.worldChannelId) || dummyChat.DEFAULT_WORLD_CHANNEL_ID;
  const msg = dummyChat.buildTextMsg(ctx.account, content, {
    channelId,
    lang: reqObj.channel_lang || (ctx.entry && ctx.entry.worldLang) || 'id'
  });
  const sent = dummyChat.broadcastViaGateway(ctx.gateway, msg);
  ctx.logger.info(`[tcp] CHANNEL world uid=${ctx.account.uid} -> ${sent} player(s): ${content.slice(0, 80)}`);
  // Dummy reply (gated + rate-limited inside; no-op when dummy chat is off).
  try {
    dummyChat.forGateway(ctx.gateway, ctx.logger).onPlayerMessage(ctx.account, content);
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

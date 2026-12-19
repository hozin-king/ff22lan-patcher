'use strict';

/**
 * CHAT (EProtocol 30) REPORT_CHAT(1) — tombol lapor chat klien asli.
 * tcp.ReportChatReq { target_account_id, reason, message }.
 *
 * Berkas IDENTIK di server-patch & server-minimal-gm. Laporan dicatat
 * ringkas oleh _chatModeration (tanpa isi pesan: hanya kategori hasil
 * sensor, panjang, hash); 3 pelapor berbeda dalam 60 menit memicu
 * mute global otomatis berjenjang. Balasan tcp.Empty seperti LIKE_MSG;
 * kegagalan report tidak pernah memblokir lobby/chat.
 */

const { EProtocol, enumValues } = require('../protocol');
const moderation = require('../_chatModeration');
let eventLog = null;
try { eventLog = require('../../utils/eventLog'); } catch (_) { eventLog = null; }

const EChat = enumValues('tcp.EChat.Proto'); // REPORT_CHAT=1 LIKE_MSG=2

async function reportChatHandler(reqObj, ctx) {
  try {
    const targetId = Number(reqObj && reqObj.target_account_id) || 0;
    const res = moderation.report(
      ctx.account.uid, targetId, Number(reqObj && reqObj.reason) || 0,
      String((reqObj && reqObj.message) || ''));
    ctx.logger.info(`[chat-mod] report uid=${ctx.account.uid} target=${targetId} ` +
      `accepted=${res.accepted} duplicate=${res.duplicate} reporters=${res.reports} ` +
      `risk=${res.risk} priority=${res.priority} action=${res.action} ` +
      `hidden=${res.messageHidden} autoMuted=${res.autoMuted} chatBanned=${res.chatBanned}`);
    if (eventLog) {
      try {
        eventLog.logEvent('social', 'chat-report', {
          uid: ctx.account.uid, target: targetId, accepted: res.accepted,
          reporters: res.reports, risk: res.risk, priority: res.priority,
          action: res.action, auto_muted: res.autoMuted, chat_banned: res.chatBanned
        });
      } catch (_) { /* log ringkas tidak memblokir */ }
    }
  } catch (e) {
    ctx.logger.warn(`[chat-mod] report uid=${ctx.account.uid} gagal (diabaikan): ${e.message}`);
  }
  return {};
}

module.exports = [{
  protocol: EProtocol.CHAT, // 30
  subcmd: EChat.REPORT_CHAT, // 1
  reqType: 'tcp.ReportChatReq',
  resType: 'tcp.Empty',
  handler: reportChatHandler
}];

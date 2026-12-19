'use strict';

// OVERLAY v2.37 Minimal+GM: like sesudah match / spectate.
// Server asli tidak punya handler SendMatchLikeInfo (jatuh ke stub
// generik {}), jadi like tidak pernah tercatat. Handler ini adaptasi
// jalur mode penuh tanpa dummy: penerima asli +1 liked, dedupe per
// (match, penerima) di dokumen pengirim, kejadian dicatat ke log
// pertempuran. Like in-match cmd=365 ditangani impor log eventLog.
const { requireAccount } = require('./_shared');
const { getRepo } = require('../db/repo');
const { logEvent } = require('../utils/eventLog');

function recordSentLike(account, key) {
  if (!account.ff22_sent_likes || !Array.isArray(account.ff22_sent_likes)) {
    account.ff22_sent_likes = [];
  }
  const k = String(key).slice(0, 80);
  if (account.ff22_sent_likes.includes(k)) return false;
  account.ff22_sent_likes.push(k);
  if (account.ff22_sent_likes.length > 100) {
    account.ff22_sent_likes = account.ff22_sent_likes.slice(-100);
  }
  return true;
}

async function handleSendMatchLikeInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const receivers = (Array.isArray(reqObj && reqObj.like_receiver_list)
    ? reqObj.like_receiver_list : []).slice(0, 10);
  const matchId = Number(reqObj && reqObj.match_id) || 0;
  // match_id 0/absen: dedupe per jendela 15 menit, bukan selamanya —
  // kunci "0:penerima" membuat like match berikutnya ke orang yang
  // sama tidak pernah tercatat lagi (jalur penuh memakai bucket sama).
  const matchKey = matchId || `bucket${Math.floor(Date.now() / 900000)}`;
  let changed = false;
  let granted = 0;
  for (const r of receivers) {
    const receiverId = Number(r && r.account_id);
    if (!receiverId || receiverId === Number(account.uid)) continue;
    if (!recordSentLike(account, `${matchKey}:${receiverId}`)) continue;
    changed = true;
    granted += 1;
    try {
      const target = await getRepo().getById(receiverId);
      if (target) {
        target.liked = Math.max(0, Number(target.liked || 0)) + 1;
        await getRepo().save(target);
      }
    } catch (e) {
      if (ctx.logger) ctx.logger.warn(`[like] simpan penerima ${receiverId} gagal: ${e.message}`);
    }
    logEvent('battle', 'like', {
      from: Number(account.uid), to: receiverId, match_id: matchId,
      via: 'SendMatchLikeInfo'
    });
  }
  if (changed && ctx.savePlayer) ctx.savePlayer();
  if (ctx.logger) {
    ctx.logger.info(`[like] SendMatchLikeInfo uid=${account.uid} match=${matchId} receivers=${receivers.length} granted=${granted}`);
  }
  return {
    match_id: matchId,
    game_mode: Number(reqObj && reqObj.game_mode) || 0,
    match_mode: Number(reqObj && reqObj.match_mode) || 0,
    like_receiver_list: receivers.map((r) => ({
      account_id: Number(r && r.account_id) || 0,
      region: (r && r.region) || account.region || ''
    }))
  };
}

module.exports = {
  endpoint: 'SendMatchLikeInfo',
  reqType: 'CSSendMatchLikeInfoReq',
  resType: 'CSSendMatchLikeInfoReq',
  handler: handleSendMatchLikeInfo
};

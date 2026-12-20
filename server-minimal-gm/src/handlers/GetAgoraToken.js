'use strict';

/**
 * GetAgoraToken: CSGetAgoraTokenReq { channel_name }
 *   -> CSGetAgoraTokenRes { token } (descriptor 1.70; dulu stub
 * Empty->Empty sehingga klien tidak pernah menerima token voice).
 * Token diterbitkan utils/socialCloud.issueVoiceToken: token
 * YouMe operator (FF22_AGORA_TOKEN, nama env lama) bila diisi,
 * selain itu token
 * relay suara LAN scope tim (open mic + speaker default aktif,
 * mute tetap bisa). Isi suara tidak dicatat.
 */
const { logEvent } = require('../utils/eventLog');

async function handler(reqObj, ctx) {
  const account = ctx && ctx.account;
  logEvent('mic', 'join', { uid: account && account.uid, via: 'GetAgoraToken' });
  if (!account) return { token: '' };
  try {
    const issued = await require('../utils/socialCloud')
      .issueVoiceToken(account, reqObj && reqObj.channel_name);
    return { token: issued.token };
  } catch (_) {
    return { token: '' };
  }
}

module.exports = {
  endpoint: 'GetAgoraToken',
  reqType: 'CSGetAgoraTokenReq',
  resType: 'CSGetAgoraTokenRes',
  handler
};

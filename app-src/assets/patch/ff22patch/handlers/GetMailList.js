/**
 * GetMailList (CSGetMailListReq -> CSGetMailListRes). Reference @3207 returns an
 * empty body; we surface any mails stored on the account (none by default).
 *
 * Ported verbatim from ported_2.js (handleGetMailList).
 */

'use strict';

const { requireAccount } = require('./_shared');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');

async function handleGetMailList(reqObj, ctx) {
  // FF22_DUMMY: materialise periodic activity, then merge dummy mail below.
  if (dummy.enabled() && ctx.account) await activity.touch(ctx);
  const account = requireAccount(ctx);
  if (!account) return {};
  const mails = (account.mails || [])
    .filter((m) => m && Number(m.status || 0) !== 2)
    .map((m) => ({
      mail_id: Number(m.mail_id || 0),
      type: Number(m.type || 0),
      title: m.title || '',
      content: m.content || '',
      ...(m.sender_info ? { sender_info: m.sender_info } : {}),
      ...(m.attachment && m.attachment.rewards ? { attachment: m.attachment } : {}),
      receive_time: Number(m.receive_time || 0),
      status: Number(m.status || 0),
      source: Number(m.source || 0),
      action_type: Number(m.action_type || 0)
    }));
  if (dummy.enabled()) {
    const seen = new Set(mails.map((m) => Number(m.mail_id)));
    for (const m of activity.dummyMails(account)) {
      if (!seen.has(Number(m.mail_id))) mails.push(m);
    }
    mails.sort((a, b) => Number(b.receive_time || 0) - Number(a.receive_time || 0));
  }
  return { mails };
}

module.exports = {
  endpoint: 'GetMailList',
  reqType: 'CSGetMailListReq',
  resType: 'CSGetMailListRes',
  handler: handleGetMailList
};

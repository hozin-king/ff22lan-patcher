'use strict';
/** Elite Pass state shared by GetLoginData / GetEPInfo / EPPurchase /
 *  unlock-all. Root cause of "Elite Pass tidak ada": new accounts had
 *  elite_pass=false and ep_event_id/start_time/end_time all 0 in
 *  elite_pass_basic_info, so the client hid the pass entirely even
 *  though GetEPInfo defaulted owned_pass=true. One source of truth:
 *  pass owned (unlock-all auto-redeem), event 21, wide live window. */
const EP_EVENT_ID = 21;
const EP_BADGE_ID = 1001000000 + EP_EVENT_ID;
const EP_START = 1577836800; // 2020-01-01 UTC
const EP_END = 2082758399;   // 2035-12-31 UTC

function ensureElitePass(account) {
  if (!account || typeof account !== 'object') return account;
  account.elite_pass = true;
  account.owned_fp_challenge = true;
  if (!account.ep_event_id) account.ep_event_id = EP_EVENT_ID;
  if (!account.ep_badge_id) account.ep_badge_id = EP_BADGE_ID;
  if (!account.ep_start_time) account.ep_start_time = EP_START;
  if (!account.ep_end_time || account.ep_end_time < Math.floor(Date.now() / 1000)) {
    account.ep_end_time = EP_END;
  }
  account.ep_badge_count = Math.max(Number(account.ep_badge_count || 0), 250);
  return account;
}

function basicInfo(account) {
  ensureElitePass(account);
  return {
    owned_pass: true,
    ep_event_id: account.ep_event_id,
    start_time: account.ep_start_time,
    end_time: account.ep_end_time,
    ep_badge: account.ep_badge_id,
    gold_limit_improved: account.ep_badge_count,
    owned_fp_challenge: true,
    badge_cnt: account.ep_badge_count
  };
}

module.exports = { EP_EVENT_ID, EP_BADGE_ID, EP_START, EP_END, ensureElitePass, basicInfo };

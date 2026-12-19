/**
 * GetActivityDesc  (CSGetActivityDescReq -> CSGetActivityDescRes)  [ref @2004]
 * Return the welcome-event activity description (mapped to ClientActivityDesc).
 *
 * Ported from ported_1.js (handleGetActivityDesc), preserving logic exactly.
 */

'use strict';

const { requireAccount, serverUrl } = require('./_shared');
const { buildActivityDescResponse } = require('../events');
const { logEvent } = require('../utils/eventLog');
let socialCloud; try { socialCloud = require('../utils/socialCloud'); } catch (e) { socialCloud = { mirrorChat(){}, refresh(){}, getCached(){ return null; } }; }

function handleGetActivityDesc(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const baseUrl = serverUrl(ctx) || 'http://127.0.0.1:3002';
  socialCloud.refresh('events'); // event download-cache offline
  logEvent('activity', 'desc', { uid: account.uid,
    cloud_event_version: (socialCloud.getCached('events') || {}).version || 0 });
  return buildActivityDescResponse(baseUrl);
}

module.exports = {
  endpoint: 'GetActivityDesc',
  reqType: 'CSGetActivityDescReq',
  resType: 'CSGetActivityDescRes',
  handler: handleGetActivityDesc
};

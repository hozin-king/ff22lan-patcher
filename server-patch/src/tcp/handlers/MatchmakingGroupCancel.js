'use strict';

/**
 * MATCHMAKING / GROUPCANCEL (GroupStopReq -> Empty STOP_NTF)
 * MATCHMAKING / MASSGROUPCANCEL (no body decoded -> Empty STOP_NTF)
 *
 * Overlay: the stock GROUPCANCEL dequeued fire-and-forget, set the
 * group idle, then broadcast GroupStopNtf with the PRE-stop record —
 * every member still ready=true — and never reset the ready flags, so
 * Siap stayed dead after ready -> cancel. Both cancels now run the
 * shared cycle reset (_stopMatchmaking): awaited dequeue, state idle,
 * real members' ready re-armed (captain/dummies stay ready), fresh
 * group_info in the broadcast. MASSGROUPCANCEL was previously
 * unrouted; it gets the same treatment.
 */

const { EProtocol, EMatchmaking } = require('../protocol');
const groups = require('../groups');
const matchmaker = require('../matchmaker');
const { stopGroupMatchmaking } = require('../_stopMatchmaking');

async function handler(reqObj, ctx) {
  const group = ((reqObj && reqObj.group_id) ? await groups.get(reqObj.group_id) : null)
    || await groups.getByAccount(ctx.account.uid);
  if (group) {
    await stopGroupMatchmaking(group, ctx.account.uid, { mmStopExceptCaller: true });
  } else {
    await matchmaker.cancel(ctx.account.uid);
  }
  ctx.logger.info(`[tcp] MatchmakingGroupCancel uid=${ctx.account.uid} group=${group ? group.id : '-'}`);
  return {};
}

module.exports = [
  {
    protocol: EProtocol.MATCHMAKING,   // 3
    subcmd: EMatchmaking.GROUPCANCEL,  // 4
    reqType: 'GroupStopReq',
    resType: 'Empty',
    resCmd: EMatchmaking.STOP_NTF,     // 14
    handler
  },
  {
    protocol: EProtocol.MATCHMAKING,   // 3
    subcmd: EMatchmaking.MASSGROUPCANCEL, // 13
    reqType: null,
    resType: 'Empty',
    resCmd: EMatchmaking.STOP_NTF,     // 14
    handler
  }
];

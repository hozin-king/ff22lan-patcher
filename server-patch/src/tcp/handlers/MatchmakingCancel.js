'use strict';

/**
 * MATCHMAKING / CANCEL  (-> MatchmakingStopNtf)
 *
 * Overlay: the stock handler only removed the caller's queue entry.
 * Group state stayed MATCHMAKING, teammates stayed queued, and every
 * member stayed ready=true — after ready -> cancel the client's Siap
 * button was dead and a dummy captain never re-auto-started. Cancel
 * now ends the whole lobby cycle via _stopMatchmaking (dequeue party,
 * state idle, real members' ready re-armed, GroupStopNtf with fresh
 * group_info). Solo queue with no group keeps the stock behaviour.
 * The direct reply is still STOP_NTF (cmd 14, empty content).
 */

const { EProtocol, EMatchmaking } = require('../protocol');
const { stopForAccount } = require('../_stopMatchmaking');

async function handler(reqObj, ctx) {
  const group = await stopForAccount(ctx.account.uid, { mmStopExceptCaller: true });
  ctx.logger.info(`[tcp] MatchmakingCancel uid=${ctx.account.uid} group=${group ? group.id : '-'} -> STOP_NTF`);
  return {}; // STOP_NTF: client only reads `ret`, content is ignored
}

module.exports = {
  protocol: EProtocol.MATCHMAKING,     // 3
  subcmd: EMatchmaking.CANCEL,         // 2
  reqType: null,
  resType: null,                       // empty content
  resCmd: EMatchmaking.STOP_NTF,       // reply routed as cmd 14
  handler
};

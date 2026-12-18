'use strict';

/**
 * MATCHMAKING / DROPMATCH  (fire-and-forget, no reply)
 *
 * Overlay: stock only dropped the caller's queue entry. If the client
 * abandons while still SEARCHING (group matchmaking or anyone queued),
 * that left state/ready stuck exactly like CANCEL did, so the cycle
 * is reset for the whole group. If a match already formed (idle, not
 * queued) teammates are in the match: no stop broadcast is sent to
 * them, only the caller's lingering queue entry is dropped.
 */

const { EProtocol, EMatchmaking } = require('../protocol');
const groups = require('../groups');
const matchmaker = require('../matchmaker');
const { stopGroupMatchmaking } = require('../_stopMatchmaking');

async function handler(reqObj, ctx) {
  const group = await groups.getByAccount(ctx.account.uid).catch(() => null);
  const searching = !!group && (Number(group.state) === groups.STATE_MATCHMAKING
    || await matchmaker.anyQueued((group.members || []).map((m) => m.account_id)));
  if (searching) {
    await stopGroupMatchmaking(group, ctx.account.uid, { mmStopExceptCaller: true });
  } else {
    await matchmaker.cancel(ctx.account.uid);
  }
  ctx.logger.info(`[tcp] MatchmakingDropMatch uid=${ctx.account.uid} searching=${searching} (no reply)`);
  return null; // fire-and-forget: no MessageNotify response
}

module.exports = {
  protocol: EProtocol.MATCHMAKING,   // 3
  subcmd: EMatchmaking.DROPMATCH,    // 6
  reqType: null,
  resType: null,
  handler
};

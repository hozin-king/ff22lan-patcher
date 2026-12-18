'use strict';

/**
 * Shared "end the matchmaking cycle" path for every lobby cancel:
 * GROUP STOP, MATCHMAKING CANCEL / GROUPCANCEL / MASSGROUPCANCEL /
 * DROPMATCH (while still searching), and un-readying while queued.
 *
 * One implementation because the cycle reset must be identical on all
 * of them — previously each path reset a different subset (CANCEL only
 * the caller's queue entry, GROUP STOP/GROUPCANCEL queue+state but a
 * stale GroupInfo, none of them the ready flags), which left the
 * client with ready=true members and a dead Siap button after
 * ready -> cancel. The full reset is:
 *   1. remove every member from the matchmaker queue (awaited, so a
 *      re-ready enqueue afterwards cannot be deleted by a late hdel),
 *   2. group state -> idle + real members' ready -> false, captain and
 *      dummy members stay ready (groups.setMatchmakingState),
 *   3. broadcast GroupStopNtf with the FRESH (reset) group_info plus
 *      MATCHMAKING STOP_NTF, so every client re-renders Siap re-armed.
 */

const { EProtocol, EGroup, EMatchmaking } = require('./protocol');
const groups = require('./groups');
const matchmaker = require('./matchmaker');

/**
 * Stop matchmaking for a whole group. opts.mmStopExceptCaller: skip the
 * MATCHMAKING STOP_NTF push to the caller when their direct reply is
 * already routed as STOP_NTF (CANCEL/GROUPCANCEL handlers).
 * Returns the fresh group record (or the input if it vanished).
 */
async function stopGroupMatchmaking(group, callerId, opts = {}) {
  if (!group) return null;
  const memberIds = (group.members || []).map((m) => Number(m.account_id)).filter(Boolean);
  await matchmaker.cancelMany(memberIds);
  const fresh = (await groups.setMatchmakingState(group.id, false)) || group;
  const info = groups.toGroupInfo(fresh);
  const stopper = (fresh.members || []).find((m) => Number(m.account_id) === Number(callerId))
    || (fresh.members || [])[0] || { account_id: callerId };
  groups.broadcast(fresh, null, EGroup.STOP_NTF, 'tcp.GroupStopNtf', {
    stoper_info: groups.toMemberInfo(stopper, fresh.map_ids),
    group_info: info
  });
  for (const m of (fresh.members || [])) {
    const uid = Number(m.account_id);
    if (opts.mmStopExceptCaller && uid === Number(callerId)) continue;
    groups.pushToAccount(uid, EMatchmaking.STOP_NTF, 'tcp.Empty', {}, EProtocol.MATCHMAKING);
  }
  return fresh;
}

/**
 * Stop matchmaking for one account: its whole lobby group when it has
 * one (a party search ends for everybody), else just its queue entry.
 */
async function stopForAccount(accountId, opts = {}) {
  const group = await groups.getByAccount(accountId).catch(() => null);
  if (!group) {
    await matchmaker.cancel(accountId);
    return null;
  }
  return stopGroupMatchmaking(group, accountId, opts);
}

/**
 * Heal after a member leaves/disconnects mid-search: if the group is
 * still marked matchmaking but nobody is actually queued any more
 * (the leaver was the only queued real member), end the cycle for the
 * survivors instead of leaving state/ready stuck. If survivors are
 * still queued the search continues without the leaver (no-op).
 */
async function stopIfQueueEmpty(group, callerId) {
  if (!group || Number(group.state) !== groups.STATE_MATCHMAKING) return null;
  const memberIds = (group.members || []).map((m) => Number(m.account_id)).filter(Boolean);
  if (await matchmaker.anyQueued(memberIds)) return null;
  return stopGroupMatchmaking(group, callerId);
}

module.exports = { stopGroupMatchmaking, stopForAccount, stopIfQueueEmpty };

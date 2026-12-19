'use strict';

/**
 * MATCHMAKING / GROUPSTART (MatchmakingGroupStartReq -> MatchmakingStartNtf)
 *
 * Stock + v2.40: pilihan map utuh + available_maps tiap anggota
 * lobby diteruskan; pilihan tunggal Remastered (5/21) hanya lolos
 * bila semua anggota sudah download, selain itu party fallback
 * Bermuda tercatat (matchmaker.resolveBermudaChoice). START_NTF
 * menjawab map final bucket-nya.
 */

const { EProtocol, EMatchmaking, EGroup } = require('../protocol');
const matchmaker = require('../matchmaker');
const groups = require('../groups');
const { getRepo } = require('../../db/repo');

async function handler(reqObj, ctx) {
  const group = (reqObj.group_id ? await groups.get(reqObj.group_id) : null) || await groups.getByAccount(ctx.account.uid);
  const mapIds = matchmaker.sanitizeMapIds(reqObj.map_ids).length
    ? matchmaker.sanitizeMapIds(reqObj.map_ids)
    : matchmaker.sanitizeMapIds(group && group.map_ids);
  const mode = {
    map_id: mapIds[0] || 1,
    map_ids: mapIds.length ? mapIds : [1],
    game_mode: reqObj.game_mode || (group && group.game_mode) || 1,
    match_mode: reqObj.match_mode || (group && group.match_mode) || 1,
    difficulty: reqObj.difficulty || (group && group.difficulty) || 0,
    group_mode: reqObj.group_mode != null ? Number(reqObj.group_mode) : (group ? group.group_mode : 0)
  };

  const memberIds = new Set();
  if (group && Array.isArray(group.members)) {
    for (const m of group.members) if (m.account_id) memberIds.add(Number(m.account_id));
  }
  if (Array.isArray(reqObj.players)) {
    for (const p of reqObj.players) if (p.account_id) memberIds.add(Number(p.account_id));
  }
  memberIds.add(Number(ctx.account.uid));

  const accounts = [];
  for (const uid of memberIds) {
    if (uid === Number(ctx.account.uid)) {
      accounts.push(ctx.account);
    } else {
      const acc = await getRepo().getById(uid).catch(() => null);
      if (acc) accounts.push(acc);
    }
  }

  const partyId = Number(reqObj.group_id || (group && group.id) || ctx.account.uid);
  const availableByAccount = new Map();
  if (group && Array.isArray(group.members)) {
    const realIds = new Set(accounts.map((a) => Number(a.uid || a.account_id || 0)));
    for (const m of group.members) {
      if (realIds.has(Number(m.account_id))) {
        availableByAccount.set(Number(m.account_id),
          matchmaker.sanitizeMapIds(m.available_maps));
      }
    }
  }
  const choice = Number(mode.game_mode) === 1
    ? matchmaker.resolveBermudaChoice(mode, [...availableByAccount.values()])
    : null;
  await matchmaker.enqueueParty(accounts, mode, partyId,
    ctx.localAddress || '', availableByAccount);

  if (group) {
    await groups.setMatchmakingState(group.id, true);
    const info = groups.toGroupInfo(group);
    groups.broadcast(group, null, EGroup.START_NTF, 'tcp.GroupStartNtf', {
      group_info: info,
      avg_wait_time_sec: matchmaker.isBRRankedLan(mode) ? matchmaker.BR_RANKED_AVG_WAIT_SEC : 15
    });
  }

  const rankedLan = matchmaker.isBRRankedLan(mode);
  const ntf = {
    map_ids: choice ? [choice.final] : mode.map_ids,
    game_mode: mode.game_mode,
    difficulty: rankedLan ? 0 : mode.difficulty,
    match_mode: mode.match_mode,
    avg_wait_time_sec: rankedLan ? matchmaker.BR_RANKED_AVG_WAIT_SEC : 15
  };

  // Push START_NTF to non-caller teammates too (the caller receives the direct reply).
  for (const acc of accounts) {
    const uid = Number(acc.uid || acc.account_id || 0);
    if (uid && uid !== Number(ctx.account.uid)) {
      groups.pushToAccount(uid, EMatchmaking.START_NTF, 'tcp.MatchmakingStartNtf', ntf, EProtocol.MATCHMAKING);
    }
  }

  ctx.logger.info(
    `[tcp] MatchmakingGroupStart uid=${ctx.account.uid} group=${partyId} members=[${accounts.map((a) => a.uid).join(',')}] ` +
    `game_mode=${mode.game_mode} group_mode=${mode.group_mode} map_ids=[${mode.map_ids.join(',')}] final=${choice ? choice.final : mode.map_id} fallback=${choice ? choice.fallback : false} match_mode=${mode.match_mode}`
  );
  return ntf;
}

module.exports = {
  protocol: EProtocol.MATCHMAKING,
  subcmd: EMatchmaking.GROUPSTART,
  reqType: 'MatchmakingGroupStartReq',
  resType: 'MatchmakingStartNtf',
  resCmd: EMatchmaking.START_NTF,
  handler
};

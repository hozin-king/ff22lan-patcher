'use strict';

/**
 * MATCHMAKING / GROUPSTART (MatchmakingGroupStartReq -> MatchmakingStartNtf)
 */

const { EProtocol, EMatchmaking, EGroup } = require('../protocol');
const matchmaker = require('../matchmaker');
const groups = require('../groups');
const { getRepo } = require('../../db/repo');
const dummy = require('../../handlers/_dummy');

async function handler(reqObj, ctx) {
  const group = (reqObj.group_id ? await groups.get(reqObj.group_id) : null) || await groups.getByAccount(ctx.account.uid);
  const mapIds = (Array.isArray(reqObj.map_ids) && reqObj.map_ids.length)
    ? reqObj.map_ids.map(Number)
    : (group && Array.isArray(group.map_ids) && group.map_ids.length ? group.map_ids : [1]);
  // Normalise: a group record created for BR and changed to Training
  // can carry stale map_ids [1] / match_mode 1 (see matchmaker).
  const mode = matchmaker.normalizeMode({
    map_id: mapIds[0] || 1,
    game_mode: reqObj.game_mode || (group && group.game_mode) || 1,
    match_mode: reqObj.match_mode || (group && group.match_mode) || 1,
    difficulty: reqObj.difficulty || (group && group.difficulty) || 0,
    group_mode: reqObj.group_mode != null ? Number(reqObj.group_mode) : (group ? group.group_mode : 0),
    host: ctx.localAddress || ''
  });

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
    } else if (dummy.enabled() && dummy.isDummyPlayerId(uid)) {
      // Dummy teammates have no session/token; the match server fills
      // their seats with bots. Queueing them would mint a suss to nowhere
      // and inflate the party toward MIN_PLAYERS.
      continue;
    } else {
      let acc = await getRepo().getById(uid).catch(() => null);
      if (!acc && group && Array.isArray(group.members)) {
        const m = group.members.find((x) => Number(x.account_id) === uid);
        if (m) {
          acc = matchmaker.accountFromSnapshot({
            ...m, uid, account_id: uid,
            region: m.region || ctx.account.region,
            selected_items: {
              avatar_id: m.avatar_id || 0, skin_color: m.skin_color || 0,
              clothes: m.clothes || [], slots: m.slots || [],
              shows: m.shows || [], head_pic: m.head_pic || 0,
              banner_id: m.banner_id || 0
            }
          });
        }
      }
      if (acc) accounts.push(acc);
    }
  }

  const partyId = Number(reqObj.group_id || (group && group.id) || ctx.account.uid);
  matchmaker.enqueueParty(accounts, mode, partyId);

  if (group) {
    await groups.setMatchmakingState(group.id, true);
    const info = groups.toGroupInfo(group);
    groups.broadcast(group, null, EGroup.START_NTF, 'tcp.GroupStartNtf', {
      group_info: info,
      avg_wait_time_sec: 15
    });
  }

  const ntf = {
    map_ids: matchmaker.isTrainingMode(mode) ? [mode.map_id] : mapIds,
    game_mode: mode.game_mode,
    difficulty: mode.difficulty,
    match_mode: mode.match_mode,
    avg_wait_time_sec: matchmaker.isTrainingMode(mode) ? 1 : 15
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
    `game_mode=${mode.game_mode} group_mode=${mode.group_mode} map=${mode.map_id} match_mode=${mode.match_mode}`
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

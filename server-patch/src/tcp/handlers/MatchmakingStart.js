'use strict';

/**
 * MATCHMAKING / START  (MatchmakingStartReq -> MatchmakingStartNtf)
 *
 * The client sends START to begin matchmaking and RETRIES until it gets a reply.
 * We enqueue the player and immediately answer with a MatchmakingStartNtf (as
 * the START_NTF sub-command, cmd 11 — the client routes the reply by cmd, which
 * differs from the request sub-command). The actual match is delivered later by
 * the matchmaker via MatchmakingSussNtf.
 *
 * Random map: the full map_ids choice (multi) and available_maps
 * (downloaded maps, req field 9 — previously dropped) are carried
 * into the queue; the matchmaker draws one map from
 * choice ∩ downloaded ∩ matchserver-supported when the match forms
 * (see matchmaker.pickMatchMap). Nothing is collapsed to map_ids[0]
 * here any more.
 */

const { EProtocol, EMatchmaking } = require('../protocol');
const matchmaker = require('../matchmaker');
const groups = require('../groups');
const roommaps = require('../_roommaps');
const { petLogFields } = require('../../handlers/_skillLoadout');

async function lobbyGroup(ctx) {
  try {
    return await groups.getByAccount(ctx.account.uid);
  } catch (_) { return null; }
}

function resolveGroupMode(reqObj, group) {
  // MatchmakingStartReq has no group_mode field at all (proto field list:
  // map_ids/game_mode/difficulty/match_mode/...), so duo/squad can only
  // come from the lobby group record the client set via GroupChange.
  if (reqObj.group_mode != null) return Number(reqObj.group_mode);
  if (Number(reqObj.game_mode) !== 1) return 3;
  if (group && group.group_mode != null) return Number(group.group_mode);
  return 0;
}

async function handler(reqObj, ctx) {
  const group = await lobbyGroup(ctx);
  // Downloaded maps: the request's own available_maps wins; when the
  // client sent none, the lobby member record (GroupCreate/Accept/
  // ChangeAvailableMaps) is the last thing it told us.
  let availableMaps = matchmaker.sanitizeMapIds(reqObj.available_maps);
  if (!availableMaps.length && group && Array.isArray(group.members)) {
    const me = group.members.find((m) => Number(m.account_id) === Number(ctx.account.uid));
    if (me) availableMaps = matchmaker.sanitizeMapIds(me.available_maps);
  }
  // Normalise before enqueue AND reply: Training with empty/stale
  // map_ids must search (and be answered) as map 7 / match_mode 5,
  // not default map 1 (see matchmaker.normalizeMode).
  roommaps.rememberDownloaded(ctx.account, availableMaps);
  const mode = matchmaker.normalizeMode({
    map_ids: matchmaker.sanitizeMapIds(reqObj.map_ids),
    available_maps: availableMaps,
    game_mode: reqObj.game_mode || 1,
    match_mode: reqObj.match_mode || 1,
    difficulty: reqObj.difficulty || 0,
    // Solo queue used to hardcode group_mode 0 even for CS/TDM, so the
    // token disagreed with the suss. Keep the client's mode; non-BR
    // defaults to squad (3), BR solo stays 0.
    // defaults:true decode hides absence as 0; when the client did not
    // send group_mode, keep the lobby group's duo/squad choice.
    group_mode: resolveGroupMode(reqObj, group),
    // Match host the client can actually reach (see matchmaker header).
    host: ctx.localAddress || ''
  });
  // Awaited so the START_NTF reply cannot overtake the queue write
  // (a fast cancel would hdel nothing, then the hset resurrects it).
  await matchmaker.enqueue(ctx.account, ctx.gateway, mode);
  ctx.logger.info(
    `[tcp] MatchmakingStart uid=${ctx.account.uid} game_mode=${mode.game_mode} maps=[${mode.map_ids.join(',')}] ` +
    `available=[${mode.available_maps.join(',')}] match_mode=${mode.match_mode} ` +
    petLogFields(ctx.account) + ' -> START_NTF'
  );
  const rankedLan = matchmaker.isBRRankedLan(mode);
  if (rankedLan) {
    // BR Ranked: host lokal/LAN server bawaan, online maupun
    // offline; probe internet latar, antrean tidak menunggunya.
    try {
      const sc = require('../../utils/socialCloud');
      ctx.logger.info(sc.rankedNetLog(ctx.account.uid));
      sc.probeInternetSoon(ctx.account);
    } catch (_) { /* log/probe tidak memblokir antrean */ }
  }
  const choice = Number(mode.game_mode) === 1
    ? matchmaker.resolveBermudaChoice(mode) : null;
  return {
    map_ids: rankedLan && choice ? [choice.final] : mode.map_ids,
    game_mode: mode.game_mode,
    difficulty: rankedLan ? 0 : mode.difficulty,
    match_mode: mode.match_mode,
    // Training forms on the next tick; don't tell the client to expect
    // a 15s search it would cancel out of.
    avg_wait_time_sec: matchmaker.isTrainingMode(mode) ? 0
      : (matchmaker.isBRRankedLan(mode) ? matchmaker.BR_RANKED_AVG_WAIT_SEC : 15)
  };
}

module.exports = {
  protocol: EProtocol.MATCHMAKING,     // 3
  subcmd: EMatchmaking.START,          // 1
  reqType: 'MatchmakingStartReq',
  resType: 'MatchmakingStartNtf',
  resCmd: EMatchmaking.START_NTF,      // reply routed as cmd 11
  handler
};

'use strict';

/**
 * GAMEOPENINGINFO: the mode-select catalogue exposed to the 1.70 client.
 *
 * The important contract is that each entry keeps its own map_id/game_mode/
 * match_mode.  Ranked BR is match_mode 2; normal BR and CS are match_mode 1.
 * Training keeps game_mode 23 (map_id 7).
 *
 * Overlay (mode audit 18 Dec 2026): Lone Wolf is fully implemented in
 * libmatchserver.so but was never advertised here — setupMatch (0x51bb20)
 * sets the LoneWolf flag (Match+0x422) exactly for map_id 11 + game_mode 43
 * (EGAMEMODE_FightClub), run() dispatches advanceLoneWolf/startLoneWolf-
 * Lifecycle, and the generic non-BR prepare path spawns the fallback bot
 * for a solo player when MATCH_CS_BOT=1 (already set by the patcher dex).
 * The matchmaker/room paths pass map/mode through with no whitelist, so
 * advertising the entry is the only missing piece. Kill switch:
 * FF22_LONEWOLF=0 restores the original 4-entry catalogue.
 */
const config = require('../../../config/default');
const { EProtocol, EMatchmaking } = require('../protocol');

function resolveMainBaseUrl(ctx) {
  if (config.protocol && config.protocol.serverUrl) {
    return String(config.protocol.serverUrl).replace(/\/+$/, '');
  }
  const host =
    (config.protocol && config.protocol.publicHost) ||
    (ctx && ctx.localAddress) ||
    '127.0.0.1';
  const mainPort = (config.ports && config.ports.main) || 3002;
  return `http://${host}:${mainPort}`;
}

const OPEN = (map_id, game_mode, match_mode, sort_id, tips, visualMapUrl, matchModeImageUrl = visualMapUrl, limit = '1;2;4', isNew = false) => ({
  map_id,
  game_mode,
  match_mode,
  sort_id,
  start_time: '00:00',
  end_time: '23:59',
  is_new: isNew,
  is_live_open: true,
  config_start_time: '2020-01-01 00:00:00',
  config_end_time: '2035-12-31 23:59:59',
  weekday: '1;2;3;4;5;6;7',
  tips,
  language: 'en',
  limited_count: 0,
  tag: 1,
  player_count_limit: limit,
  difficulty: '1',
  visual_map: visualMapUrl,
  match_mode_image: matchModeImageUrl
});

function buildOpenModes(baseUrl) {
  // Use new paths when replacing the card artwork so clients fetch fresh images.
  // All three mode posters ship at the same 316x326 size, so card squeeze is
  // purely the client grid dividing its fixed width by the entry count (6
  // cards vs the original 4). The server cannot resize client cells; what it
  // controls is order, label length and artwork. So: main modes first and
  // Training last (the cards most likely to be clipped are the least
  // important), tips kept to <=9 chars so labels fit narrow cards, no two
  // neighbouring cards share artwork (only 3 clean posters exist in server
  // assets; the royale_* ads have baked promo text), and the two added
  // modes carry is_new so they are recognisable at a glance.
  const rankPoster = `${baseUrl}/assets/br_ranked_mode_v2.jpg`;
  const brPoster = `${baseUrl}/assets/br_mode_v2.jpg`;
  const csPoster = `${baseUrl}/assets/cs_mode_v2.jpg`;
  const trainingPoster = `${baseUrl}/assets/br_mode.jpg`;
  const modes = [
    // BR-Ranked (Bermuda, match_mode 2 -> UIGameModeRankItemController).
    // visual_map MUST remain non-empty because SetMapModeUI checks
    // string.IsNullOrEmpty(visualMapUrl) before loading match_mode_image.
    OPEN(1, 1, 2, 0, 'BR-Ranked', rankPoster, rankPoster, '1;2;4'),

    // Normal Battle Royale (Bermuda only, match_mode 1 -> UIGameModeClassicItemController).
    OPEN(1, 1, 1, 0, 'BR', brPoster, brPoster, '1;2;4')
  ];
  if (!/^(0|false|no|off)$/i.test(String(process.env.FF22_CSRANKED || ''))) {
    // CS Ranked (map 1, game_mode 15, match_mode 6): settlement already
    // treats match_mode 6 as the ranked CS pool (db/repo/sqlite.js,
    // tcp/matchstats.js isRank, db/profile.js TC stats filter) and the
    // login desc ships cs_ranking_res, but no catalogue entry offered it.
    // Same duplicate-game_mode pattern as BR ranked/classic (match_mode
    // distinguishes). Kill switch: FF22_CSRANKED=0.
    modes.push(OPEN(1, 15, 6, 0, 'CS-Ranked', csPoster, csPoster, '1;2;4', true));
  }
  // Normal Clash Squad (Bermuda, match_mode 1).
  modes.push(OPEN(1, 15, 1, 0, 'CS', csPoster, csPoster, '1;2;4'));
  if (!/^(0|false|no|off)$/i.test(String(process.env.FF22_LONEWOLF || ''))) {
    // Lone Wolf 1v1 (map 11, game_mode 43 FightClub, normal match_mode 1).
    // player_count_limit '1': solo queue; the matchmaker forms the match
    // after MM_TIMEOUT_MS and the match server fills the other side with
    // the fallback bot when MATCH_CS_BOT=1. Poster reuses the ranked card
    // (no Lone Wolf artwork ships in server assets; a third copy of the CS
    // poster made three cards indistinguishable, and visual_map must stay
    // non-empty per the SetMapModeUI check above).
    modes.push(OPEN(11, 43, 1, 0, 'Lone Wolf', rankPoster, rankPoster, '1', true));
  }
  // Standalone Training Ground, last: least important if the grid clips.
  modes.push(OPEN(7, 23, 5, 0, 'Training', trainingPoster, trainingPoster, '1;2;4'));
  // Contiguous sort_id in display order, whatever the kill switches left.
  modes.forEach((m, i) => { m.sort_id = i; });
  return modes;
}

function handler(reqObj, ctx) {
  const baseUrl = resolveMainBaseUrl(ctx);
  const modes = buildOpenModes(baseUrl);
  ctx.logger.info(
    `[tcp] GameOpeningInfo region="${reqObj.region || ''}" lang="${reqObj.language || ''}" ` +
    `-> ${modes.length} open mode(s) assets=${baseUrl}/assets`
  );
  return {
    opening_info_list: { gameOpeningInfos: modes },
    timezone_offset_secs: -new Date().getTimezoneOffset() * 60
  };
}

module.exports = {
  protocol: EProtocol.MATCHMAKING,
  subcmd: EMatchmaking.GAMEOPENINGINFO,
  reqType: 'GameOpeningInfoReq',
  resType: 'GameOpeningInfoRes',
  handler
};

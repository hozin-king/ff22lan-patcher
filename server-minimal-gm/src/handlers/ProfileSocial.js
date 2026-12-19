'use strict';

/**
 * Profile & Social endpoints:
 * - GetPlayerBriefInfo (0xa7): AccountIDReq -> AccountBriefInfo
 * - GetHeroicInfo (0xa8): AccountIDReq -> CSGetHeroicInfoRes
 * - GetBattleTag (0xa9): AccountIDReq -> CSGetBattleTagRes
 * - UpdateSocialBasicInfo (0x171): CSUpdateSocialBasicInfoReq -> CSSocialBasicInfoRes
 * - GetPlayerTCStats (0x134): CSGetPlayerTCStatsReq -> CSGetPlayerTCStatsRes
 * - GetCSRankMasterLevel (0x136): CSSeasonIDReq -> CSGetCSRankMasterLevelRes
 * - GetRankMasterLevel (0x137): CSSeasonIDReq -> CSGetRankMasterLevelRes
 */

const { getRepo } = require('../db/repo');
const { ensureAccountRankSeason, normalizeAccountRank } = require('../db/rank');
const { aggregateTCStats } = require('../db/profile');
const { requireAccount, buildAccountInfoBasic, buildSocialInfo } = require('./_shared');

async function resolveTargetAccount(reqObj, account) {
  const targetId = Number(reqObj && reqObj.account_id) || Number(account.uid);
  if (targetId === Number(account.uid)) return account;
  // Cek akun kawan harus akun kawan itu; target tidak ada di host
  // dijawab kosong, bukan profil pemanggil menyamar jadi kawan.
  return await getRepo().getById(targetId).catch(() => null);
}

async function handleGetPlayerBriefInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const acc = await resolveTargetAccount(reqObj, account);
  if (!acc) {
    ctx.logger.warn(`[social] cek-profil uid=${account.uid} -> ${Number(reqObj.account_id) || 0} tidak ada di host`);
    return {};
  }
  ctx.logger.info(`[social] cek-profil uid=${account.uid} -> ${acc.uid} (${acc.nickname || ''})`);
  return {
    basic_info: buildAccountInfoBasic(acc),
    social_info: buildSocialInfo(acc)
  };
}

async function handleGetHeroicInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const acc = await resolveTargetAccount(reqObj, account);
  if (!acc) return {};
  const season = ensureAccountRankSeason(acc).season;
  const nr = normalizeAccountRank(acc);
  const brSet = new Set();

  if (Array.isArray(acc.heroic_seasons_counted)) {
    for (const key of acc.heroic_seasons_counted) {
      const m = /^(\d{4})-(\d{2})(?:#(\d+))?$/.exec(String(key || ''));
      if (m) {
        const year = Number(m[1]);
        const month = Number(m[2]);
        const sId = m[3] ? Number(m[3]) : Math.max(1, 7 + (year - 2026) * 12 + (month - 12));
        brSet.add(sId);
      } else if (/^\d+$/.test(String(key))) {
        brSet.add(Number(key));
      }
    }
  }
  if (nr.maxRank >= 19) {
    brSet.add(season.seasonId);
  }
  const csSet = new Set();
  if (Array.isArray(acc.cs_heroic_seasons_counted)) {
    for (const key of acc.cs_heroic_seasons_counted) {
      const m = /^(\d{4})-(\d{2})(?:#(\d+))?$/.exec(String(key || ''));
      if (m) {
        csSet.add(m[3] ? Number(m[3]) : Math.max(1, 7 + (Number(m[1]) - 2026) * 12 + (Number(m[2]) - 12)));
      } else if (/^\d+$/.test(String(key))) {
        csSet.add(Number(key));
      }
    }
  }
  const csPoints = Math.max(Number(acc.cs_ranking_points) || 0,
    Number(acc.ranking_points) || 0);
  if (Math.max(Number(acc.cs_max_rank) || 0, Number(acc.cs_rank) || 0) >= 19
      || csPoints >= 3200) {
    csSet.add(season.seasonId);
  }

  return {
    br_reached_season: [...brSet].sort((a, b) => a - b),
    cs_reached_season: [...csSet].sort((a, b) => a - b)
  };
}

async function handleGetBattleTag(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const acc = await resolveTargetAccount(reqObj, account);
  if (!acc) return {};
  const social = buildSocialInfo(acc);
  const battleTags = Array.isArray(social.battle_tag) ? social.battle_tag : [];
  const battleCounts = Array.isArray(social.battle_tag_count) ? social.battle_tag_count : [];

  const counts = [];
  for (let i = 0; i < battleTags.length; i++) {
    const tagId = Number(battleTags[i]) || 0;
    if (!tagId) continue;
    counts.push({
      tag_id: tagId,
      count: Math.max(1, Number(battleCounts[i]) || 1)
    });
  }

  return {
    battle_tag_counts: counts,
    show_tag_ids: battleTags
  };
}

async function handleUpdateSocialBasicInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};

  const prev = (account.social_info && typeof account.social_info === 'object') ? account.social_info : {};
  const next = Object.assign({}, prev);

  if (reqObj && reqObj.gender != null) next.gender = Number(reqObj.gender) || 0;
  if (reqObj && reqObj.language != null) next.language = Number(reqObj.language) || 0;
  if (reqObj && reqObj.time_online != null) next.time_online = Number(reqObj.time_online) || 0;
  if (reqObj && reqObj.time_active != null) next.time_active = Number(reqObj.time_active) || 0;
  if (reqObj && Array.isArray(reqObj.battle_tag)) {
    next.battle_tag = reqObj.battle_tag.map(Number).filter(Boolean).slice(0, 5);
    next.battle_tag_count = next.battle_tag.map(() => 1);
  }
  if (reqObj && Array.isArray(reqObj.social_tag)) {
    next.social_tag = reqObj.social_tag.map(Number).filter(Boolean).slice(0, 5);
  }
  if (reqObj && reqObj.mode_prefer != null) next.mode_prefer = Number(reqObj.mode_prefer) || 0;
  if (reqObj && typeof reqObj.signature === 'string') {
    next.signature = reqObj.signature.slice(0, 120);
  }
  if (reqObj && reqObj.rank_show != null) next.rank_show = Number(reqObj.rank_show) || 0;

  account.social_info = next;
  if (typeof ctx.savePlayer === 'function') {
    await ctx.savePlayer();
  }

  const info = buildSocialInfo(account);
  ctx.logger.info(`[profile] UpdateSocialBasicInfo uid=${account.uid} lang=${info.language} sig="${info.signature}"`);
  return { info };
}

async function handleGetPlayerTCStats(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const targetId = Number(reqObj && reqObj.account_id) || Number(account.uid);
  const matchMode = Number(reqObj && reqObj.match_mode) || 0;
  if (targetId !== Number(account.uid)) {
    await getRepo().getById(targetId).catch(() => null);
  }
  const csStats = aggregateTCStats(targetId, matchMode);
  ctx.logger.info(
    `[profile] GetPlayerTCStats uid=${account.uid} target=${targetId} match_mode=${matchMode} games=${csStats.games_played}`
  );
  return { cs_stats: csStats };
}

function handleGetRankMasterLevel() {
  return { levels: [] };
}

module.exports = {
  endpoints: [
    { endpoint: 'GetPlayerBriefInfo', reqType: 'AccountIDReq', resType: 'AccountBriefInfo', handler: handleGetPlayerBriefInfo },
    { endpoint: 'GetHeroicInfo', reqType: 'AccountIDReq', resType: 'CSGetHeroicInfoRes', handler: handleGetHeroicInfo },
    { endpoint: 'GetBattleTag', reqType: 'AccountIDReq', resType: 'CSGetBattleTagRes', handler: handleGetBattleTag },
    { endpoint: 'UpdateSocialBasicInfo', reqType: 'CSUpdateSocialBasicInfoReq', resType: 'CSSocialBasicInfoRes', handler: handleUpdateSocialBasicInfo },
    { endpoint: 'GetPlayerTCStats', reqType: 'CSGetPlayerTCStatsReq', resType: 'CSGetPlayerTCStatsRes', handler: handleGetPlayerTCStats },
    { endpoint: 'GetCSRankMasterLevel', reqType: 'CSSeasonIDReq', resType: 'CSGetCSRankMasterLevelRes', handler: handleGetRankMasterLevel },
    { endpoint: 'GetRankMasterLevel', reqType: 'CSSeasonIDReq', resType: 'CSGetRankMasterLevelRes', handler: handleGetRankMasterLevel }
  ]
};

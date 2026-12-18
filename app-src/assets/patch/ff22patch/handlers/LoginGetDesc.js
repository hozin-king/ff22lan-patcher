/**
 * LoginGetDesc  (CSLoginDescReq -> LoginDescRes)  [public, LoginGet* handshake]
 *
 * Returns the login-description blob the client needs to finish loading into the
 * lobby (adverts, switches, activity/gacha/ranking/store configs, ...).
 *
 * Previously this shipped the pre-serialized protocol/LoginDescRes.bin verbatim
 * (~130 KB, generated from original_to_read/gen_logindescres.py). That gave no
 * control over events. It now returns an editable plain object from
 * _loginDescData.js — trimmed to one representative entry per repeated field —
 * and lets the router encode it against LoginDescRes. Add/remove entries in the
 * data module to control adverts, activities, gacha banners, store tabs, etc.
 */

'use strict';

const loginDesc = require('./_loginDescData');
const { serverUrl } = require('./_shared');
const { buildGachaDescResponse } = require('../luck_royale');
const { resolveRankSeason } = require('../db/rank');
const { buildCsRankingConfig } = require('./_csrank');
const { buildActivityDescResponse, getActiveDiscountWindow } = require('../events');

function localizeLoginDesc(raw, baseUrl) {
  if (!baseUrl) return raw;
  const poster = `${baseUrl}/assets/smokey_dev.jpg`;
  const news = `${baseUrl}/assets/smokey_news.jpg`;
  const out = { ...raw };

  if (out.advert_res && Array.isArray(out.advert_res.advert_items)) {
    out.advert_res = {
      ...out.advert_res,
      advert_items: out.advert_res.advert_items.map((item) => ({
        ...item,
        advertisment_url: (item && typeof item.advertisment_url === 'string' && item.advertisment_url.startsWith('/assets/'))
          ? `${baseUrl}${item.advertisment_url}`
          : news
      }))
    };
  }

  if (out.activity_res) {
    out.activity_res = {
      ...out.activity_res,
      entrance_list: Array.isArray(out.activity_res.entrance_list)
        ? out.activity_res.entrance_list.map((entry) => ({
            ...entry,
            cdn_url: poster
          }))
        : out.activity_res.entrance_list
    };
  }

  if (out.championship_basic_info_res) {
    const champs = out.championship_basic_info_res;
    out.championship_basic_info_res = {
      ...champs,
      ...(Array.isArray(champs.setting_infos)
        ? {
            setting_infos: champs.setting_infos.map((s) => ({
              ...s,
              ...(s.login_animation_resource ? { login_animation_resource: poster } : {}),
              ...(s.notice_cdn1 ? { notice_cdn1: poster } : {}),
              ...(s.notice_cdn2 ? { notice_cdn2: news } : {}),
              ...(s.notice_cdn3 ? { notice_cdn3: news } : {}),
              ...(s.background_resource ? { background_resource: poster } : {})
            }))
          }
        : {})
    };
  }

  return out;
}

function handler(reqObj, ctx) {
  const baseUrl = serverUrl(ctx);
  ctx.logger.info(`[login] LoginGetDesc -> LoginDescRes (local banners=${baseUrl || 'default'})`);
  const payload = localizeLoginDesc(loginDesc, baseUrl);
  payload.gacha_res = buildGachaDescResponse();
  payload.activity_res = buildActivityDescResponse(baseUrl);
  const rankSeason = resolveRankSeason();
  payload.ranking_res = {
    season_info: rankSeason.seasonInfo,
    awards: rankSeason.awards,
    top_awards_with_level: []
  };
  // Overlay (CS Ranked "season telah berakhir", 18 Dec 2026): cs_ranking_res
  // was left as the static _loginDescData blob (id 1, fixed 2024..2029 dates,
  // one placeholder award row, no starting_ranking_point) while ranking_res
  // rolled monthly. Ship the same rolling season for CS so the login desc,
  // GetCurOrRecentCSRankingConfig and the player info all agree and the
  // season window always covers now. See _csrank.js.
  payload.cs_ranking_res = buildCsRankingConfig();
  const win = getActiveDiscountWindow();
  if (win.mysteryShopOpen) {
    payload.mystery_expression_res = {
      mystery_shop_expressions: [
        {
          mystery_shop_id: 1,
          discount_cdn: `${baseUrl || 'http://192.168.1.2:3002'}/assets/smokey_news.jpg`,
          shop_enter_icon: '',
          web_link: '',
          web_link_cdn: '',
          start_timestamp: rankSeason.seasonInfo.open_time,
          end_timestamp: rankSeason.seasonInfo.end_time,
          language: 'default',
          mab_switch: true,
          sort_id: 1,
          table_sprite: '',
          table_name: 'MYSTERY SHOP',
          select_line: '',
          theme_change: 0
        }
      ]
    };
  }
  return payload;
}

module.exports = {
  endpoint: 'LoginGetDesc',
  reqType: 'CSLoginDescReq',
  resType: 'LoginDescRes',
  handler
};

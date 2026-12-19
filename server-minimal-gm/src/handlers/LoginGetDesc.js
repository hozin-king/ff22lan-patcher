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
const { buildActivityDescResponse, getActiveDiscountWindow } = require('../events');
const { logEvent } = require('../utils/eventLog');
const { buildCsRankingConfig } = require('./_csrank');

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

// OVERLAY v2.34 full offline: setiap URL http(s) eksternal yang tersisa
// di payload login-desc (cdn gambar, web_link, share, universal link)
// dialihkan ke aset/portal lokal server ini supaya klien tidak
// menunggu timeout internet saat data mati. version.js/download
// resource TIDAK lewat sini dan tidak diubah (tetap asli saat online).
function localizeExternalUrls(value, baseUrl) {
  const local = baseUrl || 'http://127.0.0.1:3002';
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value) && !value.startsWith(local)) {
      return /\.(jpe?g|png|gif|webp)(\?|$)/i.test(value)
        ? `${local}/assets/smokey_news.jpg`
        : `${local}/events/unlock-all`;
    }
    // URL yang sudah lokal (aset gambar/portal server ini) wajib utuh:
    // regex lama mengganti SEMUA URL termasuk gambar lokal menjadi
    // portal HTML unlock-all, sehingga klien memuat HTML sebagai
    // gambar lobby (audit 19 Des: 28 portal, 1 gambar tersisa).
    // Hanya URL eksternal di dalam teks yang dialihkan.
    return value.replace(/https?:\/\/[^\s"']+/gi, (url) =>
      url.startsWith(local) ? url : `${local}/events/unlock-all`);
  }
  if (Array.isArray(value)) return value.map((v) => localizeExternalUrls(v, local));
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = localizeExternalUrls(value[k], local);
    return out;
  }
  return value;
}

function handler(reqObj, ctx) {
  const baseUrl = serverUrl(ctx);
  ctx.logger.info(`[login] LoginGetDesc -> LoginDescRes (local banners=${baseUrl || 'default'})`);
  logEvent('lobby', 'login-desc', { uid: ctx.account && ctx.account.uid });
  const payload = localizeLoginDesc(loginDesc, baseUrl);
  payload.gacha_res = buildGachaDescResponse();
  payload.activity_res = buildActivityDescResponse(baseUrl);
  const rankSeason = resolveRankSeason();
  payload.ranking_res = {
    season_info: rankSeason.seasonInfo,
    awards: rankSeason.awards,
    top_awards_with_level: []
  };
  // CS Ranked memakai jam season yang sama; tanpa ini cs_ranking_res
  // statis lama membuat profil CS tampil Bronze season -1.
  payload.cs_ranking_res = buildCsRankingConfig();
  const win = getActiveDiscountWindow();
  const localized = localizeExternalUrls(payload, baseUrl);
  Object.keys(payload).forEach((k) => delete payload[k]);
  Object.assign(payload, localized);
  if (win.mysteryShopOpen) {
    payload.mystery_expression_res = {
      mystery_shop_expressions: [
        {
          mystery_shop_id: 1,
          discount_cdn: `${baseUrl || 'http://127.0.0.1:3002'}/assets/smokey_news.jpg`,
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

/**
 * LoginGetSplash  (CSAnnouncementReq -> LoginSplashRes)  [public handshake]
 *
 * Ported from ported_6.js (handleLoginGetSplash). reference: login_get_splash @
 * htpp.py:2531 -> build_login_splash_protobuf @ htpp.py:2423. Returns a single
 * announcement, a single splash banner and a few activity-info entries.
 */

'use strict';

const { nowSecs, serverUrl } = require('./_shared');
const { buildActivityInfoResponse } = require('../events');
const { logEvent } = require('../utils/eventLog');

function handleLoginGetSplash(reqObj, ctx) {
  const t = nowSecs();
  const baseUrl = serverUrl(ctx) || 'http://127.0.0.1:3002';
  const posterUrl = `${baseUrl}/assets/smokey_dev.jpg`;
  const newsUrl = `${baseUrl}/assets/smokey_news.jpg`;
  const lobbyBannerUrl = `${baseUrl}/assets/smokey_lobby.jpg`;
  const uidQuery = ctx && ctx.account && (ctx.account.uid || ctx.account.account_id)
    ? `?uid=${Number(ctx.account.uid || ctx.account.account_id)}`
    : '';
  const vbadgeRedeemUrl = `${baseUrl}/events/redeem${uidQuery}`;
  const unlockAllRedeemUrl = `${baseUrl}/events/unlock-all${uidQuery}`;
  // OVERLAY v2.34 full offline: tautan splash lokal, klien tidak
  // menunggu jaringan internet untuk banner/announcement.
  const youtubeUrl = unlockAllRedeemUrl;
  ctx.logger.info(`[ported_6] LoginGetSplash poster=${posterUrl} news=${newsUrl}`);
  logEvent('login', 'splash', { uid: ctx.account && ctx.account.uid });
  return {
    accouncement_res: {
      announcements: [
        {
          language: 'en',
          order_in_this_language: 0,
          title: 'UNLOCK EVERYTHING EVENT',
          image_url: newsUrl,
          fb_page_id: '',
          image_url_for_lobby: lobbyBannerUrl,
          link_url: unlockAllRedeemUrl,
          desc: 'Enter your secret Unlock-All Code in the Redeem Portal to unlock EVERY character, outfit bundle, emote, weapon skin, pet & collection item!',
          start_time: t - 86400 * 30,
          end_time: t + 86400 * 365,
          region: 'ME',
          id: 3,
          use_embedded_browser: true,
          gos_pos: 1
        },
        {
          language: 'en',
          order_in_this_language: 1,
          title: 'V-BADGE CODE EVENT',
          image_url: newsUrl,
          fb_page_id: '',
          image_url_for_lobby: lobbyBannerUrl,
          link_url: vbadgeRedeemUrl,
          desc: 'Enter your secret Creator Code in the Redeem Portal to unlock the Verified V-Badge + 500 Diamonds + LOL Emote!',
          start_time: t - 86400 * 30,
          end_time: t + 86400 * 365,
          region: 'ME',
          id: 0,
          use_embedded_browser: true,
          gos_pos: 1
        },
        {
          language: 'en',
          order_in_this_language: 2,
          title: 'SMOKEY DEV WELCOMES YOU ALL',
          image_url: newsUrl,
          fb_page_id: '',
          image_url_for_lobby: lobbyBannerUrl,
          link_url: youtubeUrl,
          desc: 'SMOKEY DEV WELCOMES YOU ALL! Main offline dan mabar LAN bersama teman.',
          start_time: t - 86400 * 30,
          end_time: t + 86400 * 365,
          region: 'ME',
          id: 1,
          use_embedded_browser: true,
          gos_pos: 1
        },
        {
          language: 'en',
          order_in_this_language: 3,
          title: 'SMOKEY DEV YouTube Channel',
          image_url: newsUrl,
          fb_page_id: '',
          image_url_for_lobby: lobbyBannerUrl,
          link_url: youtubeUrl,
          desc: 'Mode offline lokal: lobby, social, dan BR Ranked tetap bisa dimainkan.',
          start_time: t - 86400 * 30,
          end_time: t + 86400 * 365,
          region: 'ME',
          id: 2,
          use_embedded_browser: true,
          gos_pos: 1
        }
      ]
    },
    splash_res: {
      splashBanners: [
        {
          region: 'ME',
          language: 'en',
          id: 1,
          name: 'SMOKEY DEV',
          sort_id: 1,
          start_time: t - 86400 * 30,
          end_time: t + 86400 * 365,
          image_url: posterUrl,
          gos_pos: 1,
          gos_url: youtubeUrl,
          use_embedded_browser: true,
          sub_go_pos: '',
          video_url: '',
          bg_img_url: posterUrl,
          type: 0,
          platform: 0,
          weight: 1,
          country_code: 'ME',
          using_version: 0,
          active_phone_quality: 0,
          id_last_num: ''
        }
      ]
    },
    activity_info_res: buildActivityInfoResponse(ctx && ctx.account)
  };
}

module.exports = {
  endpoint: 'LoginGetSplash',
  reqType: 'CSAnnouncementReq',
  resType: 'LoginSplashRes',
  handler: handleLoginGetSplash
};

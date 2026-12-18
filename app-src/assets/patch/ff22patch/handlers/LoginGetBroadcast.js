'use strict';

/**
 * LoginGetBroadcast overlay (CSScrollMarqueeReq -> LoginBroadcastRes).
 *
 * Root cause (device full log 18 Dec 2026): the lobby marquee the
 * client actually shows comes from THIS endpoint, not GetScrollMarquee
 * (which the client never called in that log). The stock handler had
 * no overlay, so it kept returning the single hard-coded line
 * "SMOKEY DEV WELCOMES YOU ALL" (97 B, en/ME) and none of the random
 * marquee lines / blinking colourful player name from
 * _dummy_activity.marqueeLines ever reached the lobby.
 *
 * This overlay reuses the GetScrollMarquee payload (liveops line +
 * marqueeLines: colourful-name welcome + rotating random lobby info,
 * emitted only in the requested language for the caller's region,
 * ID default) as scroll_res. broadcast_res keeps the stock
 * one-message shape; v2.20's triplicated languages + six mirrored
 * messages were immediately followed by the client's generic
 * network-busy popup in the device log despite HTTP 200.
 * When no account/dummy lines are available (pre-auth), a rotating
 * generic pool still replaces the stock line -- SMOKEY never returns.
 */

const getScrollMarquee = require('./GetScrollMarquee');

const FALLBACK_LINES = [
  'Selamat datang di FF22 LAN! Push rank BR-Ranked bareng squad lebih aman: satu rusher, satu support, satu sniper.',
  'Tips: mendarat di Peak atau Factory untuk loot cepat, tapi siap-siap rebutan senjata.',
  'Event harian aktif: selesaikan misi di tab Event untuk hadiah koin dan voucher.',
  'Clash Squad: beli armor dan helm dulu sebelum senjata mahal, ronde awal menentukan.',
  'Training Ground buka: latih aim dan gloo wall, portal merah masuk arena pertempuran.',
  'Luck Royale berganti berkala — cek toko untuk bundle dan skin senjata terbaru.',
  'Jangan lupa klaim hadiah login dan Elite Pass di lobby sebelum mulai match.',
  'Pet dan skill karakter bisa diganti di lobby; sesuaikan dengan gaya mainmu.'
];

async function handler(reqObj, ctx) {
  const context = ctx || {};
  const scroll = await getScrollMarquee.handler(reqObj || {}, context);
  let marquees = Array.isArray(scroll && scroll.scrollMarquees)
    ? scroll.scrollMarquees : [];

  // Unique contents in order (GetScrollMarquee emits id+en duplicates).
  const seen = new Set();
  const lines = [];
  for (const m of marquees) {
    const content = m && m.content;
    if (content && !seen.has(content)) {
      seen.add(content);
      lines.push(content);
    }
  }

  if (lines.length < 3) {
    // Pre-auth / dummy off: rotate the generic pool by 5-minute bucket
    // so consecutive logins still see changing random info.
    const bucket = Math.floor(Date.now() / 300000);
    const region = (context.account && context.account.region) || 'ID';
    const now = Math.floor(Date.now() / 1000);
    const extra = [];
    for (let i = 0; i < 3; i += 1) {
      extra.push(FALLBACK_LINES[(bucket + i) % FALLBACK_LINES.length]);
    }
    for (const content of extra) {
      if (!seen.has(content)) {
        seen.add(content);
        lines.push(content);
      }
    }
    const requested = String((reqObj && (reqObj.lang_name || reqObj.language)) || 'ind')
      .toLowerCase();
    const language = ['ind', 'id', 'en'].includes(requested) ? requested : 'ind';
    marquees = lines.map((content, i) => ({
      language,
      order_in_this_language: i + 1,
      content,
      start_time: now - 60,
      end_time: now + 86400 * 30,
      region,
      gos_pos: 0,
      gos_url: '',
      use_embedded_browser: false,
      sub_go_pos: '',
      country_code: region
    }));
  }

  const nowMs = Date.now();
  return {
    scroll_res: { scrollMarquees: marquees },
    broadcast_res: {
      broadcast_messages: lines.slice(0, 1).map((content, i) => ({
        nickname: i === 0 ? 'FF22 LAN' : 'System',
        navigation_type: 0,
        source: content,
        item_id: 0,
        time_stamp: nowMs - i * 1000,
        source_id: i + 1
      })),
      silence_show_switch: false
    }
  };
}

module.exports = {
  endpoint: 'LoginGetBroadcast',
  reqType: 'CSScrollMarqueeReq',
  resType: 'LoginBroadcastRes',
  handler,
  FALLBACK_LINES
};

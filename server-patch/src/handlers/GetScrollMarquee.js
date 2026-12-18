/**
 * GetScrollMarquee  (CSScrollMarqueeReq -> CSScrollMarqueeRes)
 *
 * Dynamically surfaces the active monthly Rank Season, Luck Royale lineup,
 * Weekend Booyah Boost, and Lucky Wheel / Mystery Shop event window.
 */

'use strict';

const { nowSecs } = require('./_shared');
const { resolveRankSeason } = require('../db/rank');
const { getActiveChests } = require('../luck_royale');
const { isWeekendBoost, getActiveDiscountWindow, resolveMonthlyEventTheme } = require('../events');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');

async function handler(reqObj, ctx) {
  // FF22_DUMMY: this lobby poll also materialises periodic dummy activity.
  if (dummy.enabled() && ctx.account) await activity.touch(ctx);
  const now = nowSecs();
  const season = resolveRankSeason();
  const theme = resolveMonthlyEventTheme();
  const discountWin = getActiveDiscountWindow();
  const chests = getActiveChests();
  const goldName = (chests[0] && chests[0].seasonName) || 'Breakdancer';
  const diaName = (chests[1] && chests[1].seasonName) || 'Arctic Blue';
  const weekendTxt = isWeekendBoost() ? ' | WEEKEND BOOST ACTIVE: 2x Coins/XP & Rank Shield!' : '';

  const text = `LAN LIVEOPS [${season.seasonName} · ${theme.name}] | Gold: ${goldName} | Diamond: ${diaName} | ${discountWin.label} LIVE! Check Events for Hard Diamond Trials!${weekendTxt}`;
  // Tanpa log per poll marquee: teksnya ada di res http.finish.

  // Emit only the language the client requested. v2.20 emitted every
  // line three times (ind/id/en, repeated order_in_this_language) and
  // the device log's next UI event was the generic network-busy popup
  // despite a fast HTTP 200. Keep the random/blink lines, but restore
  // the stock one-language shape. Indonesian aliases are preserved:
  // the device asks lang_name='ind', other paths may ask 'id'.
  const requested = String((reqObj && (reqObj.lang_name || reqObj.language)) || 'ind')
    .toLowerCase();
  const language = ['ind', 'id', 'en'].includes(requested) ? requested : 'ind';
  const region = (ctx.account && ctx.account.region) || 'ID';
  const lines = [text];
  if (dummy.enabled() && ctx.account) {
    lines.push(...activity.marqueeLines(ctx.account));
  }
  const scrollMarquees = lines.map((content, i) => ({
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
  return { scrollMarquees };
}

module.exports = {
  endpoint: 'GetScrollMarquee',
  reqType: 'CSScrollMarqueeReq',
  resType: 'CSScrollMarqueeRes',
  handler
};

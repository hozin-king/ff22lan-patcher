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

  // The client filters marquee rows by language (and region): the old
  // payload shipped the liveops line as en/BR and the dummy lines as
  // id/<account region>, so an Indonesian client in another region saw
  // neither set reliably. The device client asks lang_name='ind'
  // (LoginGetBroadcast req, 18 Dec 2026) while other paths use 'id';
  // emit every line in ind, id AND en, tagged with the caller's own
  // region (ID default, never the stock en/ME pair), so whichever
  // locale the client filters by is populated.
  const region = (ctx.account && ctx.account.region) || 'ID';
  const lines = [text];
  if (dummy.enabled() && ctx.account) {
    lines.push(...activity.marqueeLines(ctx.account));
  }
  const scrollMarquees = [];
  for (const language of ['ind', 'id', 'en']) {
    lines.forEach((content, i) => {
      scrollMarquees.push({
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
      });
    });
  }
  return { scrollMarquees };
}

module.exports = {
  endpoint: 'GetScrollMarquee',
  reqType: 'CSScrollMarqueeReq',
  resType: 'CSScrollMarqueeRes',
  handler
};

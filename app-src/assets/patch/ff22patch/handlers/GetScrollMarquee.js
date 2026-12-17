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
  ctx.logger.info(`[events] GetScrollMarquee -> "${text}"`);

  const scrollMarquees = [
      {
        language: 'en',
        order_in_this_language: 1,
        content: text,
        start_time: now - 60,
        end_time: now + 86400 * 30,
        region: 'BR',
        gos_pos: 0,
        gos_url: '',
        use_embedded_browser: false,
        sub_go_pos: '',
        country_code: 'BR'
      }
  ];
  // FF22_DUMMY: rotating lobby lines about the dummy population.
  if (dummy.enabled() && ctx.account) {
    activity.marqueeLines(ctx.account).forEach((content, i) => {
      scrollMarquees.push({
        language: 'id',
        order_in_this_language: 2 + i,
        content,
        start_time: now - 60,
        end_time: now + 86400,
        region: ctx.account.region || 'BR',
        gos_pos: 0,
        gos_url: '',
        use_embedded_browser: false,
        sub_go_pos: '',
        country_code: ctx.account.region || 'BR'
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

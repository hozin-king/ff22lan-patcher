/**
 * GetPlayerPersonalShow  (AccountIDReq -> AccountPersonalShowInfo)
 * reference: get_player_personal_show @ htpp.py:6402 /
 * build_player_personal_show_protobuf @ htpp.py:6267 — return the full public
 * profile of the target (or the caller, when account_id == 0).
 *
 * Ported verbatim from ported_0.js (handleGetPlayerPersonalShow).
 */

'use strict';

const { getRepo } = require('../db/repo');
const { requireAccount, buildAccountInfoBasic, buildSocialInfo } = require('./_shared');
const {
  normalizeAccountLoadout,
  petLogFields,
  selectedPetInfo,
  wirePetInfo
} = require('./_skillLoadout');
const dummy = require('./_dummy');
const rich = require('./_richtext');

async function handleGetPlayerPersonalShow(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};

  const targetId = reqObj.account_id || 0;
  let acc = targetId ? await getRepo().getById(targetId) : account;
  if (!acc && targetId && dummy.enabled()) {
    acc = dummy.dummyAccountById(targetId, account.region);
  }
  if (!acc) acc = account;

  const res = {
    basic_info: buildAccountInfoBasic(acc),
    ranking_leaderboard_pos: -1,
    news: [],
    history_ep_info: [],
    social_info: rich.decorateSocialInfo(buildSocialInfo(acc), acc),
    diamond_cost_res: { diamond_cost: 800 }
  };

  for (let eventId = 20; eventId >= 1; eventId--) {
    res.history_ep_info.push({
        ep_event_id: eventId,
        owned_pass: true,
        ep_badge: 1001000000 + eventId,
        badge_cnt: 999
      });
  }

  const prof = normalizeAccountLoadout(acc);
  if (prof) {
    res.profile_info = {
      avatar_id: prof.avatar_id || 0,
      unlocked_level: prof.unlocked_level || 1,
      skin_color: prof.skin_color || 5,
      is_selected: true,
      clothes: Array.isArray(prof.clothes) ? prof.clothes : [],
      equiped_skills: Array.isArray(prof.equiped_skills) ? prof.equiped_skills : []
    };
  }

  // AccountPersonalShowInfo.pet_info (field 8) was never filled, so the
  // profile/show card rendered no pet even for a selected one.
  const pet = selectedPetInfo(acc);
  res.pet_info = wirePetInfo(pet) || {
    id: 0, name: '', level: 0, exp: 0, is_selected: false,
    skin_id: 0, skin_id_proto: 0, actions: [], skills: [],
    selected_skill_id: 0
  };
  ctx.logger.info(
    `[pet] GetPlayerPersonalShow uid=${account.uid} target=${acc.uid} `
    + petLogFields(acc)
  );

  const clan = acc.clan || {};
  if (clan.id) {
    res.clan_basic_info = {
      clan_id: clan.id,
      clan_name: clan.name || '',
      captain_id: clan.captain_id || acc.uid || 0,
      clan_level: clan.level || 1,
      capacity: clan.capacity || 50,
      member_num: Array.isArray(clan.members) ? clan.members.length : 1,
      honor_point: clan.honor_point || clan.points || 0
    };
  }

  return res;
}

module.exports = {
  endpoint: 'GetPlayerPersonalShow',
  reqType: 'AccountIDReq',
  resType: 'AccountPersonalShowInfo',
  handler: handleGetPlayerPersonalShow
};

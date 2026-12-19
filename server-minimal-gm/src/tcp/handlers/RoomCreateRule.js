'use strict';

// ROOM / ROOM_CREATE_RULE (subcmd 32). The client sends this with an EMPTY body when the room
// center / room list opens (COW::UIModelCustomRoom::RequestRoomCreateRules). The response's two
// lists set IsRoomCreateRulesInited + IsRoomCreateRuleDropInited, which gate
// UIRoomListController::OnBtnRoomCreate — WITHOUT this reply the Create button does nothing for
// Normal(room_type=1) / League(room_type=2) modes (Pet Rumble tab5 / Pet Mania tab3 bypass the
// gate with client-baked rules, which is why only those worked). See docs/custom-room-design.md.
//
// The create dialog is FULLY server-driven: the mode list (GetModeIDListByRoomType), the map
// grid (GetMapIDListByGameModeAndRoomType), members/spectators and the group toggles are ALL
// built from this response — the client has no independent whitelist. So any self-consistent
// ids populate the dialog; real ids only matter for correct on-screen NAMES. We advertise Clash
// Squad: game_mode 15 (the client's squad-first CS mode) on map_id 1 (Bermuda) — the ONLY map
// our match implementation runs CS on. mapConfigId = map_id*1000 + game_mode = 1015.
const { EProtocol, ECustomRoom } = require('../protocol');
const roommaps = require('../_roommaps');

const CS_MAP = 1;          // Bermuda — the CS map our match server runs; mapConfigId 1015
const CS_MODE = 15;        // game_mode 15: client special-cases this as squad-first (Clash Squad)
// Overlay (mode audit 18 Dec 2026): Lone Wolf — libmatchserver setupMatch
// (0x51bb20) flags map_id 11 + game_mode 43 (EGAMEMODE_FightClub) as
// LoneWolf (Match+0x422) with its own lifecycle (advanceLoneWolf /
// startLoneWolfFight / loneWolfSpawn, MATCH_LONEWOLF_A/B spawn env), and
// rooms.js/RoomStart pass map_id/game_mode through unfiltered, so a create
// rule is the only missing piece. mapConfigId = 11043. Kill switch:
// FF22_LONEWOLF=0 restores the CS-only rule list.
const LW_MAP = 11;
const LW_MODE = 43;
const GROUP_SOLO = 0;
const GROUP_SQUAD = 3;     // group_mode: 0 Solo, 1 Duo, 3 Squad/Quad, 5 Hexa
const loneWolfEnabled = () => !/^(0|false|no|off)$/i.test(String(process.env.FF22_LONEWOLF || ''));
// Extra create modes (BR/TDM/Training): mapConfigIds 1001/1024/7023 exist
// in gamemode_and_map_config and the match/room paths pass map+mode
// through unfiltered (Training map7/mode23 is in the mode catalogue,
// TDM/deathmatch exists match-side). Advertising them here also puts
// their game_modes into the client's room-list filter for the
// Casual/League tabs, so dummy + player rooms of these modes list there.
// Kill switch: FF22_ROOM_MODES=0 restores the CS(+LW) rule list.
const extraModesEnabled = () => !/^(0|false|no|off)$/i.test(String(process.env.FF22_ROOM_MODES || ''));
const BR_MODE = 1;
const TDM_MODE = 24;
const TRAINING_MAP = 7;
const TRAINING_MODE = 23;
const ROOM_TYPE_CASUAL = 1;
const ROOM_TYPE_LEAGUE = 2;

// One CS create rule for the given room_type (Normal / League). members[0] is the default; we
// offer 4v4 down to 1v1 (total counts) so the host can pick a team size.
function csRule(roomType) {
  return {
    map_id: CS_MAP,
    game_mode: CS_MODE,
    group_mode: GROUP_SQUAD,
    members: [8, 6, 4, 2],
    spectators: [2, 1, 0], // [0] is the default: 2, so Spectate works out of the box
    room_type: roomType,
    min_member_cnt: 2,
    enable_voice_chat: true
  };
}

// One Lone Wolf create rule: 1v1 default, 2v2 offered (members are total
// counts; the match server balances the two factions generically and a
// solo start gets the fallback bot when MATCH_CS_BOT=1). The Fight Club
// round-count setting (room_setting2 bits 6-7) is decoded by
// roomsettings.js and forwarded by RoomStart.js for game_mode 43.
function lwRule(roomType) {
  return {
    map_id: LW_MAP,
    game_mode: LW_MODE,
    group_mode: GROUP_SOLO,
    members: [2, 4],
    spectators: [2, 1, 0], // [0] is the default: 2, so Spectate works out of the box
    room_type: roomType,
    min_member_cnt: 2,
    enable_voice_chat: true
  };
}

function extraRule(roomType, mapId, gameMode, members) {
  return {
    map_id: mapId,
    game_mode: gameMode,
    group_mode: GROUP_SQUAD,
    members,
    spectators: [2, 1, 0],
    room_type: roomType,
    min_member_cnt: 2,
    enable_voice_chat: true
  };
}

// A minimal CS drop/preset so IsRoomCreateRuleDropInited flips and the CS settings panel has a
// baseline. drop_type=1 routes it into the client's CS drop list. loc_key/describe_key are the
// preset's localization keys (label only — a wrong key mislabels the preset, it doesn't block).
function csDrop(id, roomType) {
  const obj = {
    id,
    room_type: roomType,
    drop_type: 1,
    loc_key: 'RoomCreateDrop_CS',
    describe_key: 'RoomCreateDropDesc_CS',
    unlimited_ammo_switch: 0,
    air_drop_switch: 0,
    loadout_switch: 1,
    car_drop_switch: 0,
    air_ship_switch: 0,
    ban_gun_skin_attr: 0,
    hide_enemy_fashion: 0,
    friendly_fire: 0,
    hide_hud: 0,
    revival: 0
  };

  if (roomType == ROOM_TYPE_CASUAL) {
    obj.loc_key = "CASUAL"
    obj.describe_key = "The casual ruleset for matches."
  }

  return obj
}

async function handler(reqObj, ctx) {
  const rules = [csRule(ROOM_TYPE_CASUAL), csRule(ROOM_TYPE_LEAGUE)];
  if (loneWolfEnabled()) rules.push(lwRule(ROOM_TYPE_CASUAL), lwRule(ROOM_TYPE_LEAGUE));
  if (extraModesEnabled()) {
    // Pilihan map BR room = pack yang SUDAH terunduh host ini
    // (available_maps laporan klien yang diingat di akun; lihat
    // _roommaps). Bermuda selalu ada; map lain (3/4/5/14/21) hanya
    // tampil bila terunduh — belum unduh tidak ditawarkan/dipaksa.
    // Belum pernah melapor -> Bermuda saja, tidak mengarang unduhan.
    const brChoices = roommaps.roomBrMapChoices(ctx && ctx.account);
    for (const t of [ROOM_TYPE_CASUAL, ROOM_TYPE_LEAGUE]) {
      for (const mapId of brChoices) {
        rules.push(extraRule(t, mapId, BR_MODE, [8, 12, 24, 48]));
      }
      rules.push(
        extraRule(t, CS_MAP, TDM_MODE, [8, 6, 4, 2]),
        extraRule(t, TRAINING_MAP, TRAINING_MODE, [8, 4, 2])
      );
    }
    if (ctx && ctx.logger) {
      ctx.logger.info('[tcp] RoomCreateRule BR choices=[' + brChoices.join(',') + ']');
    }
  }
  const res = {
    room_create_rules: rules,
    room_create_rule_drops: [csDrop(1, ROOM_TYPE_CASUAL)]
  };
  ctx.logger.info(`[tcp] RoomCreateRule uid=${ctx.account.uid} -> ${res.room_create_rules.length} rules / ${res.room_create_rule_drops.length} drops`);
  return res;
}

module.exports = {
  protocol: EProtocol.ROOM,               // 14
  subcmd: ECustomRoom.ROOM_CREATE_RULE,   // 32
  // proto.RoomCreateRuleRes (package `proto`, from gen_proto.py) has the AUTHORITATIVE tag
  // numbers — the DropDesc switch fields are DropPresetState enums at non-sequential tags
  // (6/8/10/11/12/13/14/15/16/17/18/19), so hand-numbering them collides a string onto an enum
  // tag and the client's protobuf-net throws Invalid wire-type. Always use the generated type.
  resType: 'proto.RoomCreateRuleRes',
  handler
};

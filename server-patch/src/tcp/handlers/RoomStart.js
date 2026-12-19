'use strict';

// ROOM / START (RoomStartReq{room_id}). The owner launches the match. START(11) is a client
// no-op reply, so we don't answer it — we push MATCHMAKINGSUSS_NTF(ROOM/16) = MatchmakingSussNtf
// to EACH member. The client's case-16 handler is byte-identical to the matchmaker path: it sets
// GameFacade.GameServer* from the suss and connects to server_addr with that member's
// prepare_token (LoadMPWaitingGame). We reuse the matchmaker's token/fleet/match-id helpers, so a
// room match is just a matchmaker match whose players come from the room instead of the queue.
//
// match_mode = 3 is REQUIRED (NOT 6): GameFacade::IsCustomRoom() == (GameServerMatchMode == 3), so
// 3 tags the match as a CUSTOM ROOM — it drives the custom-room result screen and the room-aware
// post-match return (the lobby re-queries ROOM/12 to re-enter the room) and keeps the match out of
// the ranked-CS stat pool. game_mode stays 15 (CS), so IsCSMode() + CS gameplay are unchanged.
const { EProtocol, ECustomRoom } = require('../protocol');
const rooms = require('../rooms');
const roomsettings = require('../roomsettings');
const csadvanced = require('../csadvanced');
const matchmaker = require('../matchmaker');
const fleet = require('../fleet');
const { getBus } = require('../../bus/instance');
const { getRepo } = require('../../db/repo');
const roomops = require('../_roomops');
const dummy = require('../../handlers/_dummy');
const { petLogFields } = require('../../handlers/_skillLoadout');
const { logEvent } = require('../../utils/eventLog');

const ROOM_MATCH_MODE = roomops.ROOM_MATCH_MODE; // 3 = CUSTOM ROOM (IsCustomRoom); NOT 6 (ranked CS)

async function handler(reqObj, ctx) {
  return rooms.runOp(ctx, async () => {
    // Dummy-owned room (joined as spectator, or the real owner left): a
    // dummy has no session to press START, so the first real member or
    // spectator who asks takes ownership and starts. Without this the
    // room could be entered but never played ("tidak bisa main/jalan").
    if (dummy.enabled()) {
      const peek = await rooms.get(reqObj.room_id);
      if (peek && dummy.isDummyPlayerId(peek.owner)
          && peek.members.some((m) => Number(m.account_id) === Number(ctx.account.uid))) {
        peek.owner = Number(ctx.account.uid);
        const bus0 = getBus();
        if (bus0) await bus0.hset('rooms', String(peek.id), JSON.stringify(peek));
        ctx.logger.info(`[dummy] room=${peek.id} ownership -> uid=${ctx.account.uid} (start)`);
      }
    }
    const { room } = await rooms.startMatch(ctx.account.uid, reqObj.room_id);
    const matchId = await matchmaker.nextMatchId();
    // Fleet: one shared instance. Static: per-member address below
    // (each member's own gateway host, mmhost) — the starter's host
    // for everybody sent guests to 127.0.0.1/relay (see matchmaker).
    const fleetAddr = fleet.pickServer();
    const serverAddr = fleetAddr || matchmaker.staticAddr(ctx.localAddress);
    // Remember the running match on the room record so a spectator who
    // enters mid-match can be handed off immediately (see _roomops).
    room.last_match_id = matchId;
    room.last_server_addr = serverAddr;
    try {
      const bus0 = getBus();
      if (bus0) await bus0.hset('rooms', String(room.id), JSON.stringify(room));
    } catch (e) { ctx.logger.warn(`[room] start record match=${matchId}: ${e.message}`); }

    // Decode the host's settings and hand them to the match server via Redis (match:<id>:settings),
    // so it applies the round count / HP / economy / shop / flags for THIS match. Best-effort: the
    // match keeps its const defaults when this is absent or a field is unset.
    //
    // Simple mode (room_setting/room_setting2 bitfields) always decodes — it carries HP, speed, jump,
    // the raw bitfields the client re-applies, and the round count / economy for non-advanced rooms.
    // When the room is ADVANCED (is_cs_advanced + a cs_advanced_setting blob), the blob OVERRIDES the
    // round count + per-round economy and additionally supplies the shop allow-list (+ host prices)
    // and the economy event bonuses. The blob is decoded once here so the Go side stays free of the
    // byte-layout / indexid->itemId translation.
    try {
      const s = roomsettings.decodeRoomSettings(room);
      const payload = { flags: s.flags };
      if (s.maxHP) payload.max_hp = s.maxHP;
      // Pass the RAW bitfields too: the match server echoes them into JoinMatchRes (cmd 100) so the
      // client applies its own client-side flags (UnlimitedAmmo/NoHud/NoAuxAim/NoSkill/FriendDmg/…).
      if (s.roomSetting) payload.room_setting = s.roomSetting;
      if (s.roomSetting2) payload.room_setting2 = s.roomSetting2;
      // Move-speed / jump-height multipliers -> PRI fields 50/52 (percent-encoded match-side).
      if (s.speedMul) payload.speed_mul = s.speedMul;
      if (s.jumpMul) payload.jump_mul = s.jumpMul;

      // Round count + economy come from simple mode by default; the advanced blob overrides them.
      // Overlay: Lone Wolf (game_mode 43) rounds come from the Fight Club
      // field (room_setting2 bits 6-7), not the CS roundNum field.
      let roundCount = Number(room.game_mode) === 43 && s.fightClubRoundCount
        ? s.fightClubRoundCount
        : s.roundCount;
      let economy = s.economyTable;
      let advNote = '';
      if (room.is_cs_advanced && room.cs_advanced_b64) {
        const adv = csadvanced.decodeAdvanced(Buffer.from(room.cs_advanced_b64, 'base64'));
        if (adv) {
          if (adv.roundCount) roundCount = adv.roundCount;
          if (adv.perRoundBase && adv.perRoundBase.length) economy = adv.perRoundBase;
          if (adv.shopItems && adv.shopItems.length) payload.shop_items = adv.shopItems;
          if (adv.events) payload.events = adv.events;
          advNote = ` adv[shop=${adv.shopItems.length} dropped=${adv.dropped.join('/') || 'none'}]`;
        }
      }
      if (roundCount) payload.round_count = roundCount;
      if (Array.isArray(economy)) payload.economy = economy;

      const bus = getBus();
      if (bus) await bus.setKey(`match:${matchId}:settings`, JSON.stringify(payload), 3600);
      ctx.logger.info(`[room] START settings match=${matchId} rounds=${roundCount || 'default'} hp=${s.maxHP || 'default'} speed=${s.speedMul || 'default'} jump=${s.jumpMul || 'default'} economy=${economy ? `[${economy.join(',')}]` : 'default'} rs=0x${(s.roomSetting || 0).toString(16)}/0x${(s.roomSetting2 || 0).toString(16)} flags=${Object.entries(s.flags).filter(([, v]) => v).map(([k]) => k).join(',') || 'none'}${advNote}`);
    } catch (e) {
      ctx.logger.warn(`[room] start settings write match=${matchId}: ${e.message}`);
    }

    let handedOff = 0; let dummySkipped = 0;
    for (const m of room.members) {
      if (!m.account_id) continue;
      if (dummy.enabled() && dummy.isDummyPlayerId(m.account_id)) { dummySkipped += 1; continue; }
      // Every member, host included, is reloaded from the repo: the
      // gateway cache (ctx.account) can lag a character/skill/pet switch
      // made over HTTP, and minting the host token from it carried the
      // previous loadout into the match.  Same rule as formMatch.
      let account = await getRepo().getById(m.account_id).catch(() => null);
      if (!account && m.account_id === Number(ctx.account.uid)) {
        account = ctx.account;
      }
      if (!account) {
        // Repo miss must not strand a seated player in the lobby while
        // everyone else launches: hand off from the room member record.
        account = matchmaker.accountFromSnapshot({
          ...m, uid: m.account_id, account_id: m.account_id,
          region: m.region || ctx.account.region,
          selected_items: {
            avatar_id: m.avatar_id || 0, skin_color: m.skin_color || 0,
            clothes: m.clothes || [], slots: m.slots || [],
            shows: m.shows || [], head_pic: m.head_pic || 0,
            banner_id: m.banner_id || 0
          }
        });
        ctx.logger.warn(`[room] start uid=${m.account_id} repo miss — handoff from room record`);
      }
      // Playing members AND spectators get the handoff (spectators carry
      // role=2 in their token; see _roomops.pushSuss). Dummy members have
      // no account/session — the match server fills their seats with bots.
      let memberAddr = serverAddr;
      if (!fleetAddr) {
        try {
          const bus1 = getBus();
          const stamped = bus1 ? await bus1.hget('mmhost', String(m.account_id)) : null;
          if (stamped) memberAddr = matchmaker.staticAddr(stamped);
        } catch (_) { /* starter address stands */ }
      }
      // Token handoff log (ids only): buildPrepareToken inside pushSuss
      // carries pet_id/pet_skin_id/pet_skill_id in the signed claims for
      // every mode; this proves which pet entered the custom/Lone Wolf
      // handoff without logging the token itself.
      ctx.logger.info(
        `[pet] handoff uid=${m.account_id} match=${matchId} `
        + `game_mode=${room.game_mode} ` + petLogFields(account)
      );
      roomops.pushSuss(account, room, matchId, memberAddr, m);
      handedOff += 1;
    }
    ctx.logger.info(`[room] START match=${matchId} room=${room.id} type=${room.room_type} mode=${room.game_mode} map=${room.map_id} -> ${serverAddr} handoff=${handedOff} dummySkipped=${dummySkipped}`);
    try { logEvent('battle', 'start', { match_id: matchId, room_id: room.id, room_type: room.room_type, game_mode: room.game_mode, map_id: room.map_id, handoff: handedOff, dummy_skipped: dummySkipped, enable_death_spectate: true }); } catch (_) {}
    return null; // START(11) reply is a client no-op; the suss(16) pushes drive the launch
  });
}

module.exports = {
  protocol: EProtocol.ROOM,        // 14
  subcmd: ECustomRoom.START,       // 11
  reqType: 'tcp.RoomStartReq',
  handler
};

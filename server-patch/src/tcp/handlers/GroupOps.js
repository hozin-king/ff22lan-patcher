'use strict';

/**
 * EProtocol.GROUP (5) handlers.
 *
 * Exports an array of route descriptors picked up by src/tcp/router.js.
 */

const { EProtocol, EGroup, EGroupErr, EGroupLeaveReason, EMatchmaking } = require('../protocol');
const groups = require('../groups');
const roommaps = require('../_roommaps');
const matchmaker = require('../matchmaker');
const { stopGroupMatchmaking, stopIfQueueEmpty } = require('../_stopMatchmaking');
const { getRepo } = require('../../db/repo');
const { getBus } = require('../../bus/instance');
const socialCloud = require('../../utils/socialCloud');

// Lobby jarak jauh via social cloud (presence/undangan/roster).
// Kegagalan cloud tidak pernah menggagalkan aksi lokal: panggilan
// cermin fire-and-forget, kecuali invite/accept/join jarak jauh
// yang memang butuh jawaban cloud untuk sukses/gagal jujur.
function cloudModes(group) {
  return {
    game_mode: group.game_mode,
    match_mode: group.match_mode,
    group_mode: group.group_mode,
    map_ids: group.map_ids
  };
}
function cloudFire(promise) {
  if (promise && typeof promise.catch === 'function') promise.catch(() => {});
}
async function isLocalOnline(uid) {
  const bus = getBus();
  if (!bus) return false;
  try { return !!(await bus.getNode(uid)); } catch (_) { return false; }
}
const dummy = require('../../handlers/_dummy');
// Overlay: GROUP START stamps the reachable match host (ctx.localAddress,
// see matchmaker header) and never queues dummy teammates (no session;
// bots fill their seats). Stock copy otherwise.

function modeFromGroup(group, ctx) {
  // Normalise stale group-record triples (Training changed from BR
  // without maps) before they reach the queue (see matchmaker). The
  // full map_ids choice rides along for the random draw at match
  // formation; members' available_maps are passed to enqueueParty.
  return matchmaker.normalizeMode({
    map_ids: matchmaker.sanitizeMapIds(group.map_ids),
    game_mode: group.game_mode || 1,
    match_mode: group.match_mode || 1,
    difficulty: group.difficulty || 0,
    group_mode: group.group_mode != null ? group.group_mode : 0,
    host: (ctx && ctx.localAddress) || ''
  });
}

async function resolveGroupMemberAccounts(group, callerAccount) {
  const out = [];
  const callerId = Number(callerAccount.uid || callerAccount.account_id || 0);
  for (const m of (group.members || [])) {
    if (m.remote) {
      continue; // anggota cloud jauh: tidak ikut antrean match lokal
    } else if (Number(m.account_id) === callerId) {
      out.push(callerAccount);
    } else if (dummy.enabled() && dummy.isDummyPlayerId(m.account_id)) {
      continue; // dummy teammate: bots fill the seat, never queue them
    } else {
      let acc = await getRepo().getById(Number(m.account_id)).catch(() => null);
      if (!acc) {
        acc = matchmaker.accountFromSnapshot({
          ...m, uid: Number(m.account_id), account_id: Number(m.account_id),
          region: m.region || callerAccount.region,
          selected_items: {
            avatar_id: m.avatar_id || 0, skin_color: m.skin_color || 0,
            clothes: m.clothes || [], slots: m.slots || [],
            shows: m.shows || [], head_pic: m.head_pic || 0,
            banner_id: m.banner_id || 0
          }
        });
      }
      out.push(acc);
    }
  }
  return out;
}

const createHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.CREATE,
  reqType: 'tcp.GroupCreateReq',
  resType: 'tcp.GroupInfo',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const group = await groups.create(ctx.account, reqObj);
      cloudFire(socialCloud.cloudCreateLobby(ctx.account, cloudModes(group)));
      return groups.toGroupInfo(group);
    });
  }
};

const inviteHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.INVITE,
  reqType: 'tcp.GroupInviteReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const inviteeId = Number(reqObj.invitee_id || reqObj.account_id || 0);
      if (inviteeId && inviteeId !== Number(ctx.account.uid)
          && socialCloud.enabled() && !(await isLocalOnline(inviteeId))) {
        // Invitee tidak online lokal: undang lewat cloud, bukan
        // error INVITEEALREADYOFFLINE. Online lokal = perilaku lama.
        const group = await groups.getByAccount(ctx.account.uid);
        if (!group) throw new groups.GroupError(EGroupErr.NOTINGROUP);
        if ((group.members || []).some(
          (m) => Number(m.account_id) === inviteeId)) {
          throw new groups.GroupError(EGroupErr.INVITEEALREADYINGROUP);
        }
        if ((group.members || []).length
            >= groups.capacityForMode(group.group_mode)) {
          throw new groups.GroupError(EGroupErr.REACHMAXMEMBER);
        }
        const sent = await socialCloud.inviteToLobby(
          ctx.account, inviteeId, cloudModes(group));
        if (!sent) throw new groups.GroupError(EGroupErr.INVITEEALREADYOFFLINE);
        ctx.logger.info(`[social] undang-lobby-cloud uid=${ctx.account.uid} -> ${inviteeId}`);
        return {};
      }
      await groups.invite(ctx.account, reqObj);
      return {};
    });
  }
};

const acceptHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.ACCEPT,
  reqType: 'tcp.GroupAcceptReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const hostId = Number(reqObj.group_id || reqObj.inviter_account_id || 0);
      const pending = hostId
        ? socialCloud.getPendingInvite(ctx.account.uid, hostId) : null;
      if (pending) {
        const lobby = await socialCloud.acceptInvite(ctx.account, pending);
        if (!lobby) throw new groups.GroupError(EGroupErr.JOINNONEXISTENTGROUP);
        const group = await groups.get(hostId);
        if (group) {
          groups.broadcast(group, null, EGroup.JOIN_NTF,
            'tcp.GroupInfo', groups.toGroupInfo(group));
        }
        ctx.logger.info(`[social] gabung-lobby-cloud uid=${ctx.account.uid} host=${hostId} anggota=${group ? (group.members || []).length : 0}`);
        return {};
      }
      const { group, already } = await groups.accept(ctx.account, reqObj);
      const info = groups.toGroupInfo(group);
      // Push JOIN_NTF (cmd=6) to ALL members including the joiner so OnMsgGroup_JoinNtf
      // fires UIModelGroup::OnGroupJoin + Event 0x19a on the joiner's client too.
      groups.broadcast(
        group,
        already ? ctx.account.uid : null,
        EGroup.JOIN_NTF,
        'tcp.GroupInfo',
        info
      );
      if (already) {
        groups.pushToAccount(ctx.account.uid, EGroup.JOIN_NTF, 'tcp.GroupInfo', info);
      }
      return {};
    });
  }
};

const refuseHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.REFUSE,
  reqType: 'tcp.GroupRefuseReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    const hostId = Number((reqObj && reqObj.group_id) || 0);
    const pending = hostId
      ? socialCloud.getPendingInvite(ctx.account.uid, hostId) : null;
    if (pending) cloudFire(socialCloud.declineInvite(ctx.account, pending));
    return {};
  }
};

const leaveHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.LEAVE,
  reqType: 'tcp.GroupLeaveReq',
  resType: 'tcp.Empty',
  async handler(_reqObj, ctx) {
    await matchmaker.cancel(ctx.account.uid);
    const before = await groups.getByAccount(ctx.account.uid).catch(() => null);
    const cloudLobbyId = before && before.cloud_lobby_id;
    const res = await groups.leave(ctx.account.uid, EGroupLeaveReason.NORMAL);
    if (res && !res.dismissed) {
      groups.broadcast(res.group, ctx.account.uid, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', {
        leaver_id: Number(ctx.account.uid),
        reason: EGroupLeaveReason.NORMAL,
        group_info: groups.toGroupInfo(res.group)
      });
      // Leaver was the only queued member: end survivors' cycle.
      await stopIfQueueEmpty(res.group, ctx.account.uid);
    }
    if (cloudLobbyId != null || socialCloud.getActiveLobby(ctx.account.uid)) {
      cloudFire(socialCloud.leaveLobby(ctx.account, cloudLobbyId));
    }
    return {};
  }
};

const groupInfoHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.GROUPINFO,
  reqType: 'tcp.GroupInfoReq',
  resType: 'tcp.GroupInfo',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const group = reqObj.group_id ? await groups.get(reqObj.group_id) : await groups.getByAccount(ctx.account.uid);
      if (!group) throw new groups.GroupError(EGroupErr.NOTINGROUP);
      return groups.toGroupInfo(group);
    });
  }
};

const readyHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.READY,
  reqType: 'tcp.GroupReadyReq',
  resType: 'tcp.GroupInfo',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const group = await groups.setReady(ctx.account.uid, reqObj.ready);
      cloudFire(socialCloud.readyLobby(ctx.account, !!reqObj.ready));
      if (!reqObj.ready) {
        // Un-readying while the party is searching cancels the queue
        // for everybody (previously only the dummy-captain path did;
        // in a real-captain group the party stayed queued and the
        // match formed anyway). The stop path also resets the other
        // real members' ready flags so the whole lobby re-arms.
        // Party search = state says so, OR a party queue entry survives
        // a desynced idle state record (checking state alone left the
        // teammates queued and ready-stuck in that case).
        const memberIds = (group.members || []).map((m) => m.account_id);
        if (Number(group.state) === groups.STATE_MATCHMAKING
          || await matchmaker.anyQueuedParty(memberIds, group.id)) {
          const fresh = await stopGroupMatchmaking(group, ctx.account.uid);
          return groups.toGroupInfo(fresh);
        }
        // Not party-searching: still drop the caller's own solo queue.
        await matchmaker.cancel(ctx.account.uid);
      }
      const info = groups.toGroupInfo(group);
      groups.broadcast(group, ctx.account.uid, EGroup.READY_NTF, 'tcp.GroupInfo', info);
      return info;
    });
  }
};

const changeHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.CHANGE,
  reqType: 'tcp.GroupChangeReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      // Presence from raw bytes: absent group_mode/auto_group must not
      // reset duo/squad to solo / auto-group off (defaults:true decode).
      const present = groups.presentFields('tcp.GroupChangeReq', ctx.reqData);
      const group = await groups.change(ctx.account.uid, reqObj, present);
      const info = groups.toGroupInfo(group);
      groups.broadcast(group, null, EGroup.CHANGE_NTF, 'tcp.GroupInfo', info);
      return {};
    });
  }
};

const startHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.START,
  reqType: 'tcp.GroupStartReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const group = await groups.get(reqObj.group_id) || await groups.getByAccount(ctx.account.uid);
      if (!group) throw new groups.GroupError(EGroupErr.NOTINGROUP);
      const remoteCount = (group.members || []).filter((m) => m.remote).length;
      if (remoteCount) {
        ctx.logger.info(`[social] start uid=${ctx.account.uid} group=${group.id} remote-dilewati=${remoteCount} (match jarak jauh butuh LAN/VPN)`);
      }
      cloudFire(socialCloud.startLobby(ctx.account));
      await groups.setMatchmakingState(group.id, true);
      const info = groups.toGroupInfo(group);
      const mode = modeFromGroup(group, ctx);
      const accounts = await resolveGroupMemberAccounts(group, ctx.account);
      // Downloaded maps per real member (dummies already excluded
      // from accounts; their [1] must not restrict the draw).
      const realIds = new Set(accounts.map((a) => Number(a.uid || a.account_id || 0)));
      const availableByAccount = new Map();
      for (const m of (group.members || [])) {
        if (realIds.has(Number(m.account_id))) {
          availableByAccount.set(Number(m.account_id),
            matchmaker.sanitizeMapIds(m.available_maps));
        }
      }
      // Awaited: START_NTF must not reach the client before the queue
      // write lands, or a fast cancel hdel could run first and the
      // enqueue hset would resurrect the cancelled queue.
      await matchmaker.enqueueParty(accounts, mode, group.id, availableByAccount);
      const avgWait = matchmaker.isTrainingMode(mode) ? 0 : (matchmaker.isBRRankedLan(mode) ? matchmaker.BR_RANKED_AVG_WAIT_SEC : 15);
      groups.broadcast(group, null, EGroup.START_NTF, 'tcp.GroupStartNtf', {
        group_info: info,
        avg_wait_time_sec: avgWait
      });
      groups.broadcast(group, null, EMatchmaking.START_NTF, 'tcp.MatchmakingStartNtf', {
        map_ids: mode.map_ids,
        game_mode: mode.game_mode,
        difficulty: mode.difficulty,
        match_mode: mode.match_mode,
        avg_wait_time_sec: avgWait
      }, EProtocol.MATCHMAKING);
      return {};
    });
  }
};

const stopHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.STOP,
  reqType: 'tcp.GroupStopReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const group = await groups.get(reqObj.group_id) || await groups.getByAccount(ctx.account.uid);
      if (!group) throw new groups.GroupError(EGroupErr.NOTINGROUP);
      // Shared cycle reset: dequeue (awaited) + idle + ready flags
      // re-armed + GroupStopNtf with the FRESH group_info. This handler
      // used to broadcast the pre-stop record (everyone ready=true),
      // so Siap stayed dead after ready -> cancel.
      await stopGroupMatchmaking(group, ctx.account.uid);
      return {};
    });
  }
};

const kickHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.KICKOUT,
  reqType: 'tcp.KickOutReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const targetId = Number(reqObj.kickout_id || 0);
      const group = await groups.kick(ctx.account.uid, targetId);
      // A kicked member must not stay queued (the match would form
      // with them in it); survivors' cycle ends if nobody is queued.
      await matchmaker.cancel(targetId);
      const info = groups.toGroupInfo(group);
      const ntf = {
        leaver_id: targetId,
        reason: EGroupLeaveReason.KICKOUT,
        group_info: info
      };
      groups.pushToAccount(targetId, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', ntf);
      groups.broadcast(group, null, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', ntf);
      await stopIfQueueEmpty(group, ctx.account.uid);
      return {};
    });
  }
};

const changePubPvtHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.CHANGEPUBPVT,
  reqType: 'tcp.ChangePubPvtReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const group = await groups.setPubPvt(ctx.account.uid, reqObj.is_public);
      groups.broadcast(group, null, EGroup.CHANGEPUBPVT_NTF, 'tcp.ChangePubPvtNtf', {
        is_public: !!group.is_public
      });
      return {};
    });
  }
};

const getCodeHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.GETGROUPCODE,
  reqType: 'tcp.GetGroupCodeReq',
  resType: 'tcp.GetGroupCodeNtf',
  resCmd: EGroup.GETGROUPCODE_NTF,
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const group = await groups.get(reqObj.group_id) || await groups.getByAccount(ctx.account.uid);
      if (!group) throw new groups.GroupError(EGroupErr.NOTINGROUP);
      return { group_code: group.group_code || '' };
    });
  }
};

const changeAvailMapsHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.CHANGEAVAILABLEMAPS,
  reqType: 'tcp.GroupChangeAvailableMapsReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const group = await groups.changeAvailableMaps(ctx.account.uid, reqObj.group_id, reqObj.available_maps);
      roommaps.rememberDownloaded(ctx.account, reqObj.available_maps);
      groups.broadcast(group, null, EGroup.CHANGEAVAILABLEMAPS_NTF, 'tcp.GroupChangeAvailableMapsNtf', {
        account_id: Number(ctx.account.uid),
        available_maps: Array.isArray(reqObj.available_maps) ? reqObj.available_maps : []
      });
      return {};
    });
  }
};

const joinHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.JOIN,
  reqType: 'tcp.GroupJoinReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const participantId = Number(
        reqObj.participant_id || reqObj.partic_group_id || 0);
      if (participantId && participantId !== Number(ctx.account.uid)
          && socialCloud.enabled() && !(await isLocalOnline(participantId))) {
        const lobbyId = await socialCloud.findKnownLobbyId(
          ctx.account, participantId).catch(() => null);
        if (lobbyId != null) {
          const lobby = await socialCloud.joinLobby(ctx.account, lobbyId);
          if (!lobby) throw new groups.GroupError(EGroupErr.JOINNONEXISTENTGROUP);
          const group = await groups.get(participantId);
          if (group) {
            groups.broadcast(group, null, EGroup.JOIN_NTF,
              'tcp.GroupInfo', groups.toGroupInfo(group));
          }
          return {};
        }
      }
      const res = await groups.joinRequestOrAccept(ctx.account, reqObj);
      if (res.mode === 'joined') {
        const info = groups.toGroupInfo(res.group);
        groups.broadcast(res.group, res.already ? ctx.account.uid : null, EGroup.JOIN_NTF, 'tcp.GroupInfo', info);
        if (res.already) {
          groups.pushToAccount(ctx.account.uid, EGroup.JOIN_NTF, 'tcp.GroupInfo', info);
        }
      }
      return {};
    });
  }
};

const acceptJoinHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.ACCEPTJOIN,
  reqType: 'tcp.GroupAcceptJoinReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const joinerId = Number(reqObj.joiner_account_id || 0);
      const joinerAcc = await getRepo().getById(joinerId).catch(() => null);
      if (!joinerAcc) throw new groups.GroupError(EGroupErr.CREATEPLAYERFAIL);
      const bus = getBus();
      if (!bus || !(await bus.getNode(joinerId))) throw new groups.GroupError(EGroupErr.INVITEEALREADYOFFLINE);
      const { group, joiner, already } = await groups.accept(joinerAcc, {
        group_id: reqObj.group_id,
        available_maps: reqObj.joiner_available_maps
      });
      const info = groups.toGroupInfo(group);
      groups.broadcast(group, already ? joinerId : null, EGroup.JOIN_NTF, 'tcp.GroupInfo', info);
      if (already) {
        groups.pushToAccount(joinerId, EGroup.JOIN_NTF, 'tcp.GroupInfo', info);
      }
      return {};
    });
  }
};

const showEmoteHandler = {
  protocol: EProtocol.GROUP,
  subcmd: EGroup.SHOWEMOTE,
  reqType: 'tcp.ShowEmoteReq',
  resType: 'tcp.Empty',
  async handler(reqObj, ctx) {
    return groups.runOp(ctx, async () => {
      const group = await groups.get(reqObj.group_id) || await groups.getByAccount(ctx.account.uid);
      if (!group) return {};
      groups.broadcast(group, null, EGroup.SHOWEMOTE_NTF, 'tcp.ShowEmoteNtf', {
        account_id: Number(ctx.account.uid),
        emote_id: Number(reqObj.emote_id || 0),
        random_id_list: Array.isArray(reqObj.random_id_list) ? reqObj.random_id_list : []
      });
      return {};
    });
  }
};

module.exports = [
  createHandler,
  inviteHandler,
  acceptHandler,
  refuseHandler,
  leaveHandler,
  groupInfoHandler,
  readyHandler,
  changeHandler,
  startHandler,
  stopHandler,
  kickHandler,
  changePubPvtHandler,
  getCodeHandler,
  changeAvailMapsHandler,
  joinHandler,
  acceptJoinHandler,
  showEmoteHandler
];

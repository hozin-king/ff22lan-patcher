'use strict';

/**
 * EProtocol.GROUP (5) handlers — satu lobby nyata host/guest.
 *
 * Stock + v2.40: START meneruskan pilihan map utuh (map_ids) dan
 * available_maps tiap anggota asli ke matchmaker (bucket ranked per
 * map, guest belum download fallback Bermuda tercatat), antrean
 * di-await supaya cancel cepat tidak dihidupkan lagi, log social
 * ringkas. Tanpa dummy. Social tidak mewajibkan port match publik.
 */

const { EProtocol, EGroup, EGroupErr, EGroupLeaveReason, EMatchmaking } = require('../protocol');
const groups = require('../groups');
const roommaps = require('../_roommaps');
const matchmaker = require('../matchmaker');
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
const { logEvent } = require('../../utils/eventLog');

function modeFromGroup(group) {
  const mapIds = matchmaker.sanitizeMapIds(group.map_ids);
  return {
    map_id: mapIds[0] || 1,
    map_ids: mapIds.length ? mapIds : [1],
    game_mode: group.game_mode || 1,
    match_mode: group.match_mode || 1,
    difficulty: group.difficulty || 0,
    group_mode: group.group_mode != null ? group.group_mode : 0
  };
}

function availableByAccount(group, accounts) {
  const realIds = new Set(accounts.map((a) => Number(a.uid || a.account_id || 0)));
  const map = new Map();
  for (const m of (group.members || [])) {
    if (realIds.has(Number(m.account_id))) {
      map.set(Number(m.account_id), matchmaker.sanitizeMapIds(m.available_maps));
    }
  }
  return map;
}

async function resolveGroupMemberAccounts(group, callerAccount) {
  const out = [];
  const callerId = Number(callerAccount.uid || callerAccount.account_id || 0);
  for (const m of (group.members || [])) {
    if (m.remote) {
      continue; // anggota cloud jauh: tidak ikut antrean match lokal
    } else if (Number(m.account_id) === callerId) {
      out.push(callerAccount);
    } else {
      const acc = await getRepo().getById(Number(m.account_id)).catch(() => null);
      if (acc) out.push(acc);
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
      ctx.logger.info(`[social] undang-lobby uid=${ctx.account.uid} -> ${Number(reqObj.invitee_id || reqObj.account_id || 0) || '?'}`);
      try { logEvent('social', 'lobby-invite', { uid: ctx.account.uid }); } catch (_) {}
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
      ctx.logger.info(`[social] gabung-lobby uid=${ctx.account.uid} group=${group.id} anggota=${(group.members || []).length}`);
      try { logEvent('social', 'lobby-join', { uid: ctx.account.uid, group_id: group.id, members: (group.members || []).length }); } catch (_) {}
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
      let group = await groups.setReady(ctx.account.uid, reqObj.ready);
      cloudFire(socialCloud.readyLobby(ctx.account, !!reqObj.ready));
      if (!reqObj.ready
          && Number(group.state) === groups.STATE_MATCHMAKING) {
        // Batal siap saat party mencari: antrean semua anggota
        // dibatalkan + siklus ready dihidupkan lagi, bukan match
        // tetap terbentuk diam-diam.
        await matchmaker.cancelMany(
          (group.members || []).map((m) => m.account_id));
        group = await groups.setMatchmakingState(group.id, false) || group;
        const stopInfo = groups.toGroupInfo(group);
        groups.broadcast(group, null, EGroup.STOP_NTF, 'tcp.GroupStopNtf', {
          stoper_info: groups.toMemberInfo(
            (group.members || []).find(
              (m) => Number(m.account_id) === Number(ctx.account.uid))
              || group.members[0] || { account_id: ctx.account.uid },
            group.map_ids),
          group_info: stopInfo
        });
        groups.broadcast(group, null, EMatchmaking.STOP_NTF,
          'tcp.Empty', {}, EProtocol.MATCHMAKING);
        ctx.logger.info(`[social] batal-siap uid=${ctx.account.uid} group=${group.id} antrean party dibatalkan`);
        return stopInfo;
      }
      if (!reqObj.ready) await matchmaker.cancel(ctx.account.uid);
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
      const mode = modeFromGroup(group);
      const accounts = await resolveGroupMemberAccounts(group, ctx.account);
      await matchmaker.enqueueParty(accounts, mode, group.id, '',
        availableByAccount(group, accounts));
      groups.broadcast(group, null, EGroup.START_NTF, 'tcp.GroupStartNtf', {
        group_info: info,
        avg_wait_time_sec: matchmaker.isBRRankedLan(mode) ? matchmaker.BR_RANKED_AVG_WAIT_SEC : 15
      });
      groups.broadcast(group, null, EMatchmaking.START_NTF, 'tcp.MatchmakingStartNtf', {
        map_ids: info.map_ids,
        game_mode: info.game_mode,
        difficulty: info.difficulty,
        match_mode: info.match_mode,
        avg_wait_time_sec: matchmaker.isBRRankedLan(mode) ? matchmaker.BR_RANKED_AVG_WAIT_SEC : 15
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
      await groups.setMatchmakingState(group.id, false);
      await matchmaker.cancelMany((group.members || []).map((m) => m.account_id));
      const info = groups.toGroupInfo(group);
      const stopper = (group.members || []).find((m) => Number(m.account_id) === Number(ctx.account.uid))
        || groups.toMemberInfo(group.members[0] || { account_id: ctx.account.uid }, group.map_ids);
      groups.broadcast(group, null, EGroup.STOP_NTF, 'tcp.GroupStopNtf', {
        stoper_info: groups.toMemberInfo(stopper, group.map_ids),
        group_info: info
      });
      groups.broadcast(group, null, EMatchmaking.STOP_NTF, 'tcp.Empty', {}, EProtocol.MATCHMAKING);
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
      await matchmaker.cancel(targetId);
      const info = groups.toGroupInfo(group);
      const ntf = {
        leaver_id: targetId,
        reason: EGroupLeaveReason.KICKOUT,
        group_info: info
      };
      groups.pushToAccount(targetId, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', ntf);
      groups.broadcast(group, null, EGroup.LEAVE_NTF, 'tcp.GroupLeaveNtf', ntf);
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

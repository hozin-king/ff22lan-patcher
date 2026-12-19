'use strict';

/**
 * Guild (clan) nyata lokal+cloud — endpoint klien 1.70 yang
 * terbukti ada di endpoint_map/proto:
 *   CreateClan (CSCreateClanReq->CSClanIDRes)
 *   FuzzySearchClanByName / GetRandomClanList (->CSClanInfoBundleRes)
 *   GetClanInfoByClanID / GetClanInfoByClanName (->ClanInfo)
 *   GetClanMembers (CSClanIDReq->ClanMemberListWithAccountInfo)
 *   GetClanApplicantListByClanID (->AccountInfoBasicBundleRes)
 *   RequestJoinClan / ApproveJoinClanApplication /
 *   DeclineJoinClanApplication / InviteToClan /
 *   ApproveJoinClanInvitation / QuitClan / RemoveClanMember /
 *   ModifyClanInfo / ModifyClanName / DismissClan / GetClanNews
 * Promote/demote/transfer tidak punya endpoint klien: lewat
 * perintah chat /guild (lihat utils/guild.js).
 *
 * Nama berkas Z* supaya loader handler (urutan alfabet, yang
 * terakhir menang) memasang handler ini di atas handler clan
 * bawaan server asli + DummySocial. Guild dummy (overlay penuh,
 * FF22_DUMMY) tetap dilayani lewat delegasi ke DummySocial/
 * _dummy bila guild/anggota yang diminta adalah dummy; di
 * Minimal+GM modul dummy tidak ada dan delegasi dilewati.
 *
 * Berkas IDENTIK di server-patch & server-minimal-gm.
 */

const { requireAccount, accountToBasic, buildAccountInfoBasic, DEFAULT_REGION } = require('./_shared');
const guild = require('../utils/guild');

let dummy = null;
let dummyEndpoints = null;
let approveDummy = null;
let declineDummy = null;
try { dummy = require('./_dummy'); } catch (_) { dummy = null; }
try {
  const mod = require('./DummySocial');
  dummyEndpoints = new Map((mod.endpoints || []).map((e) => [e.endpoint, e.handler]));
} catch (_) { dummyEndpoints = null; }
try { approveDummy = require('./ApproveJoinClanApplication').handler; } catch (_) { approveDummy = null; }
try { declineDummy = require('./DeclineJoinClanApplication').handler; } catch (_) { declineDummy = null; }

function dummyOn() {
  return !!(dummy && dummy.enabled && dummy.enabled());
}
function delegate(name, reqObj, ctx) {
  const fn = dummyEndpoints && dummyEndpoints.get(name);
  return fn ? fn(reqObj, ctx) : null;
}
function save(ctx, account) {
  guild.applyToAccount(account);
  try { ctx.savePlayer(); } catch (_) { /* simpan gagal != guild gagal */ }
}
function log(ctx, msg) {
  try { ctx.logger.info(`[guild] ${msg}`); } catch (_) { /* diam */ }
}

async function handleCreateClan(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const r = await guild.createGuild(account, {
    name: reqObj && reqObj.clan_name,
    // Slogan klien = tag cloud (tersinkron); deskripsi dashboard
    // tidak punya field di CSCreateClanReq.
    tag: (reqObj && reqObj.slogan) || '',
    description: '',
    announcement: (reqObj && reqObj.announcement) || '',
    entry_type: reqObj && reqObj.entry_type
  });
  if (!r.ok) {
    log(ctx, `CreateClan uid=${account.uid} gagal: ${r.error}`);
    return {};
  }
  save(ctx, account);
  log(ctx, `CreateClan uid=${account.uid} clan_id=${r.guild.id} name="${r.guild.name}"`);
  return { clan_id: Number(r.guild.id), clan_channel_secret: '' };
}

async function handleFuzzySearchClanByName(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const q = String((reqObj && reqObj.clan_name) || '');
  const rows = await guild.listGuilds(account, q);
  const infos = rows.map((g) => guild.toClanInfo(g, account.region));
  if (dummyOn()) {
    const d = delegate('FuzzySearchClanByName', reqObj, ctx);
    if (d && Array.isArray(d.infos)) infos.push(...d.infos);
  }
  log(ctx, `FuzzySearchClanByName uid=${account.uid} q="${q}" -> ${infos.length}`);
  return { infos };
}

async function handleGetRandomClanList(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const rows = await guild.listGuilds(account, '');
  const infos = rows.map((g) => guild.toClanInfo(g, account.region));
  if (dummyOn()) {
    const d = delegate('GetRandomClanList', reqObj, ctx);
    if (d && Array.isArray(d.infos)) infos.push(...d.infos);
  }
  log(ctx, `GetRandomClanList uid=${account.uid} -> ${infos.length}`);
  return { infos };
}

async function handleGetClanInfoByClanID(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  await guild.syncMine(account);
  const clanId = Number(reqObj && reqObj.clan_id) || 0;
  const g = guild.guildById(clanId);
  if (g) return guild.toClanInfo(g, account.region);
  if (dummyOn()) {
    const d = delegate('GetClanInfoByClanID', reqObj, ctx);
    if (d && Object.keys(d).length) return d;
  }
  // Guild lama di dokumen pemain (CreateClan bawaan sebelum modul ini).
  const clan = account.clan || {};
  if (clan.id && Number(clan.id) === clanId) {
    return {
      clan_id: Number(clan.id),
      clan_name: clan.name || '',
      captain_id: Number(clan.captain_id || account.uid),
      clan_level: Number(clan.level) || 1,
      capacity: Number(clan.capacity) || 50,
      member_num: Array.isArray(clan.members) ? clan.members.length : 1,
      entry_level: 1,
      entry_type: 2,
      announcement: clan.announcement || '',
      slogan: clan.slogan || '',
      region: account.region || DEFAULT_REGION,
      misc: '{}',
      honor_point: Number(clan.points || clan.honor_point || 0)
    };
  }
  return {};
}

async function handleGetClanInfoByClanName(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const name = String((reqObj && reqObj.clan_name) || '').trim();
  const rows = await guild.listGuilds(account, name);
  const exact = rows.find((g) => g.name.toLowerCase() === name.toLowerCase());
  if (exact || rows.length) {
    return guild.toClanInfo(exact || rows[0], account.region);
  }
  if (dummyOn() && dummy.searchDummyClans) {
    const hits = dummy.searchDummyClans(name, account);
    const dExact = hits.find((c) => c.clan_name.toLowerCase() === name.toLowerCase());
    if (dExact || hits.length) return dExact || hits[0];
  }
  return {};
}

async function handleGetClanMembers(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  await guild.syncMine(account);
  const clanId = Number((reqObj && reqObj.clan_id)
    || (account.clan && account.clan.id) || 0);
  const g = guild.guildById(clanId);
  if (!g) {
    if (dummyOn() && dummy.isDummyClanId && dummy.isDummyClanId(clanId)) {
      // GetClanMembers dummy ada di berkasnya sendiri (overlay penuh);
      // bangun baris yang sama di sini supaya delegasi tidak sirkular.
      const rows = dummy.dummyClanMemberRows(clanId, account.region) || [];
      const member_list = rows.map((r) => ({
        basic_info: accountToBasic(r.account),
        clan_id: clanId,
        member_type: r.member_type,
        region: account.region || r.account.region || '',
        honor_point: r.honor_point,
        race_point: r.race_point
      }));
      if (dummy.callerJoinedClan && dummy.callerJoinedClan(account, clanId)) {
        member_list.push({
          basic_info: accountToBasic(account),
          clan_id: clanId,
          member_type: dummy.MEMBER_TYPE.NORMAL,
          region: account.region || '',
          honor_point: 0,
          race_point: 0
        });
      }
      return { member_list };
    }
    // Guild lama di dokumen pemain.
    const clan = account.clan || {};
    if (clan.id && Number(clan.id) === clanId && Array.isArray(clan.members)) {
      return {
        member_list: clan.members.map((m) => {
          const mid = Number(typeof m === 'object' ? (m.account_id || m.uid) : m) || 0;
          return {
            basic_info: mid === Number(account.uid)
              ? accountToBasic(account) : { account_id: mid },
            clan_id: clanId,
            member_type: (typeof m === 'object' && m.member_type) || 1,
            region: account.region || ''
          };
        })
      };
    }
    return { member_list: [] };
  }
  // Perkaya basic_info dari repo lokal bila akunnya ada di host ini.
  let repo = null;
  try { repo = require('../db/repo').getRepo(); } catch (_) { repo = null; }
  const member_list = [];
  for (const m of g.members || []) {
    let acc = null;
    if (Number(m.uid) === Number(account.uid)) acc = account;
    else if (repo && repo.getById) {
      acc = await repo.getById(Number(m.uid)).catch(() => null);
    }
    const basic = acc ? accountToBasic(acc) : buildAccountInfoBasic({
      uid: Number(m.uid),
      nickname: m.nickname || 'Player',
      level: Number(m.level) || 1,
      region: account.region || DEFAULT_REGION,
      clan: { name: g.name }
    });
    if (!basic.clan_name) basic.clan_name = g.name;
    member_list.push({
      basic_info: basic,
      clan_id: Number(g.id),
      member_type: guild.MEMBER_TYPE[m.role] || 1,
      join_at: Number(m.joined_at) || 0,
      region: account.region || DEFAULT_REGION,
      honor_point: 0,
      race_point: 0
    });
  }
  log(ctx, `GetClanMembers uid=${account.uid} clan=${g.id} -> ${member_list.length}`);
  return { member_list };
}

async function handleGetClanApplicantListByClanID(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const clanId = Number(reqObj && reqObj.clan_id) || 0;
  if (dummyOn() && dummy.isDummyClanId && dummy.isDummyClanId(clanId)) {
    const d = delegate('GetClanApplicantListByClanID', reqObj, ctx);
    if (d) return d;
  }
  await guild.syncMine(account);
  const g = guild.guildById(clanId) || guild.guildOf(account.uid);
  if (!g) return { infos: [] };
  const infos = (g.applicants || []).map((a) => {
    const info = buildAccountInfoBasic({
      uid: Number(a.uid),
      nickname: a.nickname || 'Player',
      level: Number(a.level) || 1,
      region: account.region || DEFAULT_REGION,
      clan: { name: '' }
    });
    info.region = account.region || DEFAULT_REGION;
    return info;
  });
  log(ctx, `GetClanApplicantList uid=${account.uid} clan=${g.id} -> ${infos.length}`);
  return { infos };
}

async function handleRequestJoinClan(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const clanId = Number(reqObj && reqObj.clan_id) || 0;
  if (dummyOn() && dummy.isDummyClanId && dummy.isDummyClanId(clanId)) {
    const d = delegate('RequestJoinClan', reqObj, ctx);
    return d || {};
  }
  const r = await guild.applyGuild(account, clanId);
  log(ctx, `RequestJoinClan uid=${account.uid} clan=${clanId} ok=${r.ok}${r.ok ? '' : ' ' + r.error}`);
  if (r.ok && r.joined) save(ctx, account);
  return {};
}

async function handleApproveJoinClanApplication(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const clanId = Number(reqObj && reqObj.clan_id) || 0;
  const applicantId = Number(reqObj && reqObj.applicant_id) || 0;
  if (dummyOn() && dummy.isDummyPlayerId && dummy.isDummyPlayerId(applicantId)
      && approveDummy) {
    return approveDummy(reqObj, ctx) || {};
  }
  const r = await guild.approveApplicant(account, applicantId);
  log(ctx, `ApproveJoinClanApplication uid=${account.uid} clan=${clanId} applicant=${applicantId} ok=${r.ok}`);
  return {};
}

async function handleDeclineJoinClanApplication(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const applicantId = Number(reqObj && reqObj.applicant_id) || 0;
  if (dummyOn() && dummy.isDummyPlayerId && dummy.isDummyPlayerId(applicantId)
      && declineDummy) {
    return declineDummy(reqObj, ctx) || {};
  }
  const r = await guild.declineApplicant(account, applicantId);
  log(ctx, `DeclineJoinClanApplication uid=${account.uid} applicant=${applicantId} ok=${r.ok}`);
  return {};
}

async function handleInviteToClan(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const inviteeId = Number(reqObj && reqObj.invitee_id) || 0;
  if (dummyOn() && dummy.isDummyPlayerId && dummy.isDummyPlayerId(inviteeId)) {
    const d = delegate('InviteToClan', reqObj, ctx);
    return d || {};
  }
  const r = await guild.inviteMember(account, inviteeId);
  log(ctx, `InviteToClan uid=${account.uid} -> ${inviteeId} ok=${r.ok}${r.ok ? '' : ' ' + r.error}`);
  return {};
}

async function handleApproveJoinClanInvitation(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const clanId = Number(reqObj && reqObj.clan_id) || 0;
  const inviterId = Number(reqObj && reqObj.inviter_id) || 0;
  if (dummyOn() && dummy.isDummyClanId && dummy.isDummyClanId(clanId)) {
    const d = delegate('ApproveJoinClanInvitation', reqObj, ctx);
    return d || {};
  }
  await guild.syncMine(account);
  const invites = guild.cachedInvites(account.uid);
  const hit = invites.find((i) => Number(i.guild_id) === clanId)
    || invites.find((i) => inviterId && Number(i.from_uid) === inviterId)
    || (clanId ? null : invites[0]);
  if (!hit) {
    log(ctx, `ApproveJoinClanInvitation uid=${account.uid} clan=${clanId} undangan tidak ditemukan`);
    return {};
  }
  const r = await guild.acceptInvite(account, hit);
  log(ctx, `ApproveJoinClanInvitation uid=${account.uid} clan=${clanId} ok=${r.ok}`);
  if (r.ok) save(ctx, account);
  return {};
}

async function handleQuitClan(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const mine = await guild.syncMine(account);
  if (!mine) {
    // Guild dummy / guild lama di dokumen: perilaku QuitClan bawaan.
    if (account.clan && account.clan.id) {
      account.clan = { id: 0, name: null, role: 'none', rank: 0, points: 0, members: [] };
      try { ctx.savePlayer(); } catch (_) { /* diam */ }
    }
    return {};
  }
  const r = await guild.leaveGuild(account);
  log(ctx, `QuitClan uid=${account.uid} ok=${r.ok}${r.ok ? '' : ' ' + r.error}`);
  if (r.ok) save(ctx, account);
  return {};
}

async function handleRemoveClanMember(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const removee = Number(reqObj && reqObj.removee_id) || 0;
  const mine = await guild.syncMine(account);
  if (!mine) {
    const clan = account.clan || {};
    if (Array.isArray(clan.members) && removee) {
      const before = clan.members.length;
      clan.members = clan.members.filter(
        (m) => Number(m && m.account_id != null ? m.account_id : m) !== removee);
      if (clan.members.length !== before) {
        try { ctx.savePlayer(); } catch (_) { /* diam */ }
      }
    }
    return {};
  }
  const r = await guild.kickMember(account, removee);
  log(ctx, `RemoveClanMember uid=${account.uid} -> ${removee} ok=${r.ok}${r.ok ? '' : ' ' + r.error}`);
  return {};
}

async function handleModifyClanInfo(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const mine = await guild.syncMine(account);
  if (!mine) {
    const clan = account.clan || {};
    if (clan.id && Number(clan.id) === Number(reqObj && reqObj.clan_id)) {
      if (reqObj.announcement != null) clan.announcement = guild.censor(reqObj.announcement, 160);
      if (reqObj.slogan != null) clan.slogan = guild.censor(reqObj.slogan, 8);
      try { ctx.savePlayer(); } catch (_) { /* diam */ }
    }
    return {};
  }
  const r = await guild.setAnnouncement(account,
    reqObj && reqObj.announcement != null ? reqObj.announcement : null,
    reqObj && reqObj.slogan != null ? reqObj.slogan : null);
  log(ctx, `ModifyClanInfo uid=${account.uid} ok=${r.ok}${r.ok ? '' : ' ' + r.error}`);
  if (r.ok) save(ctx, account);
  return {};
}

async function handleModifyClanName(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const mine = await guild.syncMine(account);
  if (!mine) {
    if (account.clan && account.clan.id && reqObj && reqObj.clan_name) {
      account.clan.name = guild.censor(reqObj.clan_name, 32);
      try { ctx.savePlayer(); } catch (_) { /* diam */ }
    }
    return {};
  }
  const r = await guild.renameGuild(account, reqObj && reqObj.clan_name);
  log(ctx, `ModifyClanName uid=${account.uid} ok=${r.ok}${r.ok ? '' : ' ' + r.error}`);
  if (r.ok) save(ctx, account);
  return {};
}

async function handleDismissClan(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const mine = await guild.syncMine(account);
  if (!mine) {
    const clanId = Number(reqObj && reqObj.clan_id) || 0;
    if (account.clan && account.clan.id
        && Number(account.clan.id) === clanId) {
      account.clan = { id: 0, name: null, role: 'none', rank: 0, points: 0, members: [] };
      try { ctx.savePlayer(); } catch (_) { /* diam */ }
    }
    return {};
  }
  const r = await guild.dismissGuild(account);
  log(ctx, `DismissClan uid=${account.uid} ok=${r.ok}${r.ok ? '' : ' ' + r.error}`);
  if (r.ok) save(ctx, account);
  return {};
}

async function handleGetClanNews(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return {};
  const clanId = Number((reqObj && reqObj.clan_id)
    || (account.clan && account.clan.id) || 0);
  if (dummyOn() && dummy.isDummyClanId && dummy.isDummyClanId(clanId)) {
    const d = delegate('GetClanNews', reqObj, ctx);
    if (d) return d;
  }
  await guild.syncMine(account);
  const g = guild.guildById(clanId) || guild.guildOf(account.uid);
  return { news: guild.toClanNews(g) };
}

module.exports = {
  endpoints: [
    { endpoint: 'CreateClan', reqType: 'CSCreateClanReq', resType: 'CSClanIDRes', handler: handleCreateClan },
    { endpoint: 'FuzzySearchClanByName', reqType: 'CSClanNameReq', resType: 'CSClanInfoBundleRes', handler: handleFuzzySearchClanByName },
    { endpoint: 'GetRandomClanList', reqType: 'Empty', resType: 'CSClanInfoBundleRes', handler: handleGetRandomClanList },
    { endpoint: 'GetClanInfoByClanID', reqType: 'CSClanInfoReq', resType: 'ClanInfo', handler: handleGetClanInfoByClanID },
    { endpoint: 'GetClanInfoByClanName', reqType: 'CSClanNameReq', resType: 'ClanInfo', handler: handleGetClanInfoByClanName },
    { endpoint: 'GetClanMembers', reqType: 'CSClanIDReq', resType: 'ClanMemberListWithAccountInfo', handler: handleGetClanMembers },
    { endpoint: 'GetClanApplicantListByClanID', reqType: 'CSClanIDReq', resType: 'AccountInfoBasicBundleRes', handler: handleGetClanApplicantListByClanID },
    { endpoint: 'RequestJoinClan', reqType: 'CSJoinClanReq', resType: 'Empty', handler: handleRequestJoinClan },
    { endpoint: 'ApproveJoinClanApplication', reqType: 'CSProcessJoinClanReq', resType: 'Empty', handler: handleApproveJoinClanApplication },
    { endpoint: 'DeclineJoinClanApplication', reqType: 'CSProcessJoinClanReq', resType: 'Empty', handler: handleDeclineJoinClanApplication },
    { endpoint: 'InviteToClan', reqType: 'CSInviteToClanReq', resType: 'Empty', handler: handleInviteToClan },
    { endpoint: 'ApproveJoinClanInvitation', reqType: 'CSProcessInviteToClanReq', resType: 'CSProcessInviteToClanRes', handler: handleApproveJoinClanInvitation },
    { endpoint: 'QuitClan', reqType: 'CSQuitClanReq', resType: 'Empty', handler: handleQuitClan },
    { endpoint: 'RemoveClanMember', reqType: 'CSRemoveClanMemberReq', resType: 'Empty', handler: handleRemoveClanMember },
    { endpoint: 'ModifyClanInfo', reqType: 'CSModifyClanInfoReq', resType: 'Empty', handler: handleModifyClanInfo },
    { endpoint: 'ModifyClanName', reqType: 'CSModifyClanNameReq', resType: 'Empty', handler: handleModifyClanName },
    { endpoint: 'DismissClan', reqType: 'CSClanIDReq', resType: 'Empty', handler: handleDismissClan },
    { endpoint: 'GetClanNews', reqType: 'CSGetClanNewsReq', resType: 'CSClanNewsRes', handler: handleGetClanNews }
  ]
};

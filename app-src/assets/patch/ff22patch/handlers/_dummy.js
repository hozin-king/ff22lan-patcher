'use strict';

/**
 * _dummy.js — FF22 LAN dummy players + dummy guilds (clans).
 *
 * Design rules (do not break these):
 *  - Opt-in only: everything here is inert unless FF22_DUMMY=1 (also accepts
 *    true/yes/on, case-insensitive). Handlers check enabled() first and fall
 *    back to their original behaviour when it is off.
 *  - Response-layer only: dummy players/guilds are NEVER written to the
 *    accounts DB, never get a token/session, and cannot log in. They are
 *    materialised as fresh plain objects on each request, so the feature is
 *    idempotent (repeated calls return the same ids/names, no duplicates)
 *    and turning the flag off makes them vanish with zero cleanup.
 *  - Reserved id space far away from real ids: real account ids are seeded
 *    from 10000001 (src/db/accounts.js) and real clan ids are unix seconds
 *    (CreateClan), so dummy players use 990000001+ and dummy guilds use
 *    880000001+. A real account can therefore never collide with a dummy.
 *  - The only state ever persisted is on the CALLER's own account, and only
 *    from an explicit user action: ff22_dummy_hidden_friends (RemoveFriend /
 *    RequestAddingFriend) and joining a dummy guild (RequestJoinClan, only
 *    when the caller is not already in a real guild). See DummySocial.js.
 *
 * The account documents returned here intentionally mirror the rich player
 * document shape from src/db/player.js so the existing builders in
 * _shared.js (accountToBasic / buildAccountInfoBasic / accountToPresence)
 * and src/db/rank.js (normalizeAccountRank / defaultSeasonStats) work on
 * them unchanged.
 */

const DUMMY_PLAYER_ID_BASE = 990000001;
const DUMMY_CLAN_ID_BASE = 880000001;

// EClan.MemberType (protocol/protos/proto.proto)
const MEMBER_TYPE = { NONE: 0, NORMAL: 1, VICE_CAPTAIN: 2, CAPTAIN: 3, DEPUTY_CAPTAIN: 4 };
// EClan.EntryType: AUTO = join without approval.
const ENTRY_TYPE_AUTO = 2;

function enabled(env = process.env) {
  const v = String((env && env.FF22_DUMMY) || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

// ---------------------------------------------------------------------------
// Static roster. 4 guilds x 5 members = 20 dummy players. Index order = leaderboard order
// (honor descending). member_type: first member captains, second is vice.
// ---------------------------------------------------------------------------
const CLAN_SPECS = Object.freeze([
  {
    name: 'Garuda Nusantara', level: 6, honor: 128400, honorWeek: 8420, race: 3120, war: 5400,
    slogan: 'Satu hati, satu booyah', announcement: 'Selamat datang di Garuda Nusantara! Aktif, kompak, dan saling bantu ya.',
    members: [
      { nickname: 'RakaPratama', level: 68, points: 3650, kills: 1840, wins: 132, games: 640, liked: 912, online: true, elite: true, badges: 24 },
      { nickname: 'SintaAulia', level: 64, points: 3380, kills: 1512, wins: 118, games: 590, liked: 845, online: true, elite: true, badges: 19 },
      { nickname: 'BimaNugraha', level: 59, points: 3010, kills: 1204, wins: 96, games: 540, liked: 610, online: false, elite: false, badges: 7 },
      { nickname: 'PutriAyu', level: 56, points: 2920, kills: 1120, wins: 88, games: 515, liked: 540, online: true, elite: false, badges: 8 },
      { nickname: 'GalihHeadshot', level: 53, points: 2740, kills: 990, wins: 74, games: 480, liked: 430, online: true, elite: false, badges: 5 }
    ]
  },
  {
    name: 'Booyah Squad ID', level: 5, honor: 96400, honorWeek: 6210, race: 2480, war: 4100,
    slogan: 'Booyah tiap hari, gas terus', announcement: 'Main santai, tetap booyah. Yang penting kompak!',
    members: [
      { nickname: 'DewiLestari', level: 62, points: 3240, kills: 1398, wins: 104, games: 560, liked: 733, online: true, elite: true, badges: 15 },
      { nickname: 'FajarRamadhan', level: 57, points: 2860, kills: 1087, wins: 81, games: 505, liked: 502, online: true, elite: false, badges: 6 },
      { nickname: 'LarasWati', level: 54, points: 2640, kills: 940, wins: 70, games: 470, liked: 455, online: false, elite: false, badges: 4 },
      { nickname: 'IntanPermata', level: 50, points: 2380, kills: 820, wins: 59, games: 435, liked: 380, online: true, elite: false, badges: 4 },
      { nickname: 'BagusBooyah', level: 47, points: 2190, kills: 720, wins: 51, games: 405, liked: 310, online: false, elite: false, badges: 2 }
    ]
  },
  {
    name: 'Jambi Elite', level: 4, honor: 71200, honorWeek: 4980, race: 1890, war: 3200,
    slogan: 'Elite dari Jambi, salam booyah', announcement: 'Anak Jambi merapat! Main bareng tiap malam, salam booyah!',
    members: [
      { nickname: 'AndiKurnia', level: 60, points: 3120, kills: 1266, wins: 92, games: 530, liked: 588, online: true, elite: false, badges: 9 },
      { nickname: 'RinaMarlina', level: 55, points: 2710, kills: 1015, wins: 74, games: 485, liked: 471, online: false, elite: true, badges: 11 },
      { nickname: 'YogaRushID', level: 51, points: 2430, kills: 812, wins: 58, games: 430, liked: 360, online: true, elite: false, badges: 3 },
      { nickname: 'MayaAnggraini', level: 49, points: 2310, kills: 760, wins: 54, games: 415, liked: 335, online: true, elite: false, badges: 3 },
      { nickname: 'DimasAditya', level: 46, points: 2120, kills: 660, wins: 45, games: 380, liked: 285, online: false, elite: false, badges: 2 }
    ]
  },
  {
    name: 'Santuy Squad LAN', level: 3, honor: 43800, honorWeek: 3015, race: 1210, war: 1980,
    slogan: 'Santai saja, yang penting happy', announcement: 'Buat yang main santai sepulang kerja atau sekolah. Mabar yuk!',
    members: [
      { nickname: 'TaniaRahma', level: 52, points: 2520, kills: 884, wins: 63, games: 445, liked: 402, online: true, elite: false, badges: 5 },
      { nickname: 'RizkiPushRank', level: 48, points: 2280, kills: 701, wins: 49, games: 398, liked: 318, online: false, elite: false, badges: 2 },
      { nickname: 'NadiaSafitri', level: 45, points: 2050, kills: 566, wins: 38, games: 352, liked: 274, online: true, elite: false, badges: 1 },
      { nickname: 'SariWulandari', level: 43, points: 1960, kills: 520, wins: 34, games: 330, liked: 240, online: true, elite: false, badges: 1 },
      { nickname: 'EkoSantuy', level: 40, points: 1840, kills: 460, wins: 29, games: 305, liked: 205, online: false, elite: false, badges: 0 }
    ]
  }
]);

function clanIdAt(clanIndex) {
  return DUMMY_CLAN_ID_BASE + clanIndex;
}

function playerIdAt(clanIndex, memberIndex) {
  return DUMMY_PLAYER_ID_BASE + clanIndex * 10 + memberIndex;
}

function isDummyPlayerId(id) {
  const n = Number(id);
  if (!Number.isInteger(n)) return false;
  const off = n - DUMMY_PLAYER_ID_BASE;
  if (off < 0) return false;
  const clanIndex = Math.floor(off / 10);
  const memberIndex = off % 10;
  return clanIndex < CLAN_SPECS.length && memberIndex < CLAN_SPECS[clanIndex].members.length;
}

function isDummyClanId(id) {
  const n = Number(id);
  return Number.isInteger(n) && n >= DUMMY_CLAN_ID_BASE && n < DUMMY_CLAN_ID_BASE + CLAN_SPECS.length;
}

function memberTypeAt(memberIndex) {
  if (memberIndex === 0) return MEMBER_TYPE.CAPTAIN;
  if (memberIndex === 1) return MEMBER_TYPE.VICE_CAPTAIN;
  return MEMBER_TYPE.NORMAL;
}

function clanRoleAt(memberIndex) {
  if (memberIndex === 0) return 'captain';
  if (memberIndex === 1) return 'vice_captain';
  return 'member';
}

// Deterministic cosmetic variety from ids that already exist in the server
// defaults (banner/head_pic from src/db/player.js + GetFriend virtual rows).
// --- Simulated local activity ---------------------------------------------
// Deterministic per 15-minute bucket: dummy online set rotates, ranking
// points / liked / guild honor drift upward within the bucket, so friend,
// presence, guild and leaderboard surfaces feel alive without any DB writes.
function activityBucket(nowMs = Date.now()) { return Math.floor(nowMs / (15 * 60 * 1000)); }
function activityHash(seed, bucket) {
  let h = (seed ^ Math.imul(bucket + 1, 2654435761)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}
function onlineNow(uid, nowMs = Date.now()) {
  return activityHash(uid, activityBucket(nowMs)) % 10 < 6; // ~12 of 20 online
}
function pointsNow(spec, uid, nowMs = Date.now()) {
  return spec.points + (activityHash(uid ^ 0x9e37, activityBucket(nowMs)) % 140);
}
function honorNow(clan, clanIndex, base, salt = 0, nowMs = Date.now()) {
  return base + (activityHash(clanIdAt(clanIndex) ^ salt, activityBucket(nowMs)) % 2400);
}

const HEAD_PICS = [902000011, 902000003, 902000069, 902000129];
const BANNERS = [901000036, 900000014, 901000095, 901000111];

/** Fresh account document for one dummy player (never shared/mutated). */
function buildDummyAccount(clanIndex, memberIndex, region) {
  const clan = CLAN_SPECS[clanIndex];
  const spec = clan.members[memberIndex];
  const uid = playerIdAt(clanIndex, memberIndex);
  const clanId = clanIdAt(clanIndex);
  const nowMs = Date.now();
  // Offline dummies were "last seen" a few hours ago; online ones just now.
  const isOnline = onlineNow(uid, nowMs);
  const lastLoginMs = isOnline ? nowMs : nowMs - (1 + (activityHash(uid, activityBucket(nowMs)) % 20)) * 3600 * 1000;
  const memberIds = clan.members.map((_, i) => playerIdAt(clanIndex, i));
  return {
    uid,
    account_id: uid,
    open_id: '',
    open_id_type: 0,
    nickname: spec.nickname,
    account_type: 0,
    v_badge: false,
    region: region || 'ME',
    language: 1,
    level: spec.level,
    exp: 0,
    rank: 1, // recomputed from ranking_points by normalizeAccountRank
    max_rank: 1,
    ranking_points: pointsNow(spec, uid, nowMs),
    max_ranking_points: pointsNow(spec, uid, nowMs),
    show_rank: true,
    match_token_num: 0,
    season_stats: {
      games_played: spec.games,
      wins: spec.wins,
      top_10_percent_times: Math.floor(spec.games * 0.42),
      top_50_percent_times: Math.floor(spec.games * 0.78),
      survival_time: spec.games * 540,
      moving_distance: spec.games * 8200,
      kills: spec.kills,
      damage: spec.kills * 210,
      one_game_most_kills: 14,
      one_game_most_damage: 3200,
      head_shot_kills: Math.floor(spec.kills * 0.31),
      revivals: Math.floor(spec.games * 0.08)
    },
    liked: spec.liked + (activityHash(uid ^ 0x51, activityBucket(nowMs)) % 60),
    coins: 0,
    gems: 0,
    role: 0,
    elite_pass: !!spec.elite,
    ep_badge_count: spec.badges,
    ep_badge_id: 1001000021,
    selected_items: {
      avatar_id: 101000001,
      skin_color: 38,
      clothes: [],
      banner_id: BANNERS[(clanIndex + memberIndex) % BANNERS.length],
      head_pic: HEAD_PICS[(clanIndex * 3 + memberIndex) % HEAD_PICS.length],
      loadouts: [],
      slots: new Array(16).fill(0),
      shows: [],
      emotes: { emotes: [] }
    },
    profile: {
      profiles: [{
        avatar_id: 101000001,
        unlocked_level: 1,
        skin_color: 38,
        clothes: [],
        equiped_skills: [],
        is_selected: true
      }]
    },
    backpack: { items: [] },
    friends: [],
    virtual_friends: [],
    requests: [],
    mails: [],
    clan: {
      id: clanId,
      name: clan.name,
      role: clanRoleAt(memberIndex),
      rank: clanIndex + 1,
      points: honorNow(clan, clanIndex, clan.honor),
      members: memberIds,
      level: clan.level,
      capacity: 50,
      captain_id: playerIdAt(clanIndex, 0),
      honor_point: honorNow(clan, clanIndex, clan.honor)
    },
    social_info: {
      gender: 0,
      language: 1,
      time_online: 0,
      time_active: 0,
      battle_tag: [],
      social_tag: [],
      mode_prefer: 0,
      signature: 'Main santai, yang penting kompak',
      rank_show: 1,
      battle_tag_count: []
    },
    created_at: nowMs - 180 * 24 * 3600 * 1000,
    last_login_at: lastLoginMs,
    // Internal markers (never encoded: builders pick fields explicitly).
    ff22_dummy: true,
    ff22_dummy_online: isOnline,
    ff22_dummy_member_type: memberTypeAt(memberIndex)
  };
}

/** All dummy accounts, fresh copies, in roster order. */
function dummyAccounts(region) {
  const out = [];
  CLAN_SPECS.forEach((clan, ci) => {
    clan.members.forEach((_, mi) => out.push(buildDummyAccount(ci, mi, region)));
  });
  return out;
}

function dummyAccountById(id, region) {
  if (!isDummyPlayerId(id)) return null;
  const off = Number(id) - DUMMY_PLAYER_ID_BASE;
  return buildDummyAccount(Math.floor(off / 10), off % 10, region);
}

/** Case-insensitive substring nickname search, mirroring searchByNickname. */
function searchDummyAccounts(query, region) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  return dummyAccounts(region).filter((a) => a.nickname.toLowerCase().includes(q));
}

// ---------------------------------------------------------------------------
// Per-caller hidden dummy friends. Default: every dummy shows as a friend.
// RemoveFriend hides one (persisted on the caller's account by the handler);
// RequestAddingFriend to a dummy un-hides it. Both are idempotent.
// ---------------------------------------------------------------------------
function hiddenDummyFriendIds(account) {
  const raw = account && Array.isArray(account.ff22_dummy_hidden_friends)
    ? account.ff22_dummy_hidden_friends
    : [];
  return new Set(raw.map(Number).filter((id) => isDummyPlayerId(id)));
}

function visibleDummyAccounts(account) {
  const hidden = hiddenDummyFriendIds(account);
  const region = account && account.region;
  return dummyAccounts(region).filter(
    (a) => !hidden.has(a.uid) && Number(a.uid) !== Number(account && account.uid)
  );
}

/** Returns true when the account document changed (caller must save). */
function hideDummyFriend(account, id) {
  if (!account || !isDummyPlayerId(id)) return false;
  const hidden = hiddenDummyFriendIds(account);
  if (hidden.has(Number(id))) return false;
  hidden.add(Number(id));
  account.ff22_dummy_hidden_friends = [...hidden].sort((a, b) => a - b);
  return true;
}

/** Returns true when the account document changed (caller must save). */
function unhideDummyFriend(account, id) {
  if (!account || !isDummyPlayerId(id)) return false;
  const hidden = hiddenDummyFriendIds(account);
  if (!hidden.delete(Number(id))) return false;
  account.ff22_dummy_hidden_friends = [...hidden].sort((a, b) => a - b);
  return true;
}

// ---------------------------------------------------------------------------
// Dummy guilds (ClanInfo shape, protocol/protos/proto.proto).
// ---------------------------------------------------------------------------
function buildClanInfo(clanIndex, region, extraMemberCount = 0) {
  const clan = CLAN_SPECS[clanIndex];
  const captainId = playerIdAt(clanIndex, 0);
  const viceId = playerIdAt(clanIndex, 1);
  return {
    clan_id: clanIdAt(clanIndex),
    clan_name: clan.name,
    create_at: Math.floor(Date.now() / 1000) - 180 * 24 * 3600,
    captain_id: captainId,
    clan_level: clan.level,
    capacity: 50,
    member_num: clan.members.length + Math.max(0, extraMemberCount | 0),
    entry_level: 1,
    entry_type: ENTRY_TYPE_AUTO,
    clan_logo: '',
    announcement: clan.announcement,
    slogan: clan.slogan,
    region: region || 'ME',
    misc: '',
    vice_captains: String(viceId),
    honor_point: honorNow(clan, clanIndex, clan.honor),
    race_point: honorNow(clan, clanIndex, clan.race, 0x77),
    last_gain_rp_at: Math.floor(Date.now() / 1000) - 3600,
    claim_rp_award_at: 0,
    area_id: 0,
    play_style: 0,
    entry_rank: 1,
    deputy_captain: viceId,
    clan_arms: 0,
    clan_badge_id: 0,
    unlocked_clan_badge_infos: [],
    entry_cs_rank: 1
  };
}

function callerJoinedClan(account, clanId) {
  return !!(account && account.clan && Number(account.clan.id) === Number(clanId));
}

function dummyClanInfoById(id, account) {
  if (!isDummyClanId(id)) return null;
  const clanIndex = Number(id) - DUMMY_CLAN_ID_BASE;
  const region = account && account.region;
  return buildClanInfo(clanIndex, region, callerJoinedClan(account, id) ? 1 : 0);
}

function dummyClanInfos(account) {
  return CLAN_SPECS.map((_, ci) => dummyClanInfoById(clanIdAt(ci), account));
}

/** Case-insensitive substring clan-name search (FuzzySearchClanByName). */
function searchDummyClans(query, account) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  return dummyClanInfos(account).filter((c) => c.clan_name.toLowerCase().includes(q));
}

/** Member rows for GetClanMembers: { account, member_type, honor_point }. */
function dummyClanMemberRows(id, region) {
  if (!isDummyClanId(id)) return null;
  const clanIndex = Number(id) - DUMMY_CLAN_ID_BASE;
  const clan = CLAN_SPECS[clanIndex];
  return clan.members.map((spec, mi) => ({
    account: buildDummyAccount(clanIndex, mi, region),
    member_type: memberTypeAt(mi),
    honor_point: Math.floor(honorNow(clan, clanIndex, clan.honor) / clan.members.length) + (clan.members.length - mi) * 137,
    race_point: Math.floor(clan.race / clan.members.length)
  }));
}

/** Score used by the clan leaderboard for a LeaderboardMainType 1001..1004. */
function dummyClanScore(clanIndex, mainType) {
  const clan = CLAN_SPECS[clanIndex];
  switch (Number(mainType)) {
    case 1002: return honorNow(clan, clanIndex, clan.honorWeek, 0x31); // CLAN_HONOR_WEEK
    case 1003: return honorNow(clan, clanIndex, clan.race, 0x77); // CLAN_RACE
    case 1004: return honorNow(clan, clanIndex, clan.war, 0x99); // CLAN_WAR
    case 1001: // CLAN_HONOR
    default: return honorNow(clan, clanIndex, clan.honor);
  }
}

function isClanLeaderboardType(mainType) {
  const t = Number(mainType);
  return t >= 1001 && t <= 1004;
}

function isOnline(id) {
  return enabled() && isDummyPlayerId(id) && onlineNow(Number(id));
}

module.exports = {
  enabled,
  MEMBER_TYPE,
  DUMMY_PLAYER_ID_BASE,
  DUMMY_CLAN_ID_BASE,
  isDummyPlayerId,
  isDummyClanId,
  dummyAccounts,
  dummyAccountById,
  searchDummyAccounts,
  hiddenDummyFriendIds,
  visibleDummyAccounts,
  hideDummyFriend,
  unhideDummyFriend,
  dummyClanInfoById,
  dummyClanInfos,
  searchDummyClans,
  dummyClanMemberRows,
  dummyClanScore,
  isClanLeaderboardType,
  callerJoinedClan,
  isOnline,
  // Simulated-presence primitives, exported for the dummy world-chat
  // scheduler (src/tcp/_dummyChat.js) so speaker choice can be a pure
  // function of the scheduled slot time.
  onlineNow,
  activityBucket
};

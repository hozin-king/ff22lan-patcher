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

// ---------------------------------------------------------------------------
// Bot cosmetics. EVERY id below was verified against the server data:
//  - bundles/clothes: config/exchange_store.json (named bundles) +
//    config/bundle_rewards.json (exact clothes) + config/items.json;
//  - avatars/skills: src/db/avatars.js catalogue (skill = innate level 6);
//  - head_pic/banner: heroic pairs from src/db/rank.js;
//  - emotes: protocol/CollectionEmote.csv (EP/gacha) + Dragon Fist /
//    Evil Dragon / Thunder from exchange_store + db/level milestones;
//  - weapon shows: Evo level 7 chains (handlers/_evo.js) and named
//    rank-token skins from exchange_store.json;
//  - shows categories by CollectionSubType (protocol/protos/COW.proto):
//    903 loot box, 904 backpack, 905 parachute, 906 skyboard,
//    908 vehicle skin, 910 pin, 911 flight, 912 group anim, 913 music.
//    Backpack/vehicle ids are the named exchange-store ones
//    (Ironthrasher/Beaston, Monster Truck - Imprinted Trap); the rest are
//    the highest-suffix ids of their category present in items.json.
//  - pets/pet skins: store_catalog.json pets (499 gems) + matching
//    131... skin ids present in items.json. Pet skill ids are NOT
//    invented (no proven catalogue), so skills stay empty.
// ---------------------------------------------------------------------------
const DUMMY_AVATARS = [ // [avatar_id, innate skill_id, skin_color]
  [102000015, 2206, 5], [102000024, 3806, 5], [102000011, 1206, 5],
  [101000013, 1906, 5], [102000022, 3406, 5], [102000025, 4006, 5],
  [102000031, 4706, 5], [102000023, 3606, 5], [101000022, 4406, 5],
  [101000017, 2606, 5], [101000019, 3106, 5], [101000023, 4806, 5],
  [102000012, 1506, 5], [101000006, 206, 5], [101000011, 1406, 5],
  [102000021, 3306, 5], [102000028, 4306, 5], [102000029, 4506, 5],
  [102000032, 4906, 5], [102000033, 5006, 5]
];
const DUMMY_BUNDLES = [ // [bundle_id, clothes...] roster order
  [710031007, 203001251, 204000883, 205000806, 211001200, 211001241], // Hiphop Gaze
  [710031008, 203001252, 204000884, 205000807, 211001201, 211001242], // Iced Glare
  [710000836, 203000952, 204000637, 205000577, 211000781, 211000815], // Toxic-Lime Python
  [710032023, 203001338, 204000954, 205000871, 211001295, 211001331, 214000133], // Vampire Malevolence
  [710031010, 203001254, 204000886, 205000809, 211001203, 211001243], // Silent Scrutiny
  [710000833, 203000941, 204000632, 205000572, 211000777, 211000808], // Deadly Glares
  [710032022, 203001339, 204000955, 205000872, 211001296, 211001332, 214000134], // Vampire Mischief
  [710000832, 203000958, 204000643, 205000583, 211000786, 211000824], // Rapper Overlord
  [710000823, 203000924, 204000615, 205000555, 211000793, 214000045], // Midnight Gangster
  [710000819, 203000927, 204000618, 205000558, 211000765, 211000796], // Rosy Smile
  [710000588, 211000515, 203000716, 204000454, 205000402], // Surgeon Bloodlust
  [710000794, 203000915, 204000606, 205000547, 211000712], // Blue Blaster
  [710000793, 203000903, 204000596, 205000539, 211000741], // Fearless Warrior
  [710000244, 211000167, 211000168, 203000368, 204000208, 205000173], // Arctic Blue
  [710000306, 211000230, 203000449, 204000257, 205000215], // Bandit
  [710000792, 203000904, 204000597, 205000540, 211000707, 211000742], // Sweet Asylum
  [710032029, 203001340, 204000956, 205000873, 211001297, 211001333], // Dawnlit Hitman
  [710032028, 203001341, 204000957, 205000874, 211001298, 211001334], // Dusklit Slayer
  [710032027, 203001332, 204000948, 205000865, 211001289, 211001326], // Ferocious Gunman
  [710000785, 203000884, 204000582, 205000525, 211000699, 211000728] // Iron Fortress
];
const DUMMY_RANK_PAIRS = [ // [banner_id, head_pic] heroic, src/db/rank.js
  [901000307, 902000333], [901000293, 902000317], [901000266, 902000292],
  [901000249, 902000273], [901000232, 902000238], [901000209, 902000218],
  [901000187, 902000218], [901000163, 902000181], [901000144, 902000181],
  [901000125, 902000129], [901000115, 902000129], [901000099, 902000069]
];
const DUMMY_EMOTES = [
  909000015, 909000063, 909000085, 909000002, 909000005, 909000031,
  909000040, 909000042, 909000043, 909000048, 909000054, 909000057,
  909000062, 909000070, 909000082, 909000084, 909000092, 909000097,
  909000131, 909000014
];
const DUMMY_WEAPON_SHOWS = [ // Evo level 7 + named rank-token skins
  907192407, 907192507, 907192607, 907192707, 907192807, 907192907,
  907193007, 907193107, 907102633, 907102731, 907102730, 907102632,
  907102520, 907102521, 907103219, 907103220, 907102001, 907102002,
  907102003, 907102016
];
const DUMMY_SHOWS_COMMON = [
  904031003, 908031003, 905047002, 906047006, 903047010, 910045001,
  911004701, 912047002, 913047011
];
const DUMMY_PASSIVES = [ // [source avatar_id, skill_id] catalogue passives
  [101000006, 206], [102000012, 1506], [101000011, 1406], [101000012, 1706],
  [102000013, 1806], [102000014, 2006], [101000014, 2106], [101000018, 2806],
  [102000019, 3006], [101000020, 3506], [102000021, 3306], [102000026, 4106],
  [102000028, 4306], [102000029, 4506], [102000030, 4606], [102000032, 4906],
  [102000033, 5006], [102000034, 5306], [102000016, 2306], [101000016, 2406],
  [102000017, 2706], [102000018, 2906]
];
const DUMMY_PETS = [ // [pet_id, skin_id, display name]
  [1300000101, 1310000103, 'Garuda'], [1300000119, 1310000121, 'Sinta'],
  [1300000118, 1310000122, 'Bima'], [1300000117, 1310000123, 'Putri'],
  [1300000115, 1310000115, 'Galih'], [1300000114, 1310000114, 'Dewi'],
  [1300000113, 1310000113, 'Fajar'], [1300000112, 1310000112, 'Laras'],
  [1300000091, 1310000095, 'Intan'], [1300000081, 1310000083, 'Bagus'],
  [1300000061, 1310000064, 'Andi'], [1300000051, 1310000054, 'Rina'],
  [1300000041, 1310000044, 'Yoga'], [1300000031, 1310000034, 'Maya'],
  [1300000021, 1310000024, 'Dimas'], [1300000011, 1310000013, 'Tania'],
  [1300000001, 1310000003, 'Rizki'], [1300000111, 1310000111, 'Nadia'],
  [1300000116, 1310000124, 'Sari'], [1300000120, 1310000125, 'Eko']
];
// Cumulative min-exp for levels 40..68 (src/db/level.js LEVEL_MIN_EXP),
// so dummy exp agrees with dummy level instead of sitting at 0.
const DUMMY_LEVEL_MIN_EXP = {
  40: 108092, 43: 147472, 45: 179126, 46: 196572, 47: 215368, 48: 235516,
  49: 257010, 50: 279860, 51: 304056, 52: 348318, 53: 394982, 54: 444044,
  55: 495508, 56: 549364, 57: 633756, 59: 813336, 60: 908522,
  62: 1180352, 64: 1476184, 68: 2281242
};

// BR_RANK_TIERS min-points from src/db/rank.js (rank 19 = Heroic >= 3200).
const DUMMY_RANK_MIN_POINTS = [0, 1100, 1200, 1300, 1400, 1500, 1600, 1725,
  1850, 1975, 2100, 2225, 2350, 2475, 2600, 2750, 2900, 3050, 3200];
function dummyRankFromPoints(points) {
  let rank = 1;
  DUMMY_RANK_MIN_POINTS.forEach((min, i) => { if (points >= min) rank = i + 1; });
  return rank;
}

function dummyCosmetics(rosterIndex) {
  const i = ((rosterIndex % 20) + 20) % 20;
  const [avatarId, innateSkill, skinColor] = DUMMY_AVATARS[i];
  const [bundleId, ...clothes] = DUMMY_BUNDLES[i];
  const [bannerId, headPic] = DUMMY_RANK_PAIRS[i % DUMMY_RANK_PAIRS.length];
  const emotes = [0, 1, 2, 3].map((slot) => ({
    slot_id: slot,
    emote_id: DUMMY_EMOTES[(i * 4 + slot) % DUMMY_EMOTES.length]
  }));
  const weaponShow = DUMMY_WEAPON_SHOWS[i % DUMMY_WEAPON_SHOWS.length];
  const shows = [weaponShow, ...DUMMY_SHOWS_COMMON];
  if (i % 2 === 1) shows[1] = 904031004; // Beaston Backpack alternate
  const passives = [0, 1, 2].map((k) => {
    let p = DUMMY_PASSIVES[(i * 3 + k) % DUMMY_PASSIVES.length];
    if (p[1] === innateSkill) {
      p = DUMMY_PASSIVES[(i * 3 + k + 7) % DUMMY_PASSIVES.length];
    }
    return p;
  });
  const [petId, petSkinId, petName] = DUMMY_PETS[i];
  return {
    avatarId, innateSkill, skinColor, bundleId, clothes, bannerId, headPic,
    emotes, weaponShow, shows, passives, petId, petSkinId, petName
  };
}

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
  const cos = dummyCosmetics(clanIndex * 5 + memberIndex);
  const skillSlots = new Array(16).fill(0);
  skillSlots[0] = cos.innateSkill;
  cos.passives.forEach(([, skillId], k) => { skillSlots[k + 1] = skillId; });
  const ownedIds = [...new Set([
    cos.avatarId, cos.bundleId, ...cos.clothes, cos.bannerId, cos.headPic,
    ...cos.emotes.map((e) => e.emote_id), ...cos.shows,
    ...cos.passives.map(([avatarId]) => avatarId),
    cos.petId, cos.petSkinId
  ])];
  return {
    uid,
    account_id: uid,
    open_id: '',
    open_id_type: 0,
    nickname: spec.nickname,
    account_type: 0,
    v_badge: false,
    region: region || 'ID',
    language: 1,
    level: spec.level,
    exp: (DUMMY_LEVEL_MIN_EXP[spec.level] || 0) + (uid % 997),
    rank: dummyRankFromPoints(pointsNow(spec, uid, nowMs)),
    max_rank: dummyRankFromPoints(pointsNow(spec, uid, nowMs)),
    cs_rank: dummyRankFromPoints(pointsNow(spec, uid, nowMs)),
    cs_max_rank: dummyRankFromPoints(pointsNow(spec, uid, nowMs)),
    cs_ranking_points: pointsNow(spec, uid, nowMs),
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
      avatar_id: cos.avatarId,
      skin_color: cos.skinColor,
      clothes: [...cos.clothes],
      banner_id: cos.bannerId,
      head_pic: cos.headPic,
      loadouts: [],
      slots: skillSlots,
      shows: [...cos.shows],
      emotes: { emotes: cos.emotes.map((e) => ({ ...e })) },
      pve_primary_weapon_skin: cos.weaponShow,
      pin_id: 910045001,
      game_bag_show: cos.shows[1]
    },
    profile: {
      profiles: [
        {
          avatar_id: cos.avatarId,
          unlocked_level: 8,
          skin_color: cos.skinColor,
          clothes: [...cos.clothes],
          equiped_skills: [
            { slot_id: 0, skill_id: cos.innateSkill },
            ...cos.passives.map(([, skillId], k) => ({
              slot_id: k + 1, skill_id: skillId
            }))
          ],
          is_selected: true
        },
        // Passive-skill source characters are owned too, so
        // normalizeAccountLoadout keeps slots 1..3 instead of dropping
        // skills it cannot prove ownership of.
        ...cos.passives.map(([avatarId, skillId]) => ({
          avatar_id: avatarId,
          unlocked_level: 6,
          skin_color: 5,
          clothes: [],
          equiped_skills: [{ slot_id: 0, skill_id: skillId }],
          is_selected: false
        }))
      ]
    },
    backpack: {
      items: ownedIds.map((id) => ({ id, cnt: 1, expire_time: 0 }))
    },
    selected_pet_id: cos.petId,
    pet_state: {
      selected_pet_id: cos.petId,
      pets: {
        [String(cos.petId)]: {
          id: cos.petId,
          name: cos.petName,
          level: 7,
          exp: 0,
          skin_id: cos.petSkinId,
          actions: [],
          skills: [],
          selected_skill_id: 0
        }
      }
    },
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
    region: region || 'ID',
    // Client ClanInfo.GetExtendTimeFromMiscellaneous LitJson-parses misc
    // and reads .Count; '' left JsonData uninitialized ->
    // InvalidOperationException (device log 18 Dec 2026). Valid JSON.
    misc: '{}',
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
  activityBucket,
  dummyCosmetics,
  dummyRankFromPoints
};

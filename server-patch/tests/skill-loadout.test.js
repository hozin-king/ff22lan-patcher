'use strict';

/**
 * Character active/passive skill + pet loadout repair.
 * Run AFTER applying the overlay onto a copy of the server tree:
 *
 *   node tests/skill-loadout.test.js
 *
 * Roots covered (Kas: "skill karakter tidak bisa digunakan", all modes):
 *   - GetBackpack copied avatar/clothes but not skill slots, leaving
 *     selected_items.slots zero/stale after login/unlock-all.
 *   - EquipSkill accepted 0/passive/unowned IDs in slot 0; the token then
 *     carried a non-empty list without the active skill and the match
 *     server silently rejected cmd 244.
 *   - GetSkills only returned already-equipped skills.
 *   - Queue/room/group repo-miss fallbacks dropped profile/skills/pet.
 *   - SelectPet wrote selected_pet_id only; LoginGetProfile read the
 *     never-populated account.pet.  SelectPetSkill/SelectPetSkin had no
 *     handler at all, RenamePet did not persist.
 *
 * Throwaway SQLite DB + real handlers/matchmaker token builder.  The Go
 * match server itself is not executed here; its cmd 244/245/246 routing
 * and ownership gate were audited statically from final.so.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
delete process.env.ALL_ITEMS_UNLOCKED;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-skill-loadout-'));
process.env.DB_FILE = path.join(tmpDir, 'lan.db');

const player = require('../src/db/player');
const { lookup } = require('../src/protocol/protos');
const getBackpack = require('../src/handlers/GetBackpack');
const getProfiles = require('../src/handlers/GetProfiles');
const getSkills = require('../src/handlers/GetSkills');
const selectProfile = require('../src/handlers/SelectProfile');
const equipSkill = require('../src/handlers/EquipSkill');
const unlockSkillSlot = require('../src/handlers/UnlockSkillSlot');
const chooseSlots = require('../src/handlers/ChooseSlots');
const loginGetProfile = require('../src/handlers/LoginGetProfile');
const getPetList = require('../src/handlers/GetPetList');
const selectPet = require('../src/handlers/SelectPet');
const renamePet = require('../src/handlers/RenamePet');
const selectPetSkill = require('../src/handlers/SelectPetSkill');
const selectPetSkin = require('../src/handlers/SelectPetSkin');
const chooseBanner = require('../src/handlers/ChooseBanner');
const chooseEmote = require('../src/handlers/ChooseEmote');
const chooseHeadPic = require('../src/handlers/ChooseHeadPic');
const chooseShow = require('../src/handlers/ChooseShow');
const chooseLoadout = require('../src/handlers/ChooseLoadout');
const changeClothes = require('../src/handlers/ChangeClothes');
const feedPet = require('../src/handlers/FeedPet');
const batchProfiles = require('../src/handlers/BatchGetSelectedProfiles');
const roomStart = require('../src/tcp/handlers/RoomStart');
const { getBus } = require('../src/bus/instance');
const matchmaker = require('../src/tcp/matchmaker');
const groups = require('../src/tcp/groups');
const rooms = require('../src/tcp/rooms');

const logger = { info() {}, warn() {}, error() {} };
const ctxFor = (account) => ({
  account,
  logger,
  localAddress: '192.168.1.50',
  savePlayer() { player.save(account); return account; }
});
const freshCtx = (uid) => ctxFor(player.getById(uid));
const profileOf = (account, avatarId) => account.profile.profiles
  .find((p) => Number(p.avatar_id) === Number(avatarId));
const skillAt = (profile, slotId) => {
  const entry = (profile.equiped_skills || [])
    .find((s) => Number(s.slot_id) === Number(slotId));
  return entry ? Number(entry.skill_id || 0) : null;
};
function tokenClaims(token) {
  const seg = String(token).split('.')[1];
  return JSON.parse(Buffer.from(
    seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64'
  ).toString('utf8'));
}
function roundTrip(typeName, obj) {
  const T = lookup(typeName);
  assert(T, `proto type ${typeName} must resolve`);
  const buf = Buffer.from(T.encode(T.fromObject(obj)).finish());
  return T.toObject(T.decode(buf), { longs: Number, defaults: true });
}
function grant(account, id, cnt = 1) {
  account.backpack = account.backpack || { items: [] };
  account.backpack.items.push({
    id, cnt, expire_time: 0, left_use_times: -1,
    history_owned_cnt: cnt, left_expire_time: 0, item_status: 1
  });
}

(async () => {
  // --- unlock-all account whose lobby slots are still zero --------------
  const acc = player.createFromLogin({ open_id: 'lan:skill-test', nickname: 'SkillTester' });
  acc.all_items_unlocked = true;
  acc.backpack = { items: [] };
  grant(acc, 1300000001); // pet
  grant(acc, 1310000004); // pet skin
  acc.selected_items = {
    ...(acc.selected_items || {}),
    avatar_id: 101000001,
    slots: new Array(16).fill(0)
  };
  player.save(acc);
  const uid = acc.uid;

  const profilesRes = getProfiles.handler({}, freshCtx(uid));
  assert(profilesRes.profiles.length >= 40, 'unlock-all profiles materialised');
  assert(profilesRes.profiles.every((p) => p.equiped_skills.length === 4),
    'every unlock-all profile has slot 0 + 3 passive slots');
  assert.strictEqual(
    roundTrip('CSGetProfileListRes', profilesRes).profiles.length,
    profilesRes.profiles.length, 'profile list protobuf round-trip');

  // Select DJ Alok (active 2206) without touching skill UI first.
  let ctx = freshCtx(uid);
  const selected = selectProfile.handler({ avatar_id: 102000015 }, ctx);
  assert.strictEqual(selected.profile.avatar_id, 102000015);
  assert.strictEqual(skillAt(selected.profile, 0), 2206, 'Alok active skill in slot 0');
  let stored = player.getById(uid);
  assert.deepStrictEqual(stored.selected_items.slots.slice(0, 4), [2206, 0, 0, 0],
    'selected_items.slots rebuilt on character select');

  // Equip three passives; duplicate moves instead of duplicating.
  await equipSkill.handler({ avatar_id: 102000015, skill_id: 106, slot_id: 1 }, freshCtx(uid));
  await equipSkill.handler({ avatar_id: 102000015, skill_id: 206, slot_id: 2 }, freshCtx(uid));
  await equipSkill.handler({ avatar_id: 102000015, skill_id: 1406, slot_id: 3 }, freshCtx(uid));
  await equipSkill.handler({ avatar_id: 102000015, skill_id: 106, slot_id: 2 }, freshCtx(uid));
  stored = player.getById(uid);
  let alok = profileOf(stored, 102000015);
  assert.deepStrictEqual(
    [skillAt(alok, 0), skillAt(alok, 1), skillAt(alok, 2), skillAt(alok, 3)],
    [2206, 0, 106, 1406], 'duplicate passive moved, not duplicated');
  await equipSkill.handler({ avatar_id: 102000015, skill_id: 106, slot_id: 1 }, freshCtx(uid));
  await equipSkill.handler({ avatar_id: 102000015, skill_id: 206, slot_id: 2 }, freshCtx(uid));

  // Slot 0 cannot be emptied/overwritten; invalid passive is refused.
  await equipSkill.handler({ avatar_id: 102000015, skill_id: 0, slot_id: 0 }, freshCtx(uid));
  await equipSkill.handler({ avatar_id: 102000015, skill_id: 106, slot_id: 0 }, freshCtx(uid));
  await equipSkill.handler({ avatar_id: 102000015, skill_id: 999999, slot_id: 3 }, freshCtx(uid));
  stored = player.getById(uid);
  alok = profileOf(stored, 102000015);
  assert.deepStrictEqual(
    [skillAt(alok, 0), skillAt(alok, 1), skillAt(alok, 2), skillAt(alok, 3)],
    [2206, 106, 206, 1406], 'active + passive loadout protected');
  assert.deepStrictEqual(stored.selected_items.slots.slice(0, 4),
    [2206, 106, 206, 1406], 'selected slots follow equip');

  // GetSkills returns owned-but-unequipped skills too, without 0/starter.
  const skillsRes = getSkills.handler({}, freshCtx(uid));
  for (const id of [106, 206, 1406, 2206, 3806, 4806]) {
    assert(skillsRes.skills.includes(id), `owned skill ${id} listed`);
  }
  assert(!skillsRes.skills.includes(0), 'no zero skill');
  assert(!skillsRes.skills.includes(101000001), 'starter avatar ID is not a skill');
  assert.strictEqual(new Set(skillsRes.skills).size, skillsRes.skills.length, 'no duplicates');
  roundTrip('CSGetSkillListRes', skillsRes);

  // GetBackpack must not regress slots; ChooseSlots cannot overwrite 0..3.
  const backpack = getBackpack.handler({}, freshCtx(uid));
  assert.strictEqual(backpack.selected_items.avatar_id, 102000015);
  assert.deepStrictEqual(backpack.selected_items.slots.slice(0, 4),
    [2206, 106, 206, 1406], 'GetBackpack keeps skill slots');
  const chosen = chooseSlots.handler(
    { slots: [999, 888, 777, 666, 555000111] }, freshCtx(uid));
  assert.deepStrictEqual(chosen.items.slots.slice(0, 5),
    [2206, 106, 206, 1406, 555000111],
    'ChooseSlots preserves skill slots, accepts collection slot >=4');

  // --- token carries the same loadout in every mode ---------------------
  const modes = [
    ['BR', { map_id: 1, game_mode: 1, match_mode: 1, group_mode: 3 }],
    ['BR Ranked', { map_id: 1, game_mode: 1, match_mode: 2, group_mode: 3 }],
    ['CS', { map_id: 1, game_mode: 15, match_mode: 1, group_mode: 3 }],
    ['CS Ranked', { map_id: 1, game_mode: 15, match_mode: 6, group_mode: 3 }],
    ['Training', { map_id: 7, game_mode: 23, match_mode: 5, group_mode: 0 }],
    ['TDM', { map_id: 1, game_mode: 24, match_mode: 1, group_mode: 3 }],
    ['Lone Wolf', { map_id: 11, game_mode: 43, match_mode: 1, group_mode: 0 }],
    ['Custom Room', { map_id: 1, game_mode: 15, match_mode: 3, group_mode: 3 }]
  ];
  for (const [name, mode] of modes) {
    const claims = tokenClaims(matchmaker.buildPrepareToken(
      player.getById(uid), 9001, 1, mode));
    assert.strictEqual(claims.show.avatar, 102000015, `${name} avatar`);
    assert.deepStrictEqual(claims.show.skills, [2206, 106, 206, 1406],
      `${name} token skills`);
    assert.deepStrictEqual(claims.show.slots.slice(0, 4), [2206, 106, 206, 1406],
      `${name} token slots agree with skills`);
  }

  // Queue snapshot repo-miss fallback keeps profile/skills/pet.
  const snapshot = matchmaker.accountSnapshot(player.getById(uid));
  const restored = matchmaker.accountFromSnapshot(snapshot);
  let claims = tokenClaims(matchmaker.buildPrepareToken(
    restored, 9002, 1, modes[0][1]));
  assert.deepStrictEqual(claims.show.skills, [2206, 106, 206, 1406],
    'queue snapshot fallback skills');
  const bareSnapshot = { ...snapshot, profile: null };
  claims = tokenClaims(matchmaker.buildPrepareToken(
    matchmaker.accountFromSnapshot(bareSnapshot), 9003, 1, modes[2][1]));
  assert.deepStrictEqual(claims.show.skills, [2206, 106, 206, 1406],
    'avatar+skills snapshot fallback skills');

  // Switching character clears the previous character's passives from
  // selected slots/token; switching back restores Alok's own loadout.
  selectProfile.handler({ avatar_id: 102000024 }, freshCtx(uid)); // Chrono 3806
  stored = player.getById(uid);
  assert.deepStrictEqual(stored.selected_items.slots.slice(0, 4), [3806, 0, 0, 0],
    'no stale Alok passives on Chrono');
  claims = tokenClaims(matchmaker.buildPrepareToken(stored, 9004, 1, modes[0][1]));
  assert.deepStrictEqual(claims.show.skills, [3806], 'Chrono token has only Chrono skill');
  selectProfile.handler({ avatar_id: 102000015 }, freshCtx(uid));
  stored = player.getById(uid);
  assert.deepStrictEqual(stored.selected_items.slots.slice(0, 4),
    [2206, 106, 206, 1406], 'Alok loadout restored');

  // Failed select keeps the current character selected.
  const failed = selectProfile.handler({ avatar_id: 102000008 }, freshCtx(uid));
  assert.strictEqual(failed.profile.avatar_id, 102000015,
    'blocked/unknown select does not clear selection');

  // Awakened pair shares passive slots.
  selectProfile.handler({ avatar_id: 101000006 }, freshCtx(uid)); // Kelly 206
  await equipSkill.handler({ avatar_id: 101000006, skill_id: 106, slot_id: 1 }, freshCtx(uid));
  stored = player.getById(uid);
  assert.strictEqual(skillAt(profileOf(stored, 101000015), 1), 106,
    'Awakened Kelly passive synced');
  selectProfile.handler({ avatar_id: 101000015 }, freshCtx(uid));
  stored = player.getById(uid);
  assert.deepStrictEqual(stored.selected_items.slots.slice(0, 4), [2506, 106, 0, 0],
    'Awakened Kelly active + shared passive');
  selectProfile.handler({ avatar_id: 102000015 }, freshCtx(uid));

  // --- non-unlock-all: paid slot unlock + owned passive -----------------
  const acc2 = player.createFromLogin({ open_id: 'lan:skill-paid', nickname: 'PaidSlots' });
  acc2.coins = 100000;
  acc2.gems = 1000;
  acc2.backpack = { items: [] };
  grant(acc2, 102000015); // Alok
  grant(acc2, 101000005); // Olivia
  acc2.profile = {
    profiles: [
      {
        avatar_id: 102000015, unlocked_level: 6, skin_color: 5, clothes: [],
        equiped_skills: [{ slot_id: 0, skill_id: 0 }], is_selected: true
      },
      {
        avatar_id: 101000005, unlocked_level: 6, skin_color: 5, clothes: [],
        equiped_skills: [{ slot_id: 0, skill_id: 106 }], is_selected: false
      }
    ]
  };
  acc2.selected_items = { avatar_id: 102000015, slots: new Array(16).fill(0) };
  player.save(acc2);
  const unlockRes = await unlockSkillSlot.handler(
    { avatar_id: 102000015, slot_id: 2, currency_type: 1 }, freshCtx(acc2.uid));
  assert.strictEqual(unlockRes.change_data.coins_delta, -7000,
    'slot 1+2 unlock cost charged once');
  await equipSkill.handler(
    { avatar_id: 102000015, skill_id: 106, slot_id: 1 }, freshCtx(acc2.uid));
  await equipSkill.handler(
    { avatar_id: 102000015, skill_id: 3806, slot_id: 2 }, freshCtx(acc2.uid));
  stored = player.getById(acc2.uid);
  alok = profileOf(stored, 102000015);
  assert.deepStrictEqual(
    [skillAt(alok, 0), skillAt(alok, 1), skillAt(alok, 2)],
    [2206, 106, 0], 'paid slots open; unowned Chrono passive refused');
  assert.deepStrictEqual(stored.selected_items.slots.slice(0, 3), [2206, 106, 0]);

  // --- pet selection/name/skill/skin persist everywhere -----------------
  await selectPet.handler({ pet_id: 1300000001, is_selected: true }, freshCtx(uid));
  await renamePet.handler({ pet_id: 1300000001, name: 'Bimo' }, freshCtx(uid));
  await selectPetSkill.handler(
    { pet_id: 1300000001, skill_id: 12345 }, freshCtx(uid));
  await selectPetSkin.handler(
    { pet_id: 1300000001, skin_id: 1310000004, is_selected: true }, freshCtx(uid));
  const petList = getPetList.handler({}, freshCtx(uid));
  const pet = petList.pets.find((p) => p.id === 1300000001);
  assert(pet && pet.is_selected, 'selected pet marked in GetPetList');
  assert.strictEqual(pet.name, 'Bimo', 'pet name persisted');
  assert.strictEqual(pet.skin_id, 1310000004, 'pet skin persisted');
  assert.strictEqual(pet.selected_skill_id, 12345, 'pet skill persisted');
  assert.deepStrictEqual(pet.skills, [{ skill_id: 12345, skill_level: 1 }]);
  assert(petList.skills.some((s) => s.pet_id === 1300000001 && s.skill_id === 12345),
    'top-level pet skill list populated');
  assert(petList.skins.some((s) => s.skin_id === 1310000004 && s.is_selected),
    'selected pet skin shape');
  roundTrip('CSGetPetListRes', petList);

  const loginProfile = await loginGetProfile.handler({}, freshCtx(uid));
  assert.strictEqual(loginProfile.pet_info.id, 1300000001,
    'LoginGetProfile pet matches SelectPet');
  assert.strictEqual(loginProfile.pet_info.name, 'Bimo');
  assert(loginProfile.skill_res.skills.includes(2206), 'login skill list has Alok');
  roundTrip('LoginProfileRes', loginProfile);

  claims = tokenClaims(matchmaker.buildPrepareToken(
    player.getById(uid), 9005, 1, modes[0][1]));
  assert.strictEqual(claims.show.pet_id, 1300000001, 'token pet id');
  assert.strictEqual(claims.show.pet_skill_id, 12345, 'token pet skill id');
  assert.strictEqual(claims.pet.name, 'Bimo', 'token pet record');

  // Group/room member records carry loadout + pet for repo-miss handoff.
  const group = await groups.create(player.getById(uid), {
    group_mode: 3, game_mode: 15, map_ids: [1]
  });
  const member = group.members[0];
  assert.deepStrictEqual(member.skills, [2206, 106, 206, 1406],
    'group member record skills');
  assert.strictEqual(groups.toMemberInfo(member, [1]).pet_info.id, 1300000001,
    'group member pet_info');
  const room = await rooms.create(player.getById(uid), {
    room_name: 'SkillRoom', map_id: 1, game_mode: 15, group_mode: 3,
    max_member_num: 8, room_type: 1
  });
  assert.deepStrictEqual(room.members[0].skills, [2206, 106, 206, 1406],
    'room member record skills');
  assert.strictEqual(room.members[0].selected_pet_id, 1300000001,
    'room member record pet');

  // --- pet display: wire shape, group sync, profile, token, deselect ---
  // tcp.PetInfo (skin_id=5) vs proto.PetInfo (is_selected=5, skin_id=6,
  // selected_skill_id=9): the encoded bytes must carry BOTH layouts, or
  // is_selected/selected_skill_id are silently dropped by the encoder.
  const wireList = roundTrip('CSGetPetListRes', petList);
  const wirePet = wireList.pets.find((p) => p.id === 1300000001);
  assert.strictEqual(wirePet.skin_id, 1310000004,
    'wire field5 = skin (tcp layout / proto is_selected marker)');
  assert.strictEqual(wirePet.skin_id_proto, 1310000004,
    'wire field6 = skin (proto layout)');
  assert.strictEqual(wirePet.selected_skill_id, 12345,
    'wire field9 = selected pet skill (proto layout)');
  const wireLogin = roundTrip('LoginProfileRes', loginProfile);
  assert.strictEqual(wireLogin.pet_info.id, 1300000001, 'login pet wire id');
  assert.strictEqual(wireLogin.pet_info.skin_id_proto, 1310000004,
    'login pet wire skin field6');
  assert.strictEqual(wireLogin.pet_info.selected_skill_id, 12345,
    'login pet wire skill field9');

  // Profile/show card pet_info (field 8) was never filled.
  const personalShow = require('../src/handlers/GetPlayerPersonalShow');
  const showRes = await personalShow.handler(
    { account_id: uid }, freshCtx(uid));
  assert.strictEqual(showRes.pet_info.id, 1300000001,
    'personal show pet_info filled');
  assert.strictEqual(
    roundTrip('AccountPersonalShowInfo', showRes).pet_info.skin_id_proto,
    1310000004, 'personal show pet wire skin');

  // Token pet loadout in every mode (BR/CS/Lone Wolf/Training/custom):
  // the signed claims are the only pet path into the match handoff.
  for (const [name, mode] of modes) {
    const c = tokenClaims(matchmaker.buildPrepareToken(
      player.getById(uid), 9006, 1, mode));
    assert.strictEqual(c.show.pet_id, 1300000001, `${name} token pet_id`);
    assert.strictEqual(c.show.pet_skin_id, 1310000004,
      `${name} token pet_skin_id`);
    assert.strictEqual(c.show.pet_skill_id, 12345,
      `${name} token pet_skill_id`);
    assert.strictEqual(c.pet.id, 1300000001, `${name} token pet record`);
  }

  // Group snapshot sync: deselect + reselect over HTTP must reach the
  // lobby group member record (it was frozen at create/join), and an
  // explicit deselect must stick instead of resurrecting from the legacy
  // selected_pet_id field.
  await selectPet.handler(
    { pet_id: 1300000001, is_selected: false }, freshCtx(uid));
  stored = player.getById(uid);
  assert.strictEqual(stored.selected_pet_id || 0, 0,
    'deselect sticks in stored account');
  assert.strictEqual(stored.pet_state.selected_pet_id, 0,
    'deselect sticks in pet_state');
  let groupNow = await groups.getByAccount(uid);
  assert.strictEqual(
    groups.toMemberInfo(groupNow.members[0], [1]).pet_info, undefined,
    'group member pet cleared on deselect');
  const noPetLogin = await loginGetProfile.handler({}, freshCtx(uid));
  assert.strictEqual(noPetLogin.pet_info.id, 0,
    'login pet empty after deselect');
  await selectPet.handler(
    { pet_id: 1300000001, is_selected: true }, freshCtx(uid));
  groupNow = await groups.getByAccount(uid);
  const memberPet = groups.toMemberInfo(groupNow.members[0], [1]).pet_info;
  assert.strictEqual(memberPet.id, 1300000001,
    'group member pet refreshed on reselect');
  assert.strictEqual(memberPet.skin_id, 1310000004,
    'group member pet skin refreshed');
  assert.strictEqual(memberPet.name, 'Bimo',
    'group member pet name refreshed');
  roundTrip('tcp.GroupInfo', groups.toGroupInfo(groupNow));

  // --- lobby echoes must not resurrect stale/zero skill slots ----------
  // Stock Choose*/ChangeClothes/ChooseLoadout returned selected_items
  // verbatim: an account whose stored slots were still zero/stale got
  // them echoed back to the lobby even though the profile was repaired.
  stored = player.getById(uid);
  stored.selected_items.slots = new Array(16).fill(0);
  player.save(stored);
  for (const [name, res] of [
    ['ChooseBanner', chooseBanner.handler({ banner_id: 901000036 }, freshCtx(uid))],
    ['ChooseHeadPic', chooseHeadPic.handler({ head_pic: 902000011 }, freshCtx(uid))],
    ['ChooseShow', chooseShow.handler({ shows: [] }, freshCtx(uid))],
    ['ChooseEmote', chooseEmote.handler({ slot_id: 1, emote_id: 909000001 }, freshCtx(uid))],
    ['ChooseLoadout', chooseLoadout.handler({ loadouts: [] }, freshCtx(uid))]
  ]) {
    assert.deepStrictEqual(res.items.slots.slice(0, 4), [2206, 106, 206, 1406],
      `${name} echoes repaired skill slots, not stale zeroes`);
    assert.strictEqual(res.items.avatar_id, 102000015, `${name} avatar`);
  }
  const clothesRes = changeClothes.handler(
    { avatar_id: 102000015, clothes: [203000001], skin_color: 5 }, freshCtx(uid));
  assert.strictEqual(skillAt(clothesRes.profile, 0), 2206,
    'ChangeClothes profile carries active skill');
  stored = player.getById(uid);
  assert.deepStrictEqual(stored.selected_items.slots.slice(0, 4),
    [2206, 106, 206, 1406], 'ChangeClothes keeps selected skill slots');

  // --- FeedPet / BatchGetSelectedProfiles were generic Empty stubs -----
  const fed = await feedPet.handler(
    { pet_id: 1300000001, food_id: 0, food_num: 1 }, freshCtx(uid));
  assert(fed.old_level > 0 && fed.new_level === fed.old_level,
    'FeedPet reports current pet level instead of stub zeroes');
  assert.strictEqual(fed.new_exp, fed.old_exp, 'FeedPet exp not reset');
  roundTrip('CSFeedPetRes', fed);
  const batch = await batchProfiles.handler(
    { account_ids: [uid, 424242424] }, freshCtx(uid));
  assert.strictEqual(batch.profiles.length, 1, 'batch skips unknown ids');
  assert.strictEqual(batch.profiles[0].account_id, uid);
  assert.strictEqual(batch.profiles[0].avatar_profile.avatar_id, 102000015,
    'batch profile is the selected character');
  assert.strictEqual(skillAt(batch.profiles[0].avatar_profile, 0), 2206,
    'batch profile carries active skill');
  roundTrip('CSBatchGetProfileRes', batch);

  // --- custom-room host token must not use the stale gateway cache -----
  // SelectProfile saved Alok to the repo but (pre-fix) never published
  // player.updated, and RoomStart minted the host token from ctx.account
  // verbatim: switching character then starting a room carried the OLD
  // character/skills.  RoomStart now reloads the host from the repo,
  // exactly like every other member and the queue formMatch path.
  const bus = getBus();
  assert(bus, 'embedded bus present for room-start capture');
  const pushes = [];
  const origPublish = bus.publishPS.bind(bus);
  bus.publishPS = async (type, payloadType, obj) => {
    if (type === 'gw.push') pushes.push(obj);
    return origPublish(type, payloadType, obj);
  };
  try {
    await rooms.leave(uid).catch(() => null);
    const hostRoom = await rooms.create(player.getById(uid), {
      room_name: 'StaleHostRoom', map_id: 1, game_mode: 15, group_mode: 3,
      max_member_num: 8, room_type: 1
    });
    const staleHost = player.getById(uid);
    staleHost.selected_items = {
      ...staleHost.selected_items, avatar_id: 102000024,
      slots: [3806, 0, 0, 0, ...new Array(12).fill(0)]
    };
    staleHost.profile = { profiles: [{
      avatar_id: 102000024, unlocked_level: 6, skin_color: 5, clothes: [],
      equiped_skills: [{ slot_id: 0, skill_id: 3806 }], is_selected: true
    }] };
    await roomStart.handler({ room_id: hostRoom.id }, {
      account: staleHost, logger, localAddress: '192.168.1.50',
      savePlayer() { return staleHost; }
    });
    const suss = pushes.filter((x) => Number(x.target_account_id) === uid
      && x.cmd === 16).pop();
    assert(suss, 'room start suss pushed to host');
    const Suss = lookup('MatchmakingSussNtf');
    const sussObj = Suss.toObject(Suss.decode(suss.content),
      { longs: Number, defaults: true });
    claims = tokenClaims(sussObj.prepare_token);
    assert.strictEqual(claims.show.avatar, 102000015,
      'room host token avatar from repo, not stale gateway cache');
    assert.deepStrictEqual(claims.show.skills, [2206, 106, 206, 1406],
      'room host token skills from repo');
    assert.strictEqual(claims.show.pet_id, 1300000001,
      'room host token pet from repo');
  } finally {
    bus.publishPS = origPublish;
  }

  console.log('skill-loadout.test.js: ALL PASS');
  console.log(
    '  alok=[2206,106,206,1406] modes=BR,BR-Ranked,CS,CS-Ranked,Training,TDM,LoneWolf,Room '
    + 'snapshotFallback=1 paidSlots=1 awakenedSync=1 pet=1300000001/12345'
  );
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

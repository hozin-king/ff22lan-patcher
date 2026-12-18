'use strict';

/**
 * Shared character-skill / pet loadout repair.
 *
 * Root cause this guards against: the lobby could present one avatar while
 * selected_items.slots still contained zeroes (or the previous character's
 * skills).  The match token then carried a non-empty skill list that did not
 * contain the active skill, and the Go match server silently rejected cmd
 * 244.  Every entry point that can expose or hand off a loadout therefore
 * normalises through this module instead of copying fragments by hand.
 *
 * Skill IDs are taken only from db/avatars' catalogue.  Pet defaults:
 * device log 18 Dec 2026 showed a selected pet (1300000119) with
 * pet_skin_id=0 / pet_skill_id=0 on EVERY path (LoginGetProfile,
 * GetPlayerPersonalShow, GetPetList, MatchmakingStart) and the client
 * never sent SelectPetSkin/SelectPetSkill -- GetPetList shipped every
 * skin with pet_id=0/is_selected=false and an empty skills list, so
 * there was nothing selectable to persist.  normalizePetState now
 * defaults the SELECTED pet's skin (known pet->skin pairing below,
 * the same pairs dummy accounts already ship; structural first-skin-
 * in-block fallback for old-style pets) and selected skill (see
 * defaultPetSkillId) when unset, unless the player explicitly
 * deselected the skin (skin_deselected flag from SelectPetSkin).
 * A real client SelectPetSkin/SelectPetSkill always overwrites.
 */

const {
  AVATAR_SPECS,
  BLOCKED_AVATARS,
  STARTER_AVATARS,
  ensureAvatarProfile,
  ensureProfileContainers,
  getAvatarSpec,
  isAvatarId
} = require('../db/avatars');
const { syncAllLinkedAvatarSkillSlots } = require('./_avatarSkills');

const SKILL_BY_ID = new Map();
const AVATAR_BY_SKILL_ID = new Map();
for (const [avatarKey, spec] of Object.entries(AVATAR_SPECS)) {
  const avatarId = Number(avatarKey);
  const skillId = Number(spec && spec.skillId || 0);
  if (!avatarId || !skillId || STARTER_AVATARS.has(avatarId)) continue;
  SKILL_BY_ID.set(skillId, { avatarId, skillId });
  AVATAR_BY_SKILL_ID.set(skillId, avatarId);
  // Older records / clients can carry a lower-level variant of the same
  // character skill (group*100+1..5).  Treat those as the same owned skill,
  // but normalise equipped entries to the catalogue level-6 ID the match
  // server's lookup table understands.
  const group = Math.floor(skillId / 100);
  if (group > 0 && skillId === group * 100 + 6) {
    for (let level = 1; level <= 5; level += 1) {
      const variant = group * 100 + level;
      if (!SKILL_BY_ID.has(variant)) {
        SKILL_BY_ID.set(variant, { avatarId, skillId });
      }
    }
  }
}

function num(value) {
  const n = Number(value || 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function isUnlockAll(account) {
  return !!(account && account.all_items_unlocked)
    || String(process.env.ALL_ITEMS_UNLOCKED || '0') === '1';
}

function backpackIds(account) {
  const ids = new Set();
  const items = account && account.backpack && Array.isArray(account.backpack.items)
    ? account.backpack.items
    : [];
  for (const item of items) {
    const id = num(item && item.id);
    if (id > 0 && num(item && item.cnt) !== 0) ids.add(id);
  }
  return ids;
}

function profilesOf(account) {
  if (!account || typeof account !== 'object') return [];
  return ensureProfileContainers(account);
}

function findProfile(account, avatarId) {
  const id = num(avatarId);
  return profilesOf(account).find((p) => num(p && p.avatar_id) === id) || null;
}

function ownsAvatar(account, avatarId) {
  const id = num(avatarId);
  if (!id || BLOCKED_AVATARS.has(id) || !getAvatarSpec(id)) return false;
  if (STARTER_AVATARS.has(id) || isUnlockAll(account)) return true;
  if (findProfile(account, id)) return true;
  return backpackIds(account).has(id);
}

function canonicalSkillId(skillId) {
  const hit = SKILL_BY_ID.get(num(skillId));
  return hit ? hit.skillId : 0;
}

function isKnownSkillId(skillId) {
  return canonicalSkillId(skillId) > 0;
}

function ownedSkillIds(account) {
  const out = new Set();
  if (!account) return [];
  if (isUnlockAll(account)) {
    for (const [avatarKey, spec] of Object.entries(AVATAR_SPECS)) {
      const avatarId = Number(avatarKey);
      if (!BLOCKED_AVATARS.has(avatarId) && !STARTER_AVATARS.has(avatarId)) {
        const skillId = canonicalSkillId(spec && spec.skillId);
        if (skillId) out.add(skillId);
      }
    }
  }
  for (const profile of profilesOf(account)) {
    const avatarId = num(profile && profile.avatar_id);
    const spec = getAvatarSpec(avatarId);
    if (spec && !STARTER_AVATARS.has(avatarId)) {
      const skillId = canonicalSkillId(spec.skillId);
      if (skillId) out.add(skillId);
    }
    for (const entry of Array.isArray(profile && profile.equiped_skills)
      ? profile.equiped_skills : []) {
      const skillId = canonicalSkillId(entry && entry.skill_id);
      if (skillId) out.add(skillId);
    }
  }
  for (const itemId of backpackIds(account)) {
    const spec = getAvatarSpec(itemId);
    if (spec && !STARTER_AVATARS.has(itemId)) {
      const skillId = canonicalSkillId(spec.skillId);
      if (skillId) out.add(skillId);
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

function ownsSkill(account, skillId) {
  const canonical = canonicalSkillId(skillId);
  return !!canonical && ownedSkillIds(account).includes(canonical);
}

function ensureOwnedAvatarProfile(account, avatarId, opts = {}) {
  const id = num(avatarId);
  if (!ownsAvatar(account, id)) return null;
  const { profile } = ensureAvatarProfile(account, id, opts);
  if (profile) normalizeProfile(account, profile, opts);
  return profile;
}

function normalizeProfile(account, profile, opts = {}) {
  if (!account || !profile) return profile;
  const avatarId = num(profile.avatar_id);
  profile.avatar_id = avatarId;
  const spec = getAvatarSpec(avatarId);
  const innateSkillId = spec ? num(spec.skillId) : avatarId;
  const owned = new Set(ownedSkillIds(account));
  const bySlot = new Map();

  for (const raw of Array.isArray(profile.equiped_skills) ? profile.equiped_skills : []) {
    const slotId = num(raw && raw.slot_id);
    if (slotId < 0 || slotId > 3 || bySlot.has(slotId)) continue;
    bySlot.set(slotId, num(raw && raw.skill_id));
  }

  // Slot 0 is the character's own skill.  It must never be left at zero or
  // overwritten by a passive/other character skill: that exact state makes
  // the match server reject the active-skill command.
  bySlot.set(0, innateSkillId);

  const usedPassive = new Set();
  for (let slotId = 1; slotId <= 3; slotId += 1) {
    if (!bySlot.has(slotId)) continue;
    let skillId = canonicalSkillId(bySlot.get(slotId));
    if (!skillId || skillId === canonicalSkillId(innateSkillId)
        || usedPassive.has(skillId)
        || (!owned.has(skillId) && !opts.trustEquippedSkills)) {
      skillId = 0;
    }
    if (skillId) usedPassive.add(skillId);
    bySlot.set(slotId, skillId);
  }

  if (opts.openPassiveSlots || isUnlockAll(account)) {
    for (let slotId = 1; slotId <= 3; slotId += 1) {
      if (!bySlot.has(slotId)) bySlot.set(slotId, 0);
    }
  }

  profile.equiped_skills = Array.from(bySlot.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([slot_id, skill_id]) => ({ slot_id, skill_id }));
  if (!Array.isArray(profile.clothes) && spec) profile.clothes = [...spec.clothes];
  if (!num(profile.unlocked_level)) profile.unlocked_level = 1;
  if (profile.skin_color == null && spec) profile.skin_color = spec.skinColor;
  return profile;
}

function selectedProfile(account) {
  const profiles = profilesOf(account).filter(
    (p) => p && !BLOCKED_AVATARS.has(num(p.avatar_id))
  );
  if (!profiles.length) return null;
  const selected = profiles.filter((p) => p.is_selected);
  if (selected.length === 1) return selected[0];
  const wantedAvatar = num(account && account.selected_items
    && account.selected_items.avatar_id);
  const chosen = profiles.find((p) => num(p.avatar_id) === wantedAvatar)
    || selected[0]
    || profiles[0];
  for (const profile of profilesOf(account)) {
    profile.is_selected = profile === chosen;
  }
  return chosen;
}

function syncSelectedItems(account, profile) {
  if (!account || !profile) return null;
  account.selected_items = account.selected_items || {};
  const selected = account.selected_items;
  selected.avatar_id = num(profile.avatar_id);
  selected.skin_color = num(profile.skin_color);
  selected.clothes = Array.isArray(profile.clothes) ? [...profile.clothes] : [];

  const previous = Array.isArray(selected.slots) ? selected.slots : [];
  const slots = new Array(Math.max(16, previous.length)).fill(0);
  // Indices >=4 are collection/dress-up slots, not character skills; keep
  // them.  Indices 0..3 are rebuilt from scratch so a previous character's
  // passive skills can never leak into the next character/match.
  for (let i = 4; i < previous.length; i += 1) slots[i] = num(previous[i]);
  for (const entry of Array.isArray(profile.equiped_skills)
    ? profile.equiped_skills : []) {
    const slotId = num(entry && entry.slot_id);
    if (slotId >= 0 && slotId <= 3) slots[slotId] = num(entry && entry.skill_id);
  }
  selected.slots = slots;
  return selected;
}

function normalizeAccountLoadout(account, opts = {}) {
  if (!account || typeof account !== 'object') return null;
  const profiles = profilesOf(account);

  if (isUnlockAll(account) && opts.ensureUnlockAllProfiles) {
    for (const avatarKey of Object.keys(AVATAR_SPECS)) {
      const avatarId = Number(avatarKey);
      if (!BLOCKED_AVATARS.has(avatarId)) {
        ensureAvatarProfile(account, avatarId, { unlockLevel: 6 });
      }
    }
  }

  for (const profile of profiles) normalizeProfile(account, profile, opts);
  syncAllLinkedAvatarSkillSlots(profiles);
  // Linked awakened profiles share passive slots; re-normalise after the
  // copy so duplicates/invalid IDs cannot be reintroduced by the partner.
  for (const profile of profiles) normalizeProfile(account, profile, opts);

  const selected = selectedProfile(account);
  if (selected) syncSelectedItems(account, selected);
  normalizePetState(account);
  return selected;
}

function profileSkillIds(profile) {
  if (!profile) return [];
  const avatarId = num(profile.avatar_id);
  if (STARTER_AVATARS.has(avatarId)) {
    // Eva/Adam's catalogue "skill" is the avatar ID itself, not a usable
    // character skill.  Sending it in show.skills only poisons the match
    // server's ownership gate.
    return (Array.isArray(profile.equiped_skills) ? profile.equiped_skills : [])
      .filter((entry) => num(entry && entry.slot_id) > 0)
      .map((entry) => canonicalSkillId(entry && entry.skill_id))
      .filter(Boolean);
  }
  const seen = new Set();
  const out = [];
  const entries = (Array.isArray(profile.equiped_skills)
    ? profile.equiped_skills : [])
    .slice()
    .sort((a, b) => num(a && a.slot_id) - num(b && b.slot_id));
  for (const entry of entries) {
    const skillId = canonicalSkillId(entry && entry.skill_id);
    if (skillId && !seen.has(skillId)) {
      seen.add(skillId);
      out.push(skillId);
    }
  }
  return out;
}

function loadoutSnapshot(account) {
  const profile = normalizeAccountLoadout(account);
  const selected = account && account.selected_items || {};
  const pet = selectedPetInfo(account);
  return {
    avatar_id: num(selected.avatar_id),
    skin_color: num(selected.skin_color),
    clothes: Array.isArray(selected.clothes) ? [...selected.clothes] : [],
    head_pic: num(selected.head_pic),
    banner_id: num(selected.banner_id),
    slots: Array.isArray(selected.slots) ? [...selected.slots] : [],
    shows: Array.isArray(selected.shows) ? [...selected.shows] : [],
    emotes: selected.emotes || null,
    profile: profile ? JSON.parse(JSON.stringify(profile)) : null,
    skills: profileSkillIds(profile),
    selected_pet_id: pet ? pet.id : 0,
    pet,
    pet_state: account && account.pet_state
      ? JSON.parse(JSON.stringify(account.pet_state)) : null
  };
}

function accountFromLoadoutSnapshot(snapshot) {
  const snap = snapshot || {};
  const account = {
    uid: num(snap.uid || snap.account_id),
    account_id: num(snap.account_id || snap.uid),
    nickname: snap.nickname || 'Player',
    region: snap.region || '',
    role: num(snap.role),
    exp: num(snap.exp),
    rank: num(snap.rank),
    ranking_points: num(snap.ranking_points),
    cs_rank: num(snap.cs_rank),
    cs_ranking_points: num(snap.cs_ranking_points),
    selected_items: {
      avatar_id: num(snap.selected_items && snap.selected_items.avatar_id),
      skin_color: num(snap.selected_items && snap.selected_items.skin_color),
      head_pic: num(snap.selected_items && snap.selected_items.head_pic),
      banner_id: num(snap.selected_items && snap.selected_items.banner_id),
      clothes: Array.isArray(snap.selected_items && snap.selected_items.clothes)
        ? [...snap.selected_items.clothes] : [],
      slots: Array.isArray(snap.selected_items && snap.selected_items.slots)
        ? [...snap.selected_items.slots] : [],
      shows: Array.isArray(snap.selected_items && snap.selected_items.shows)
        ? [...snap.selected_items.shows] : [],
      emotes: snap.selected_items && snap.selected_items.emotes || null
    },
    selected_pet_id: num(snap.selected_pet_id),
    pet_state: snap.pet_state ? JSON.parse(JSON.stringify(snap.pet_state)) : null,
    pet: snap.pet ? { ...snap.pet } : null
  };
  const profile = snap.profile || (snap.selected_profile || null);
  if (profile) {
    account.profile = { profiles: [JSON.parse(JSON.stringify(profile))] };
    account.profile.profiles[0].is_selected = true;
  } else if (account.selected_items.avatar_id
      && getAvatarSpec(account.selected_items.avatar_id)) {
    const avatarId = account.selected_items.avatar_id;
    const innate = canonicalSkillId(getAvatarSpec(avatarId).skillId);
    const snapSkills = (Array.isArray(snap.skills) ? snap.skills : [])
      .map(canonicalSkillId).filter(Boolean);
    const passive = snapSkills.filter((skillId) => skillId !== innate).slice(0, 3);
    account.profile = {
      profiles: [{
        avatar_id: avatarId,
        skin_color: account.selected_items.skin_color,
        clothes: [...account.selected_items.clothes],
        equiped_skills: [
          { slot_id: 0, skill_id: getAvatarSpec(avatarId).skillId },
          ...passive.map((skill_id, i) => ({ slot_id: i + 1, skill_id }))
        ],
        is_selected: true,
        unlocked_level: 6
      }]
    };
  }
  normalizeAccountLoadout(account, { trustEquippedSkills: true });
  return account;
}

// ---------------------------------------------------------------------------
// Pet state
// ---------------------------------------------------------------------------

// Known pet -> skin pairings (same table dummy accounts ship in
// _dummy.js DUMMY_PETS; every skin id exists in config/items.json).
const DEFAULT_PET_SKINS = Object.freeze({
  1300000101: 1310000103, 1300000119: 1310000121, 1300000118: 1310000122,
  1300000117: 1310000123, 1300000115: 1310000115, 1300000114: 1310000114,
  1300000113: 1310000113, 1300000112: 1310000112, 1300000091: 1310000095,
  1300000081: 1310000083, 1300000061: 1310000064, 1300000051: 1310000054,
  1300000041: 1310000044, 1300000031: 1310000034, 1300000021: 1310000024,
  1300000011: 1310000013, 1300000001: 1310000003, 1300000111: 1310000111,
  1300000116: 1310000124, 1300000120: 1310000125
});

function defaultPetSkinId(petId) {
  const id = num(petId);
  if (DEFAULT_PET_SKINS[id]) return DEFAULT_PET_SKINS[id];
  // Old-style pets 1300000xx1 (xx = 00..10) own the skin block starting
  // at the same suffix (1310000001.., 1310000011.., ... in items.json).
  const suffix = id - 1300000000;
  if (suffix >= 1 && suffix <= 101 && suffix % 10 === 1) {
    return 1310000000 + suffix;
  }
  return 0;
}

/** Reverse of defaultPetSkinId for GetPetList skin ownership rows. */
function petIdForSkinId(skinId) {
  const id = num(skinId);
  for (const [petId, skin] of Object.entries(DEFAULT_PET_SKINS)) {
    if (skin === id) return Number(petId);
  }
  const suffix = id - 1310000000;
  if (suffix >= 1 && suffix <= 101 && suffix % 10 === 1) {
    return 1300000000 + suffix;
  }
  return 0;
}

/**
 * Default selected pet skill.  No pet-skill catalogue exists in the
 * server data (config/items.json has no pet-skill series and the
 * client never sent SelectPetSkill in the device log), so this is a
 * stable per-pet placeholder: the pet's own id, unique in the pet
 * skill namespace and overwritten the moment the client selects a
 * real skill.  It keeps pet_skill_id non-zero on every handoff path
 * instead of shipping a selected pet with no skill at all; device
 * verification must confirm the client accepts it (if it sends a
 * real SelectPetSkill afterwards, that id wins and persists).
 */
function defaultPetSkillId(petId) {
  return num(petId);
}

function cleanPetSkills(rawSkills, selectedSkillId) {
  const byId = new Map();
  for (const raw of Array.isArray(rawSkills) ? rawSkills : []) {
    const skillId = num(raw && (raw.skill_id != null ? raw.skill_id : raw.id));
    if (!skillId) continue;
    byId.set(skillId, {
      skill_id: skillId,
      skill_level: Math.max(1, num(raw && raw.skill_level) || 1)
    });
  }
  const selected = num(selectedSkillId);
  if (selected && !byId.has(selected)) {
    byId.set(selected, { skill_id: selected, skill_level: 1 });
  }
  return Array.from(byId.values()).sort((a, b) => a.skill_id - b.skill_id);
}

function cleanPetRecord(raw, petId) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const selectedSkillId = num(src.selected_skill_id);
  // A real client-selected skill replaces the placeholder default:
  // drop the placeholder entry so skills list only real selections.
  const placeholder = defaultPetSkillId(petId || src.id);
  const rawSkills = selectedSkillId && selectedSkillId !== placeholder
    ? (Array.isArray(src.skills) ? src.skills : [])
      .filter((sk) => num(sk && (sk.skill_id != null ? sk.skill_id : sk.id))
        !== placeholder)
    : src.skills;
  return {
    id: num(petId || src.id),
    name: typeof src.name === 'string' ? src.name : '',
    level: Math.max(0, num(src.level)),
    exp: Math.max(0, num(src.exp)),
    skin_id: num(src.skin_id),
    actions: Array.isArray(src.actions)
      ? Array.from(new Set(src.actions.map(num).filter(Boolean))) : [],
    skills: cleanPetSkills(rawSkills, selectedSkillId),
    selected_skill_id: selectedSkillId,
    skin_deselected: !!src.skin_deselected
  };
}

function normalizePetState(account) {
  if (!account || typeof account !== 'object') return null;
  const previous = account.pet_state && typeof account.pet_state === 'object'
    ? account.pet_state : {};
  const pets = {};
  const rawPets = previous.pets && typeof previous.pets === 'object'
    ? previous.pets : {};
  for (const [key, raw] of Object.entries(rawPets)) {
    const petId = num(key || (raw && raw.id));
    if (petId) pets[String(petId)] = cleanPetRecord(raw, petId);
  }

  // Migrate the two older, inconsistent representations.
  const legacyPet = account.pet && typeof account.pet === 'object' ? account.pet : null;
  if (legacyPet && num(legacyPet.id)) {
    const id = String(num(legacyPet.id));
    pets[id] = cleanPetRecord({ ...legacyPet, ...(pets[id] || {}) }, num(id));
  }
  // Once pet_state exists it is authoritative, including an explicit
  // deselect (selected_pet_id 0).  Falling back to the legacy
  // account.selected_pet_id/account.pet on a zero resurrected the pet the
  // player had just unequipped, so the lobby and the stored selection
  // disagreed forever.  Legacy fields only migrate a pre-pet_state record.
  const hasPetState = !!(account.pet_state
    && typeof account.pet_state === 'object');
  let selectedPetId = hasPetState
    ? num(previous.selected_pet_id)
    : num(account.selected_pet_id
      || (legacyPet && legacyPet.is_selected ? legacyPet.id : 0));
  if (selectedPetId && !pets[String(selectedPetId)]) {
    pets[String(selectedPetId)] = cleanPetRecord({}, selectedPetId);
  }
  if (selectedPetId) {
    const record = pets[String(selectedPetId)];
    if (!record.skin_id && !record.skin_deselected) {
      record.skin_id = defaultPetSkinId(selectedPetId);
    }
    if (!record.selected_skill_id) {
      record.selected_skill_id = defaultPetSkillId(selectedPetId);
      record.skills = cleanPetSkills(record.skills, record.selected_skill_id);
    }
  }

  account.pet_state = { selected_pet_id: selectedPetId, pets };
  account.selected_pet_id = selectedPetId;
  account.pet = selectedPetId
    ? { ...pets[String(selectedPetId)], is_selected: true }
    : null;
  return account.pet_state;
}

function petRecord(account, petId, create = false) {
  const state = normalizePetState(account);
  const id = num(petId);
  if (!state || !id) return null;
  if (!state.pets[String(id)] && create) {
    state.pets[String(id)] = cleanPetRecord({}, id);
  }
  return state.pets[String(id)] || null;
}

function setSelectedPet(account, petId) {
  const state = normalizePetState(account);
  const id = num(petId);
  state.selected_pet_id = id;
  if (id && !state.pets[String(id)]) {
    state.pets[String(id)] = cleanPetRecord({}, id);
  }
  return normalizePetState(account);
}

function buildPetInfo(account, petId, opts = {}) {
  const id = num(petId);
  if (!id) return null;
  const record = petRecord(account, id, true) || cleanPetRecord({}, id);
  const selectedId = num(account && account.pet_state
    && account.pet_state.selected_pet_id || account && account.selected_pet_id);
  return {
    id,
    name: record.name || '',
    // Existing server behaviour presented owned pets at level 7.  Keep that
    // floor when no persisted level exists instead of regressing the UI.
    level: record.level || 7,
    exp: record.exp || 0,
    is_selected: opts.isSelected != null ? !!opts.isSelected : id === selectedId,
    skin_id: record.skin_id || 0,
    // Field 6 alias for the proto.PetInfo layout (see wirePetInfo).  The
    // internal skin_id above stays the real skin for token/group use.
    skin_id_proto: record.skin_id || 0,
    actions: [...(record.actions || [])],
    skills: cleanPetSkills(record.skills, record.selected_skill_id),
    selected_skill_id: record.selected_skill_id || 0
  };
}

// ---------------------------------------------------------------------------
// PetInfo wire shape
//
// The extracted protos carry TWO PetInfo layouts that agree on
// id/name/level/exp/actions(7)/skills(8) but not on selection:
//   tcp.PetInfo   skin_id=5                       (no is_selected/skill)
//   proto.PetInfo is_selected=5, skin_id=6, selected_skill_id=9
// CSGetPetListRes / LoginProfileRes / AccountPersonalShowInfo reference
// tcp.PetInfo in our protos, so a plain buildPetInfo object encoded with
// is_selected and selected_skill_id silently DROPPED and the skin in
// field 5 -- a proto-layout client reads that as is_selected=(skin!=0),
// skin_id=0, no selected skill, and a selected pet without a skin reads
// as not selected at all (pet missing from the lobby).  Emit both
// layouts at once: field 5 carries the skin for a selected pet (or 1 as
// the selection marker when it has no skin; 0 for unselected pets),
// field 6 always carries the real skin and field 9 the selected skill.
// A tcp-layout client ignores the unknown 6/9, a proto-layout client
// gets is_selected/skin/skill exactly.  Fields 6/9 are added to the
// loaded tcp.PetInfo type at runtime because the .proto files are not
// part of this overlay.
// ---------------------------------------------------------------------------

let petWireFieldsReady = false;
function ensurePetWireFields() {
  if (petWireFieldsReady) return true;
  try {
    const { lookup, protobuf } = require('../protocol/protos');
    const type = lookup('tcp.PetInfo');
    if (!type || !protobuf || !protobuf.Field) return false;
    let changed = false;
    if (!type.fieldsById[6]) {
      type.add(new protobuf.Field('skin_id_proto', 6, 'uint32'));
      changed = true;
    }
    if (!type.fieldsById[9]) {
      type.add(new protobuf.Field('selected_skill_id', 9, 'uint32'));
      changed = true;
    }
    if (changed) {
      // protobufjs caches generated codecs on the type (and on parents
      // that embed it); drop them so the new fields actually encode.
      for (const name of [
        'tcp.PetInfo', 'CSGetPetListRes', 'LoginProfileRes',
        'AccountPersonalShowInfo', 'tcp.AccountMatchInfo',
        'tcp.MatchPrepareInfo'
      ]) {
        const t = lookup(name);
        if (t) { delete t.encode; delete t.fromObject; delete t.toObject; }
      }
    }
    petWireFieldsReady = true;
    return true;
  } catch (_) {
    return false;
  }
}

/** Project a buildPetInfo object onto the dual-layout wire shape. */
function wirePetInfo(pet) {
  if (!pet) return pet;
  ensurePetWireFields();
  const skinId = num(pet.skin_id_proto != null ? pet.skin_id_proto : pet.skin_id);
  return {
    ...pet,
    skin_id: pet.is_selected ? (skinId || 1) : 0,
    skin_id_proto: skinId,
    selected_skill_id: num(pet.selected_skill_id)
  };
}

/** Redacted pet fields for equip/token/handoff logs: ids only, no name. */
function petLogFields(account) {
  const pet = account ? selectedPetInfo(account) : null;
  return `pet_id=${pet ? pet.id : 0} pet_skin_id=${pet ? pet.skin_id : 0} `
    + `pet_skill_id=${pet ? pet.selected_skill_id : 0}`;
}

function selectedPetInfo(account) {
  if (!account) return null;
  const state = normalizePetState(account);
  const id = num(state && state.selected_pet_id);
  return id ? buildPetInfo(account, id, { isSelected: true }) : null;
}

function groupPetInfo(account) {
  const pet = selectedPetInfo(account);
  if (!pet) return undefined;
  return { id: pet.id, name: pet.name, level: pet.level, skin_id: pet.skin_id };
}

module.exports = {
  AVATAR_BY_SKILL_ID,
  accountFromLoadoutSnapshot,
  buildPetInfo,
  defaultPetSkinId,
  defaultPetSkillId,
  petIdForSkinId,
  canonicalSkillId,
  ensureOwnedAvatarProfile,
  findProfile,
  groupPetInfo,
  isKnownSkillId,
  isUnlockAll,
  loadoutSnapshot,
  normalizeAccountLoadout,
  normalizePetState,
  normalizeProfile,
  ownedSkillIds,
  ownsAvatar,
  ownsSkill,
  petLogFields,
  petRecord,
  profileSkillIds,
  profilesOf,
  selectedPetInfo,
  selectedProfile,
  setSelectedPet,
  syncSelectedItems,
  wirePetInfo
};

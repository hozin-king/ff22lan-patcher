'use strict';

/**
 * Shared map catalogue for the 1.70 client (downloaded-map picker).
 *
 * Every id below is taken from local 1.70 data, not invented:
 *  - protocol/gamemode_and_map_config.txt (client map/mode config dump):
 *    a map is a Battle Royale map iff it has a mode_id=1 row with
 *    is_open=true. That yields exactly map_id 1, 3, 4, 5, 21, 14
 *    (config_id 1001, 3001, 4001, 5001, 21001, 14001).
 *  - protocol/protos/COW.proto enum EMapName: the internal name per
 *    map_id (1 Paradise, 2 Hyakki, 3 Azores, 4 Sonoran, 5 Paradise_Neo,
 *    7 AlphaIsland, 8 Skeld, 11 FightClub, 12 RushingPets, 14 Shangrila,
 *    21 Paradise_NeoMax, 99 Random, ...).
 *  - protocol/protos/COW.proto enum MapType: display name per BR
 *    config_id for the three it names — Bermuda=1001 (map 1),
 *    Paradise=3001 (map 3), Sonoran=4001 (map 4). No local source names
 *    the display label of map 5/14/21, so displayName stays null there
 *    and callers fall back to the internal name; do not guess labels
 *    (Purgatory/Kalahari/Alpine/...) without a local source.
 *
 * Map 2 (Hyakki) exists only in EMapName: it has NO mode_id=1 row in
 * the client config, so it is known but NOT a BR map here. Map 99 is
 * the client's Random pseudo-map, never a real scene.
 *
 * Purgatory audit (18 Dec 2026): no local file proves that label.
 * gamemode_and_map_config.txt and COW.proto contain no 'Purgatory'
 * (EMapName has no such entry; MapType names only Bermuda=1001,
 * Paradise=3001, Sonoran=4001), and obb-list.txt cannot settle scene
 * presence either — its 33,963 entries are hash-named Data files plus
 * ~35 named bundles, none named for any map/scene. The only local
 * occurrence is a comment in the stock server's src/db/manual.js
 * ('Bermuda/Purgatory/Kalahari map shards') next to code mapping
 * map 3 -> config 3001 and map 4 -> config 4001, which makes map 3
 * (Azores, SCENE_PVP_AZORES, client nav PVP_Azores) the *candidate*
 * for Purgatory — but comment order is not proof of the display
 * label, and MapType_Paradise=3001 points the other way, so the
 * catalogue keeps the proven label and does not rename map 3.
 *
 * Support honesty: only map 1 (Bermuda) is proven end-to-end — the
 * match server embeds Bermuda world/nav/colliders only
 * (mustLoadWorldBermuda / mustLoadBermudaColliders / bermudaNav /
 * worldBermudaRaw / worldBermudaCollidersRaw / bermudaGroundCM are
 * the only world symbols in matchserver-symbols.txt; Azores/Sonoran/
 * Paradise/Shangrila/Purgatory/Kalahari occur 0 times there and in
 * matchserver-strings.txt, whose only world file is
 * world_bermuda.go with json keys bermuda/bermuda_ramps/
 * bermuda_floors; spawn/loot/airline/hotspot data is that Bermuda
 * world). No nav/collider/spawn/loot set for map 3 (or any other BR
 * map) is proven server-side, so none of them joins the random draw
 * or the custom-room create rules until such data exists and is
 * device-tested; FF22_SUPPORTED_MAPS remains the explicit opt-in.
 * The other BR maps are client-known scenes that the
 * client only offers once downloaded (it reports them through
 * GroupOps available_maps; Kas's 'Pilih Map' screenshot shows Bermuda
 * selected + Paradise, i.e. map 3 downloaded on that device), but a
 * match on them is experimental until tested on device: bot nav,
 * loot and safe-zone data for those scenes are not proven server-side.
 * They are therefore labelled support:'experimental', never 'proven'.
 *
 * v2.40 Bermuda Remastered tergerbang bukti: kandidat map5
 * NeoParadise + map21 NeoParadise_MAX, pack download + picker
 * client-side. Pilihan TUNGGAL 5/21 hanya dihormati (token/suss
 * map_id, bucket ranked per map) bila ada di available_maps semua
 * anggota; belum download -> fallback Bermuda tercatat. Itu BUKAN
 * klaim playable/world Remastered: matchserver tetap Bermuda
 * klasik. Tanpa kartu menu baru (advertisedBrMaps tetap Bermuda).
 */

const BR_MAPS = Object.freeze([
  Object.freeze({
    mapId: 1, configId: 1001, internalName: 'Paradise', displayName: 'Bermuda',
    scene: 'SCENE_PVP_PARADISE', icon: 'Icon_Map_Paradise',
    minimapLocKey: 'TXT_MINIMAP_1_RESNAME', optionalRes: null,
    support: 'proven'
  }),
  Object.freeze({
    mapId: 3, configId: 3001, internalName: 'Azores', displayName: 'Paradise',
    scene: 'SCENE_PVP_AZORES', icon: 'Icon_Map_Azores',
    minimapLocKey: 'TXT_MINIMAP_2_RESNAME', optionalRes: null,
    support: 'experimental'
  }),
  Object.freeze({
    mapId: 4, configId: 4001, internalName: 'Sonoran', displayName: 'Sonoran',
    scene: 'SCENE_PVP_SONORAN', icon: 'Icon_Map_Sonoran',
    minimapLocKey: 'TXT_MINIMAP_4_RESNAME', optionalRes: null,
    support: 'experimental'
  }),
  Object.freeze({
    mapId: 5, configId: 5001, internalName: 'NeoParadise', displayName: null,
    scene: 'SCENE_PVP_NEOPARADISE', icon: 'Icon_Map_NeoParadise',
    minimapLocKey: 'TXT_MINIMAP_4_RESNAME', optionalRes: null,
    support: 'experimental'
  }),
  Object.freeze({
    mapId: 14, configId: 14001, internalName: 'Shangrila', displayName: null,
    scene: 'SCENE_PVP_SHANGRILA', icon: 'Icon_Map_Shangrila',
    minimapLocKey: 'TXT_MINIMAP_1_RESNAME', optionalRes: null,
    support: 'experimental'
  }),
  Object.freeze({
    mapId: 21, configId: 21001, internalName: 'NeoParadise_MAX', displayName: null,
    scene: 'SCENE_PVP_NEOPARADISE_MAX', icon: 'Icon_Map_NeoParadise',
    minimapLocKey: 'TXT_MINIMAP_4_RESNAME', optionalRes: 'optionalmap_max_res',
    support: 'experimental'
  })
]);

// Non-BR maps the 1.70 client knows (EMapName + a config row for the
// mode this server actually offers). Kept so available_maps values can
// be recognised instead of treated as garbage; they are never BR picks.
const OTHER_KNOWN_MAPS = Object.freeze([
  Object.freeze({ mapId: 2, internalName: 'Hyakki', br: false }), // EMapName only, no mode-1 row
  Object.freeze({ mapId: 6, internalName: 'PVE', br: false }),
  Object.freeze({ mapId: 7, internalName: 'AlphaIsland', br: false }), // Training 7023
  Object.freeze({ mapId: 8, internalName: 'Skeld', br: false }), // Pet Mania 8037
  Object.freeze({ mapId: 9, internalName: 'Party', br: false }),
  Object.freeze({ mapId: 10, internalName: 'Workshop', br: false }),
  Object.freeze({ mapId: 11, internalName: 'FightClub', br: false }), // Lone Wolf 11043
  Object.freeze({ mapId: 12, internalName: 'RushingPets', br: false }), // Pet Rumble 12044
  Object.freeze({ mapId: 13, internalName: 'RushBBomb', br: false }),
  Object.freeze({ mapId: 15, internalName: 'NewBlast', br: false }),
  Object.freeze({ mapId: 17, internalName: 'Ludo', br: false }),
  Object.freeze({ mapId: 18, internalName: 'HappyFriday', br: false }),
  Object.freeze({ mapId: 19, internalName: 'LWSO', br: false })
]);

const BR_BY_ID = new Map(BR_MAPS.map((m) => [m.mapId, m]));
const KNOWN_IDS = new Set([
  ...BR_MAPS.map((m) => m.mapId),
  ...OTHER_KNOWN_MAPS.map((m) => m.mapId)
]);

function mapById(mapId) {
  return BR_BY_ID.get(Number(mapId)) || null;
}

function isBrMap(mapId) {
  return BR_BY_ID.has(Number(mapId));
}

function isKnownMap(mapId) {
  return KNOWN_IDS.has(Number(mapId));
}

/** Human label: proven display name, else the internal client name. */
function mapLabel(mapId) {
  const m = mapById(mapId);
  if (!m) {
    const other = OTHER_KNOWN_MAPS.find((o) => o.mapId === Number(mapId));
    return other ? other.internalName : `Map ${Number(mapId) || 0}`;
  }
  return m.displayName || m.internalName;
}

/**
 * Normalise a client available_maps / map_ids list: integers only,
 * deduped, order preserved. Unknown ids are dropped by default so a
 * stale/future client value can never select a scene this catalogue
 * does not know; pass {knownOnly:false} to keep them (logging).
 */
function normalizeMapIds(list, opts = {}) {
  const knownOnly = opts.knownOnly !== false;
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const id = Number(v);
    if (!Number.isInteger(id) || id <= 0 || id === 99) continue; // 99 = Random pseudo-map
    if (knownOnly && !KNOWN_IDS.has(id)) continue;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** BR subset of a client list, in catalogue order (Bermuda first). */
function brMapsFrom(list) {
  const wanted = new Set(normalizeMapIds(list));
  return BR_MAPS.filter((m) => wanted.has(m.mapId));
}

/**
 * Intersection of several members' available_maps (downloaded maps):
 * a map is only playable by the whole group if every member who
 * reported a list has it. Empty/missing lists mean "did not report"
 * and do not veto. Returns BR maps in catalogue order.
 */
function commonBrMaps(availableLists) {
  const reported = (Array.isArray(availableLists) ? availableLists : [])
    .map((l) => normalizeMapIds(l))
    .filter((l) => l.length > 0);
  if (!reported.length) return [...BR_MAPS];
  return BR_MAPS.filter((m) => reported.every((l) => l.includes(m.mapId)));
}

/**
 * Which BR maps GameOpeningInfo advertises as catalogue entries.
 *
 * Device-proven 18 Dec 2026 (Kas screenshot, v2.12): the client does
 * NOT group per-map entries into one BR / BR-Ranked card. Advertising
 * all 6 BR maps for both match modes (16 entries total) squeezed the
 * mode grid — cards rendered narrow/clipped/overlapping. The grid is
 * sized for one card per mode, so the DEFAULT catalogue is Bermuda
 * only: BR-Ranked + BR + CS-Ranked + CS + Lone Wolf + Training
 * (6 server entries; Craftland/Custom are client-side cards).
 *
 * That does not remove map choice: the 'Pilih Map' picker is
 * client-side over downloaded maps — it already showed Bermuda +
 * Paradise while the server catalogue was Bermuda-only — and the
 * chosen/downloaded maps reach the server as map_ids/available_maps
 * for the matchmaker random draw (see matchmaker.pickMatchMap),
 * independent of how many catalogue entries exist.
 *
 *  - FF22_BR_MAPS unset or 0/false/no/off: Bermuda only (default,
 *    one card per mode — the rendering that fits the client grid).
 *  - FF22_BR_MAPS=all: every known BR map, Bermuda first. Explicit
 *    opt-in only; known to break the card grid on device.
 *  - FF22_BR_MAPS=1,3: exactly those known BR maps, catalogue order;
 *    Bermuda is always kept so BR can never vanish from the menu.
 *    Also opt-in: each extra map adds a card per BR match mode.
 */
function advertisedBrMaps(env = process.env) {
  const raw = String((env && env.FF22_BR_MAPS) || '').trim();
  if (!raw || /^(0|false|no|off)$/i.test(raw)) return [BR_MAPS[0]];
  if (/^all$/i.test(raw)) return [...BR_MAPS];
  const wanted = new Set(normalizeMapIds(raw.split(/[,\s;]+/)));
  wanted.add(1);
  return BR_MAPS.filter((m) => wanted.has(m.mapId));
}

module.exports = {
  BR_MAPS,
  OTHER_KNOWN_MAPS,
  mapById,
  isBrMap,
  isKnownMap,
  mapLabel,
  normalizeMapIds,
  brMapsFrom,
  commonBrMaps,
  advertisedBrMaps
};

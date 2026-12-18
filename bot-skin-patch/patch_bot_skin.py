#!/usr/bin/env python3
"""Bot skin patch for libmatchserver.so (stage after spawn-ground).

Root causes fixed, all verified in the original binary disassembly:
 1. brBotCosmetics (VA 0x118d350) had only 2 skinned sets; 6 of 8 entries
    wore default clothes and 6 had skill 0. Entries are rewritten in place
    (same clothes-array lengths 4,4,4,3,4,3,3,4) with named-bundle clothes
    from the server exchange store / bundle_rewards, active-skill avatars
    from db/avatars catalogue, and their innate skills. This covers BR,
    Training (BR AI) and patched CS, which all spawn via spawnBRBots.
 2. spawnBRBots built Head=900000001+(idx%8), Banner=901000001+(idx%8).
    Bases move to 902000326 / 901000300 so idx%8 lands on heroic-tier
    headpics/banners (901000307/902000333 are the S18 heroic pair in
    db/rank.js; every id in both +0..+7 ranges exists in items.json).
 3. The PlayerInfo template (VA 0x5c8cf8) carried Level=0, Rank=0 and nil
    Emotes/Shows. Level/Rank become 60/19 (Heroic) in the template, but
    the Emotes/Shows slice headers must NOT be written into the static
    template: the template lives in a read-only LOAD segment and those
    two slots have no R_AARCH64_RELATIVE relocation (verified: 52121
    relocations, none at template+136/+200, while the pre-existing
    brBotCosmetics clothes pointer does have one), so an absolute cave
    VA stored there is never rebased by the loader. That was the
    18 Dec 2026 device crash: PlayerJoin -> Writer.U32List faulted at
    addr 0x5960dc, exactly the unrelocated Shows array VA, on the first
    BR bot join (sendBRBotJoinsTo). Instead a hook right after
    spawnBRBots copies the template to sp+0x1b0 (VA 0x4ebf74) jumps to
    a cave routine that fills Emotes/Shows (Evo lv7 weapon skins for 8
    weapons + backpack/vehicle/parachute/skyboard/lootbox/pin/flight/
    group/music collection ids, all present in items.json) with
    PC-relative ADR addresses, i.e. correctly rebased at runtime --
    the same mechanism the botPlayer cave fill already used.
 4. equipBRBotWeapon built an EMPTY owned-skin map, so SkinForWeapon
    always fell through to weaponDefaultSkin. Flipping tbz->tbnz at
    VA 0x4edf54 makes the bot take the first skin from
    weaponSkins[weapon] (built from skinToWeaponStatic; Go map order,
    so the exact skin varies per server start) and only fall back to
    the default when the weapon has no skins at all.
 5. botPlayer (fallback / Lone Wolf opponent) built a bare PlayerInfo
    (name BOT, everything else zero). A hook into the new cave fills
    avatar/clothes/skills/slots/emotes/shows/head/banner/level/rank/
    battle-flag before the original account/name stores run.

Cave: file offset 0x586000 (VA 0x596000), 0x800 bytes, right after the
spawn-ground cave; LOAD R E filesz/memsz 0x586000 -> 0x586800. Portal,
plane-drop and spawn-ground caves/sites are not touched.

Idempotent: input must be exactly the pre-stage binary (post
spawn-ground, PHDR 0x586000, every site at original bytes) or exactly
the post-stage binary (every site patched). Anything mixed/corrupt is
rejected without writing.
"""
import struct
import sys

CAVE_OFF = 0x586000
CAVE_VA = 0x596000
CAVE_SIZE = 0x800
PHDR_OFF = 0x108
PHDR_ORIGINAL = bytes.fromhex("00605800000000000060")   # filesz/memsz 0x586000
PHDR_PATCHED = bytes.fromhex("00685800000000000068")    # filesz/memsz 0x586800

# (avatar, skill, clothes) — clothes lengths must match the original table.
COSMETICS = [
    (102000015, 2206, [203001251, 204000883, 205000806, 211001200]),  # Alok, Hiphop Gaze
    (102000024, 3806, [203001252, 204000884, 205000807, 211001201]),  # Chrono, Iced Glare
    (102000011, 1206, [203000952, 204000637, 205000577, 211000781]),  # Wukong, Toxic-Lime Python
    (101000013, 1906, [203001338, 204000954, 205000871]),             # A124, Vampire Malevolence
    (102000022, 3406, [203001254, 204000886, 205000809, 211001203]),  # K, Silent Scrutiny
    (102000025, 4006, [203000941, 204000632, 205000572]),             # Skyler, Deadly Glares
    (102000031, 4706, [203001339, 204000955, 205000872]),             # Dimitri, Vampire Mischief
    (102000023, 3606, [203000958, 204000643, 205000583, 211000786]),  # Sverr, Rapper Overlord
]
COSMETICS_VA = 0x118D350
CLOTHES_VA = [0xD00C78, 0xD00C88, 0xD00C98, 0xD008DC,
              0xD00CA8, 0xD008E8, 0xD008F4, 0xD00CB8]
CLOTHES_LEN = [4, 4, 4, 3, 4, 3, 3, 4]
ORIGINAL_COSMETICS = [
    (102000015, 5, [203000105, 211000080, 204000072, 205000051], 2206),
    (102000024, 5, [203000180, 211000120, 204000110, 205000090], 3806),
    (102000012, 4, [203000062, 211000044, 204000041, 205000033], 0),
    (101000006, 38, [203000166, 204000000, 205000000], 0),
    (102000005, 5, [203000010, 211000005, 204000010, 205000008], 0),
    (101000011, 38, [203000000, 204000000, 205000000], 0),
    (102000009, 5, [203000000, 204000000, 205000000], 0),
    (102000004, 0, [203000001, 211000000, 204000001, 205000001], 0),
]

EMOTES = [909000015, 909000063, 909000085, 909000002]  # Dragon Fist, Evil Dragon, Thunder, LOL
SHOWS = [907192407, 907192507, 907192607, 907192707,   # Evo lv7 AK/SCAR/MP40/M1014
         907192807, 907192907, 907193007, 907193107,   # Evo lv7 XM8/FAMAS/UMP/M4A1
         904031003, 908031003, 905047002, 906047006,   # backpack/vehicle/parachute/skyboard
         903047010, 910045001, 911004701, 912047002, 913047011]
FALLBACK_CLOTHES = COSMETICS[0][2]
FALLBACK_SKILLS = [2206]
FALLBACK_SLOTS = [2206, 206, 1506, 1406]
BOT_LEVEL = 60
BOT_RANK = 19
BATTLE_FLAG = 1410000001
HEAD_BASE = 902000326
BANNER_BASE = 901000300


def off(va):
    return va - 0x10000


# --- tiny ARM64 encoders ---------------------------------------------------
def movz_x(rd, imm):
    return 0xD2800000 | ((imm & 0xFFFF) << 5) | rd


def movk_x(rd, imm):
    return 0xF2A00000 | ((imm & 0xFFFF) << 5) | rd


def b_insn(pc_va, target_va):
    delta = target_va - pc_va
    assert delta % 4 == 0 and -(1 << 27) <= delta < (1 << 27)
    return 0x14000000 | ((delta // 4) & 0x3FFFFFF)


def ldr_x_lit(rd, pc_va, lit_va):
    delta = lit_va - pc_va
    assert delta % 4 == 0 and abs(delta) < (1 << 20)
    return 0x58000000 | (((delta // 4) & 0x7FFFF) << 5) | rd


def adr_x(rd, pc_va, target_va):
    delta = target_va - pc_va
    assert abs(delta) < (1 << 20)
    return (0x10000000 | ((delta & 3) << 29)
            | (((delta >> 2) & 0x7FFFF) << 5) | rd)


def stp_w(a, b, base, offset):
    return 0x29000000 | (((offset // 4) & 0x7F) << 15) | (b << 10) | (base << 5) | a


def stp_x(a, b, base, offset):
    return 0xA9000000 | (((offset // 8) & 0x7F) << 15) | (b << 10) | (base << 5) | a


def str_x(a, base, offset):
    return 0xF9000000 | ((offset // 8) << 10) | (base << 5) | a


def str_w(a, base, offset):
    return 0xB9000000 | ((offset // 4) << 10) | (base << 5) | a


def build_cave():
    """Cave = botPlayer fill code + literal pool + emote/show/etc arrays."""
    code = []          # list of (va, word) placeholders resolved below
    # We assemble with symbolic labels: ('insn', word) or ('ldr', rd, label)
    # or ('adr', rd, label).
    items = []

    def emit(word):
        items.append(('insn', word))

    def emit_ldr(rd, label):
        items.append(('ldr', rd, label))

    def emit_adr(rd, label):
        items.append(('adr', rd, label))

    # x1 = sp+0x40 (PlayerInfo under construction in botPlayer)
    emit(0x91000000 | (0x40 << 10) | (31 << 5) | 1)          # add x1, sp, #0x40
    emit_ldr(16, 'avatar_color'); emit(str_x(16, 1, 48))     # Avatar|Color pair
    emit_ldr(16, 'head_banner'); emit(str_x(16, 1, 56))      # Head|Banner pair
    for label, field, length in (('clothes', 64, len(FALLBACK_CLOTHES)),
                                 ('skills', 88, len(FALLBACK_SKILLS)),
                                 ('slots', 112, len(FALLBACK_SLOTS)),
                                 ('emotes', 136, len(EMOTES)),
                                 ('shows', 200, len(SHOWS))):
        emit_adr(16, label); emit(str_x(16, 1, field))
        emit(movz_x(16, length)); emit(stp_x(16, 16, 1, field + 8))
    emit_ldr(16, 'battle_flag'); emit(str_w(16, 1, 160))      # BattleFlag
    emit_ldr(16, 'level_rank'); emit(str_x(16, 1, 188))      # Level|Rank pair
    # displaced botPlayer instructions, then jump back
    emit(movz_x(1, 0xE902)); emit(movk_x(1, 0x35A4))
    emit(str_x(1, 31, 0x40))                                  # str x1, [sp, #0x40]
    emit(str_w(0, 31, 0x48))                                  # str w0, [sp, #0x48]
    items.append(('b', 0x524400))

    code_len = len(items) * 4
    pool_off = (code_len + 7) & ~7
    labels = {}
    pool = bytearray()
    for name, pair in (('avatar_color', (102000015, 5)),
                       ('head_banner', (902000333, 901000307)),
                       ('battle_flag', (BATTLE_FLAG, 0)),
                       ('level_rank', (BOT_LEVEL, BOT_RANK))):
        labels[name] = CAVE_VA + pool_off + len(pool)
        pool += struct.pack('<ii', *pair)
    arr_off = pool_off + len(pool)
    arrays = bytearray()
    for name, vals in (('clothes', FALLBACK_CLOTHES), ('skills', FALLBACK_SKILLS),
                       ('slots', FALLBACK_SLOTS), ('emotes', EMOTES),
                       ('shows', SHOWS)):
        labels[name] = CAVE_VA + arr_off + len(arrays)
        arrays += struct.pack('<%di' % len(vals), *vals)

    # spawnBRBots template-copy fill routine at cave+0x200. x17 = the
    # PlayerInfo copy at sp+0x1b0; ADR gives runtime (rebased) array
    # addresses. Displaced instruction ldr x3,[sp,#0x180] runs last,
    # then resume at 0x4ebf78.
    spawn_items = []

    def semit(word):
        spawn_items.append(('insn', word))

    semit(0x91000000 | (0x1B0 << 10) | (31 << 5) | 17)   # add x17, sp, #0x1b0
    for label, field, length in (('emotes', 136, len(EMOTES)),
                                 ('shows', 200, len(SHOWS))):
        spawn_items.append(('adr', 16, label))
        semit(str_x(16, 17, field))
        semit(movz_x(16, length))
        semit(stp_x(16, 16, 17, field + 8))
    semit(0xF940C3E3)                                     # ldr x3, [sp, #0x180]
    spawn_items.append(('b', 0x4EBF78))
    labels['spawn_fill'] = CAVE_VA + 0x200
    assert arr_off + len(arrays) <= 0x200, 'cave arrays overlap spawn_fill'

    out = bytearray(CAVE_SIZE)
    for i, item in enumerate(items):
        pc = CAVE_VA + i * 4
        if item[0] == 'insn':
            word = item[1]
        elif item[0] == 'ldr':
            word = ldr_x_lit(item[1], pc, labels[item[2]])
        elif item[0] == 'adr':
            word = adr_x(item[1], pc, labels[item[2]])
        else:
            word = b_insn(pc, item[1])
        struct.pack_into('<I', out, i * 4, word)
    out[pool_off:pool_off + len(pool)] = pool
    out[arr_off:arr_off + len(arrays)] = arrays
    for i, item in enumerate(spawn_items):
        pc = labels['spawn_fill'] + i * 4
        if item[0] == 'insn':
            word = item[1]
        elif item[0] == 'adr':
            word = adr_x(item[1], pc, labels[item[2]])
        else:
            word = b_insn(pc, item[1])
        struct.pack_into('<I', out, 0x200 + i * 4, word)
    return bytes(out), labels


CAVE, LABELS = build_cave()


def cosmetics_entry(avatar, color, clothes_va, length, skill):
    return struct.pack('<iiQQQi4x', avatar, color, clothes_va, length, length, skill)


def sites():
    """(file_offset, original_bytes, patched_bytes, description)"""
    out = []
    for i, (avatar, skill, clothes) in enumerate(COSMETICS):
        assert len(clothes) == CLOTHES_LEN[i]
        o_avatar, o_color, o_clothes, o_skill = ORIGINAL_COSMETICS[i]
        out.append((off(COSMETICS_VA + i * 40),
                    cosmetics_entry(o_avatar, o_color, CLOTHES_VA[i], CLOTHES_LEN[i], o_skill),
                    cosmetics_entry(avatar, 5, CLOTHES_VA[i], CLOTHES_LEN[i], skill),
                    'brBotCosmetics[%d] avatar/color/skill' % i))
        out.append((off(CLOTHES_VA[i]),
                    struct.pack('<%di' % CLOTHES_LEN[i], *o_clothes),
                    struct.pack('<%di' % CLOTHES_LEN[i], *clothes),
                    'brBotCosmetics[%d] clothes' % i))
    # Head/banner bases in spawnBRBots: movz x4,#lo ; movk x4,#hi,lsl16
    out.append((off(0x4EBF14),
                struct.pack('<II', movz_x(4, 900000001 & 0xFFFF), movk_x(4, 900000001 >> 16)),
                struct.pack('<II', movz_x(4, HEAD_BASE & 0xFFFF), movk_x(4, HEAD_BASE >> 16)),
                'spawnBRBots head base'))
    out.append((off(0x4EBF24),
                struct.pack('<II', movz_x(4, 901000001 & 0xFFFF), movk_x(4, 901000001 >> 16)),
                struct.pack('<II', movz_x(4, BANNER_BASE & 0xFFFF), movk_x(4, BANNER_BASE >> 16)),
                'spawnBRBots banner base'))
    # PlayerInfo template: Emotes slice @136, Level/Rank @188, Shows @200.
    template = bytearray(280)
    struct.pack_into('<i', template, 32, 1)               # Role (unchanged)
    struct.pack_into('<i', template, 160, BATTLE_FLAG)    # unchanged
    orig_template = bytes(template)
    # Emotes/Shows stay nil in the static template (no relocation for
    # those slots -- see module docstring); the spawn_fill cave hook
    # installs runtime-rebased slice headers after the template copy.
    struct.pack_into('<ii', template, 188, BOT_LEVEL, BOT_RANK)
    out.append((off(0x5C8CF8), orig_template, bytes(template),
                'brBot PlayerInfo template level/rank'))
    out.append((off(0x4EBF74), bytes.fromhex('e3c340f9'),
                struct.pack('<I', b_insn(0x4EBF74, LABELS['spawn_fill'])),
                'spawnBRBots emotes/shows runtime fill hook'))
    # equipBRBotWeapon: tbz w1,#0 -> tbnz w1,#0 (same offset)
    out.append((off(0x4EDF54), bytes.fromhex('41fe0736'),
                bytes.fromhex('41fe0737'), 'equipBRBotWeapon skin pick'))
    # botPlayer hook -> cave
    out.append((off(0x5243F0), bytes.fromhex('41209dd281b4a6f2'),
                struct.pack('<I', b_insn(0x5243F0, CAVE_VA)) + bytes.fromhex('81b4a6f2'),
                'botPlayer cosmetics hook'))
    out.append((CAVE_OFF, bytes(CAVE_SIZE), CAVE, 'bot-skin cave'))
    out.append((PHDR_OFF, PHDR_ORIGINAL, PHDR_PATCHED, 'LOAD filesz/memsz'))
    return out


def apply(data):
    data = bytearray(data)
    state = None
    for offset, original, patched, desc in sites():
        cur = bytes(data[offset:offset + len(original)])
        if original == patched:
            # Entry 0 already was Alok/2206: neutral site, still verified.
            if cur != original:
                raise SystemExit('REJECT: neutral site %s @0x%x corrupted'
                                 % (desc, offset))
            continue
        if cur == original:
            site_state = 'original'
        elif cur == patched:
            site_state = 'patched'
        else:
            raise SystemExit('REJECT: site %s @0x%x matches neither '
                             'original nor patched bytes' % (desc, offset))
        if state is None:
            state = site_state
        elif state != site_state:
            raise SystemExit('REJECT: mixed patch state at %s @0x%x'
                             % (desc, offset))
    if state == 'patched':
        return bytes(data), 'already patched (idempotent no-op)'
    for offset, original, patched, desc in sites():
        data[offset:offset + len(patched)] = patched
    return bytes(data), 'patched %d sites' % len(sites())


def main(argv):
    if len(argv) != 3:
        raise SystemExit('usage: patch_bot_skin.py <input.so> <output.so>')
    with open(argv[1], 'rb') as fh:
        data = fh.read()
    out, msg = apply(data)
    with open(argv[2], 'wb') as fh:
        fh.write(out)
    print(msg)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))

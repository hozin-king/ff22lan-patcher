#!/usr/bin/env python3
"""Waiting-island patch for libmatchserver.so (stage after bot-skin).

Roots fixed, verified in the original binary disassembly:

1. HELLO cmd=5 on a fresh session created a fallback match before the
   prepare_token join (cmd=440) arrived.  resolvePlayer(nil, nil) yields
   aid=10000001 with mid/map/game/match/group all zero, so setupMatch
   registered a NON-BR match, addPlayer put the session in its roster,
   and startMatchLoop ran advancePhase instead of the BR lifecycle.
   No admit burst, no bots, no cmd=150 countdown and no BRGRI were
   produced for that match; a later cmd=440 on the same session could
   even be admitted back into the same non-BR match (canAdmit compares
   against the host session, which by then carries the valid token).
   The client still shows the waiting island from the suss, hence:
   no player, countdown stuck at 00:30, ALIVE 0.

   Fix: at handleHello+0x1bc (VA 0x51156c) branch to the cave.  Only a
   session that already carries a valid player (aid != 0, mid != 0,
   game_mode != 0) continues into the solo-resume path; otherwise the
   handler returns after S2C_Hello_Res and waits for cmd=440, which
   then admits normally (admitFirst -> setupMatch BR -> lifecycle).

2. Match.stream returned before sending BRGRI while brPhase == 0, and
   broadcastBRGRI also excludes the waiting phase (and only sends to
   the host).  ALIVE therefore stayed 0 for the whole waiting island
   even in a healthy match.  NOP-ing the cbz at VA 0x51e2d8 makes the
   periodic stream compute roster+bots alive and sendVarAll BRGRI
   (cmd 901) during waiting too; later phases are unchanged.

3. Explicit waiting-island logs (raw write(2), same destination as the
   Go logger's stderr; no Go ABI/interface/GC involvement):
   - HELLO cmd=5 guard decision with aid/mid/mode fields;
   - BR join first/later with aid/mid/mode/team/slot/roster/bots/
     alive/phase/brPhase (admitFirst after setupMatch, admitLater
     after addPlayer);
   - countdown once per displayed second (the timer's own dedupe)
     with remaining_ms/phase/brPhase/roster/bots/alive.

Cave: file offset 0x586800 (VA 0x596800), 0x800 bytes, right after the
bot-skin cave; LOAD R E filesz/memsz 0x586800 -> 0x587000.  The gap up
to the next LOAD (file 0x590000) is all zero in the original and in
every earlier stage.  Portal/CS/training/plane/spawn/bot-skin caves
and sites are not touched.

Idempotent: input must be exactly the pre-stage binary (post bot-skin,
PHDR 0x586800, every site at original bytes) or exactly the post-stage
binary.  Anything mixed/corrupt is rejected without writing.
"""
import struct
import sys

CAVE_OFF = 0x586800
CAVE_VA = 0x596800
CAVE_SIZE = 0x800
PHDR_OFF = 0x108
PHDR_ORIGINAL = bytes.fromhex("00685800000000000068")   # filesz/memsz 0x586800
PHDR_PATCHED = bytes.fromhex("00705800000000000070")    # filesz/memsz 0x587000

FRAME = 0x120          # cave log frame; buffer is [sp, sp+0xe0)
SAVE0 = 0xE0           # saved-register slots start here
FP_SLOT = 0x110        # stp x29, x30, [sp, #0x110]


def off(va):
    return va - 0x10000


# --- tiny ARM64 encoders ---------------------------------------------------
def add_imm(rd, rn, imm):
    return 0x91000000 | ((imm & 0xFFF) << 10) | (rn << 5) | rd


def sub_imm(rd, rn, imm):
    return 0xD1000000 | ((imm & 0xFFF) << 10) | (rn << 5) | rd


def mov_reg(rd, rm):
    return 0xAA0003E0 | (rm << 16) | rd


def movz_x(rd, imm):
    return 0xD2800000 | ((imm & 0xFFFF) << 5) | rd


def ldr_x(rd, rn, offset):
    assert offset % 8 == 0
    return 0xF9400000 | ((offset // 8) << 10) | (rn << 5) | rd


def str_x(rs, rn, offset):
    assert offset % 8 == 0
    return 0xF9000000 | ((offset // 8) << 10) | (rn << 5) | rs


def ldr_w(rd, rn, offset):
    assert offset % 4 == 0
    return 0xB9400000 | ((offset // 4) << 10) | (rn << 5) | rd


def str_w(rs, rn, offset):
    assert offset % 4 == 0
    return 0xB9000000 | ((offset // 4) << 10) | (rn << 5) | rs


def ldrb_w(rd, rn, offset):
    return 0x39400000 | ((offset & 0xFFF) << 10) | (rn << 5) | rd


def stp_x(a, b, rn, offset):
    assert offset % 8 == 0
    return 0xA9000000 | (((offset // 8) & 0x7F) << 15) | (b << 10) | (rn << 5) | a


def ldp_x(a, b, rn, offset):
    assert offset % 8 == 0
    return 0xA9400000 | (((offset // 8) & 0x7F) << 15) | (b << 10) | (rn << 5) | a


def cmp_imm(rn, imm):
    return 0xF100001F | ((imm & 0xFFF) << 10) | (rn << 5)


def add_reg(rd, rn, rm):
    return 0x8B000000 | (rm << 16) | (rn << 5) | rd


def sub_reg(rd, rn, rm):
    return 0xCB000000 | (rm << 16) | (rn << 5) | rd


def udiv_x(rd, rn, rm):
    return 0x9AC00800 | (rm << 16) | (rn << 5) | rd


def msub_x(rd, rn, rm, ra):
    return 0x9B008000 | (rm << 16) | (ra << 10) | (rn << 5) | rd


def b_insn(pc_va, target_va):
    delta = target_va - pc_va
    assert delta % 4 == 0 and -(1 << 27) <= delta < (1 << 27)
    return 0x14000000 | ((delta // 4) & 0x3FFFFFF)


NOP = 0xD503201F
RET = 0xD65F03C0
SVC0 = 0xD4000001

STRINGS = {
    'hello_prefix': b'[mm-udp] waiting-island HELLO cmd=5 guard aid=',
    'join_first_prefix': b'[mm-udp] waiting-island join kind=first aid=',
    'join_later_prefix': b'[mm-udp] waiting-island join kind=later aid=',
    'timer_prefix': b'[mm-udp] waiting-island countdown sec=',
    'mid': b' mid=',
    'map': b' map=',
    'game': b' game=',
    'match': b' match=',
    'group': b' group=',
    'team': b' team=',
    'slot': b' slot=',
    'roster': b' roster=',
    'bots': b' bots=',
    'alive': b' alive=',
    'phase': b' phase=',
    'brphase': b' brPhase=',
    'remaining': b' remaining_ms=',
    'hello_suffix': b' phase=waiting-join action=hello-only-wait-cmd440\n',
    'newline': b'\n',
}


def build_cave():
    items = []      # ('insn', word) | ('label', name) | ('b'|'bl', label)
                    # | ('b_abs', va) | ('cbz_x'|'cbnz_x'|'cbz_w', rt, label)
                    # | ('adr', rd, label)

    def emit(word):
        items.append(('insn', word))

    def label(name):
        items.append(('label', name))

    def branch(kind, target):
        items.append((kind, target))

    def append_str(name):
        items.append(('adr', 1, 'str_' + name))
        emit(movz_x(2, len(STRINGS[name])))
        branch('bl', 'append_str')

    def append_value(load_words):
        for w in load_words:
            emit(w)
        branch('bl', 'append_u64')

    def field_from_ptr(name, slot, offset, kind='x'):
        """append ' name=' + *(ptr_slot + offset); kind x/w/b = 64/32/8-bit."""
        append_str(name)
        emit(ldr_x(3, 31, slot))
        if kind == 'x':
            emit(ldr_x(1, 3, offset))
        elif kind == 'w':
            emit(ldr_w(1, 3, offset))
        else:
            emit(ldrb_w(1, 3, offset))
        branch('bl', 'append_u64')

    def field_alive(match_slot):
        append_str('alive')
        emit(ldr_x(3, 31, match_slot))
        emit(ldr_x(1, 3, 0x10))          # roster len
        emit(ldr_x(4, 3, 0x580))         # bots len
        emit(add_reg(1, 1, 4))
        branch('bl', 'append_u64')

    def prologue(saves):
        """saves: list of (reg, slot).  Buffer cursor starts at sp."""
        emit(sub_imm(31, 31, FRAME))
        emit(stp_x(29, 30, 31, FP_SLOT))
        for reg, slot in saves:
            emit(str_x(reg, 31, slot))
        emit(add_imm(0, 31, 0))          # x0 = buffer cursor

    def epilogue(restores):
        for reg, slot in restores:
            emit(ldr_x(reg, 31, slot))
        emit(ldp_x(29, 30, 31, FP_SLOT))
        emit(add_imm(31, 31, FRAME))

    def write_buffer():
        emit(add_imm(1, 31, 0))          # x1 = sp (Rm=31 would be xzr)
        emit(sub_reg(1, 0, 1))           # x1 = length (cursor - sp)
        emit(add_imm(0, 31, 0))          # x0 = buffer
        branch('bl', 'write_line')

    sess_slot = SAVE0
    match_slot = SAVE0
    sess2_slot = SAVE0 + 8

    # --- HELLO cmd=5 guard -------------------------------------------------
    # Entry: x2 = session (handleHello frame live), displaced
    # ldr x3, [x2, #0x48].  Valid player -> solo-resume at 0x511614;
    # otherwise log and return via the handleHello epilogue 0x5117cc.
    label('hello_guard')
    emit(ldr_x(3, 2, 0x48))              # aid
    items.append(('cbz_x', 3, 'hello_log'))
    emit(ldr_x(3, 2, 0x70))              # mid
    items.append(('cbz_x', 3, 'hello_log'))
    emit(ldr_w(3, 2, 0xF4))              # game_mode
    items.append(('cbz_w', 3, 'hello_log'))
    items.append(('b_abs', 0x511614))
    label('hello_log')
    prologue([(2, sess_slot)])
    append_str('hello_prefix')
    append_value([ldr_x(3, 31, sess_slot), ldr_x(1, 3, 0x48)])
    field_from_ptr('mid', sess_slot, 0x70)
    field_from_ptr('map', sess_slot, 0xF0, 'w')
    field_from_ptr('game', sess_slot, 0xF4, 'w')
    field_from_ptr('match', sess_slot, 0xF8, 'w')
    field_from_ptr('group', sess_slot, 0xFC, 'w')
    append_str('hello_suffix')
    write_buffer()
    epilogue([(2, sess_slot)])
    items.append(('b_abs', 0x5117CC))

    # --- BR join log (admitFirst / admitLater) -----------------------------
    # admitFirst hook at 0x51ad8c: match [sp,#0x468], session [sp,#0x470],
    # displaced ldr x0, [sp, #0x468], resume 0x51ad90.
    # admitLater hook at 0x51c2fc: match [sp,#0x4e8], session [sp,#0x4f0],
    # displaced ldr x2, [sp, #0x4e8], resume 0x51c300.
    def join_log(kind, match_off, sess_off, displaced, resume):
        label('join_' + kind)
        emit(ldr_x(3, 31, match_off))
        emit(ldrb_w(4, 3, 0x421))        # BR flag
        items.append(('cbz_w', 4, 'join_' + kind + '_orig'))
        emit(ldr_x(4, 31, sess_off))
        emit(sub_imm(31, 31, FRAME))
        emit(stp_x(29, 30, 31, FP_SLOT))
        emit(str_x(3, 31, match_slot))
        emit(str_x(4, 31, sess2_slot))
        emit(add_imm(0, 31, 0))
        append_str('join_' + kind + '_prefix')
        append_value([ldr_x(3, 31, sess2_slot), ldr_x(1, 3, 0x48)])
        field_from_ptr('mid', sess2_slot, 0x70)
        field_from_ptr('map', sess2_slot, 0xF0, 'w')
        field_from_ptr('game', sess2_slot, 0xF4, 'w')
        field_from_ptr('match', sess2_slot, 0xF8, 'w')
        field_from_ptr('group', sess2_slot, 0xFC, 'w')
        field_from_ptr('team', sess2_slot, 0x191, 'b')
        field_from_ptr('slot', sess2_slot, 0x192, 'b')
        field_from_ptr('roster', match_slot, 0x10)
        field_from_ptr('bots', match_slot, 0x580)
        field_alive(match_slot)
        field_from_ptr('phase', match_slot, 0x30)
        field_from_ptr('brphase', match_slot, 0x429, 'b')
        append_str('newline')
        write_buffer()
        epilogue([])
        label('join_' + kind + '_orig')
        emit(displaced)
        items.append(('b_abs', resume))

    join_log('first', 0x468, 0x470, ldr_x(0, 31, 0x468), 0x51AD90)
    join_log('later', 0x4E8, 0x4F0, ldr_x(2, 31, 0x4E8), 0x51C300)

    # --- countdown log ------------------------------------------------------
    # Hook at stepBattleRoyaleTimer+0xb0 (VA 0x4e84a0), reached only when
    # the displayed second changed.  x6 = match, x8 = remaining ms,
    # x9 = bundled seconds.  Displaced str w8, [sp, #0x54] runs first,
    # with the original sp; resume 0x4e84a4.
    label('timer_log')
    emit(str_w(8, 31, 0x54))
    prologue([(6, match_slot), (8, SAVE0 + 8), (9, SAVE0 + 16)])
    append_str('timer_prefix')
    append_value([ldr_x(1, 31, SAVE0 + 16)])
    append_str('remaining')
    append_value([ldr_x(1, 31, SAVE0 + 8)])
    field_from_ptr('phase', match_slot, 0x30)
    field_from_ptr('brphase', match_slot, 0x429, 'b')
    field_from_ptr('roster', match_slot, 0x10)
    field_from_ptr('bots', match_slot, 0x580)
    field_alive(match_slot)
    append_str('newline')
    write_buffer()
    epilogue([(6, match_slot), (8, SAVE0 + 8), (9, SAVE0 + 16)])
    items.append(('b_abs', 0x4E84A4))

    # --- helpers ------------------------------------------------------------
    # append_str: x0 = cursor, x1 = src, x2 = len -> x0 = new cursor.
    # Clobbers x1-x4.
    label('append_str')
    items.append(('cbz_x', 2, 'append_str_done'))
    label('append_str_loop')
    emit(0x38401423)                     # ldrb w3, [x1], #1
    emit(0x38001403)                     # strb w3, [x0], #1
    emit(sub_imm(2, 2, 1))
    items.append(('cbnz_x', 2, 'append_str_loop'))
    label('append_str_done')
    emit(RET)

    # append_u64: x0 = cursor, x1 = value -> x0 = new cursor.
    # Clobbers x1-x7.
    label('append_u64')
    emit(sub_imm(31, 31, 48))
    emit(stp_x(29, 30, 31, 32))
    emit(add_imm(2, 31, 32))             # digits end
    emit(mov_reg(3, 2))                  # reverse cursor
    emit(cmp_imm(1, 0))
    items.append(('b_ne', 'append_u64_loop'))
    emit(movz_x(4, 0x30))                # '0'
    emit(sub_imm(3, 3, 1))
    emit(0x39000064)                     # strb w4, [x3]
    branch('b', 'append_u64_copy')
    label('append_u64_loop')
    items.append(('cbz_x', 1, 'append_u64_copy'))
    emit(movz_x(4, 10))
    emit(udiv_x(5, 1, 4))
    emit(msub_x(6, 5, 4, 1))             # remainder
    emit(add_imm(6, 6, 0x30))
    emit(sub_imm(3, 3, 1))
    emit(0x39000066)                     # strb w6, [x3]
    emit(mov_reg(1, 5))
    branch('b', 'append_u64_loop')
    label('append_u64_copy')
    emit(sub_reg(2, 2, 3))               # len
    emit(mov_reg(1, 3))                  # src
    branch('bl', 'append_str')
    emit(ldp_x(29, 30, 31, 32))
    emit(add_imm(31, 31, 48))
    emit(RET)

    # write_line: x0 = buf, x1 = len -> write(2, buf, len).
    # Clobbers x0, x1, x2, x8.
    label('write_line')
    emit(mov_reg(2, 1))
    emit(mov_reg(1, 0))
    emit(movz_x(0, 2))
    emit(movz_x(8, 64))                  # __NR_write
    emit(SVC0)
    emit(RET)

    # --- resolve ------------------------------------------------------------
    labels = {}
    pc = CAVE_VA
    for item in items:
        if item[0] == 'label':
            labels[item[1]] = pc
        else:
            pc += 4
    code_len = pc - CAVE_VA
    pool_off = (code_len + 7) & ~7
    pool = bytearray()
    for name, data in STRINGS.items():
        labels['str_' + name] = CAVE_VA + pool_off + len(pool)
        pool += data
    assert pool_off + len(pool) <= CAVE_SIZE, (pool_off, len(pool))

    out = bytearray(CAVE_SIZE)
    pc = CAVE_VA
    for item in items:
        if item[0] == 'label':
            continue
        kind = item[0]
        if kind == 'insn':
            word = item[1]
        elif kind == 'b':
            word = b_insn(pc, labels[item[1]])
        elif kind == 'bl':
            word = b_insn(pc, labels[item[1]]) | 0x80000000
        elif kind == 'b_abs':
            word = b_insn(pc, item[1])
        elif kind in ('cbz_x', 'cbnz_x', 'cbz_w', 'cbnz_w'):
            base = {'cbz_x': 0xB4000000, 'cbnz_x': 0xB5000000,
                    'cbz_w': 0x34000000, 'cbnz_w': 0x35000000}[kind]
            delta = labels[item[2]] - pc
            assert delta % 4 == 0 and abs(delta) < (1 << 20)
            word = base | (((delta // 4) & 0x7FFFF) << 5) | item[1]
        elif kind == 'b_ne':
            delta = labels[item[1]] - pc
            assert delta % 4 == 0 and abs(delta) < (1 << 20)
            word = 0x54000001 | (((delta // 4) & 0x7FFFF) << 5)
        elif kind == 'adr':
            delta = labels[item[2]] - pc
            assert abs(delta) < (1 << 20)
            word = (0x10000000 | ((delta & 3) << 29)
                    | (((delta >> 2) & 0x7FFFF) << 5) | item[1])
        else:
            raise AssertionError(item)
        struct.pack_into('<I', out, pc - CAVE_VA, word)
        pc += 4
    out[pool_off:pool_off + len(pool)] = pool
    return bytes(out), labels


CAVE, LABELS = build_cave()


def sites():
    """(file_offset, original_bytes, patched_bytes, description)"""
    return [
        (off(0x51156C), bytes.fromhex('432440f9'),
         struct.pack('<I', b_insn(0x51156C, LABELS['hello_guard'])),
         'waiting-island HELLO cmd=5 fallback guard'),
        (off(0x51AD8C), bytes.fromhex('e03742f9'),
         struct.pack('<I', b_insn(0x51AD8C, LABELS['join_first'])),
         'waiting-island join log (admitFirst)'),
        (off(0x51C2FC), bytes.fromhex('e27742f9'),
         struct.pack('<I', b_insn(0x51C2FC, LABELS['join_later'])),
         'waiting-island join log (admitLater)'),
        (off(0x4E84A0), bytes.fromhex('e85700b9'),
         struct.pack('<I', b_insn(0x4E84A0, LABELS['timer_log'])),
         'waiting-island countdown log'),
        (off(0x51E2D8), bytes.fromhex('e3000034'),
         struct.pack('<I', NOP),
         'waiting-island BRGRI alive during brPhase=0'),
        (CAVE_OFF, bytes(CAVE_SIZE), CAVE, 'waiting-island cave'),
        (PHDR_OFF, PHDR_ORIGINAL, PHDR_PATCHED, 'LOAD filesz/memsz'),
    ]


def apply(data):
    data = bytearray(data)
    state = None
    for offset, original, patched, desc in sites():
        cur = bytes(data[offset:offset + len(original)])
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


def emit_java():
    print('// PHDR entry @0x108: patched hex %s -> %s'
          % (PHDR_ORIGINAL.hex(), PHDR_PATCHED.hex()))
    for offset, original, patched, desc in sites():
        if desc == 'LOAD filesz/memsz':
            continue
        if desc == 'waiting-island cave':
            # Trim trailing zero chunks like the earlier cave entries.
            end = len(patched)
            while end > 512 and not any(patched[end - 512:end]):
                end -= 512
            for i in range(0, end, 512):
                chunk = patched[i:i + 512]
                print('            new BytePatch(%#xL, "%s", "%s", '
                      '"waiting-island cave @%#x"),'
                      % (offset + i, bytes(len(chunk)).hex(), chunk.hex(),
                         offset + i))
            continue
        print('            new BytePatch(%#xL, "%s", "%s", "%s"),'
              % (offset, original.hex(), patched.hex(), desc))


def main(argv):
    if len(argv) == 2 and argv[1] == '--emit-java':
        emit_java()
        return 0
    if len(argv) != 3:
        raise SystemExit('usage: patch_waiting_island.py <input.so> <output.so>'
                         ' | --emit-java')
    with open(argv[1], 'rb') as fh:
        data = fh.read()
    out, msg = apply(data)
    with open(argv[2], 'wb') as fh:
        fh.write(out)
    print(msg)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))

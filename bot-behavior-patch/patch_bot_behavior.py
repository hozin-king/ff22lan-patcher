#!/usr/bin/env python3
"""FF22LAN: bot BR lebih sering naik mobil, rush, dan emote di waiting room.

Patch libmatchserver.so (Go arm64, simbol utuh). Semua situs diverifikasi
byte aslinya; binary tidak cocok / terpatch sebagian ditolak. Idempotent:
menjalankan pada hasil sendiri menghasilkan byte identik.

Komposisi: terapkan SETELAH patch_training_br_bot.py bila training bot
dipakai (cave perilaku di VA 0x592800, di luar cave training 0x590600;
LOAD R E filesz/memsz diperluas ke 0x583000 dari 0x580580 asli atau
0x582600 hasil patch training).

Env runtime (terbukti di binary):
  MATCH_BOT=1                  wajib, mengaktifkan bot BR (target 42)
  MATCH_BR_BOTS=<n>            opsional, target bot clamp 0..60
  MATCH_BR_BOT_DIFFICULTY=2    opsional, Brutal (hit chance dasar 0.48)
  MATCH_CS_BOT=1               hanya fallback bot CS statis, BUKAN AI
Tidak ada env vehicle/rush/emote; perilaku diatur patch ini.

Pemakaian: patch_bot_behavior.py <input.so> <output.so>
Input tidak diubah.
"""
import struct
import sys

CAVE_VA = 0x594600
CAVE_OFF = 0x584600
CAVE_SIZE = 0x800
PHDR3_OFF = 0xE8
FILESZ_OK = (0x580580, 0x582600, 0x584600, 0x585000)
NEW_FILESZ = 0x585000
SEND_VAR_ALL = 0x51DC90
EMOTE_HOOK_VA = 0x4F5DD4          # orr x4,xzr,#1 (awal fake-fire waiting)
EMOTE_HOOK_ORIG = 0xB24003E4
EMOTE_RETURN_VA = 0x4F5E28        # sesudah cabang fake-fire
# ID emote item terbukti dari server Node (level.js/LuckyWheel.js).
EMOTE_IDS = (909000002, 909000014, 909000063, 909000085, 909000094)


def ldr_off(word, off):
    """Ganti offset imm12 ldr d,[x27,#off] (skala 8)."""
    return (word & ~(0xFFF << 10)) | ((off // 8) << 10)


# (VA, kata asli, kata baru, keterangan)
WORD_PATCHES = [
    # --- kendaraan: ambang jarak tujuan 95/75 -> 42 (pool 0x5c78a8) ---
    (0x4F6BE4, 0xFD44B362, ldr_off(0xFD44B362, 0x8A8), "veh zone goal 95->42"),
    (0x4F74D0, 0xFD449362, ldr_off(0xFD449362, 0x8A8), "veh nav goal 75->42"),
    # --- kendaraan: radius cari 65->130 (pool 0x5c7990), 55->100 (0x5c7978) ---
    (0x4F6C10, 0xFD448360, ldr_off(0xFD448360, 0x990), "veh search r 65->130"),
    (0x4F74FC, 0xFD446B60, ldr_off(0xFD446B60, 0x978), "veh search r 55->100"),
    # --- kendaraan: jarak masuk 3.3 -> 4.5 (fmov d2,#4.5) ---
    (0x4F6C9C, 0xFD43D362, 0x1E625002, "veh enter dist 3.3->4.5"),
    (0x4F7594, 0xFD43D362, 0x1E625002, "veh enter dist 3.3->4.5"),
    # --- kendaraan: hapus pengecualian idx%3==2 (cmp x6,#2 -> #3) ---
    (0x4F74A0, 0xF10008DF, 0xF1000CDF, "veh idx%3 exclusion off"),
    # --- kendaraan: larangan zoneStage>=3 -> >=6 (stage maks 4 dari 5 stage) ---
    (0x4F6B50, 0xF1000CDF, 0xF10018DF, "veh zone stage block 3->6"),
    (0x4F742C, 0xF1000CDF, 0xF10018DF, "veh zone stage block 3->6"),
    # --- kendaraan: syarat HP kendaraan >120 -> >40 (cmp w7,#0x78->#0x28) ---
    (0x4F0C40, 0x7101E0FF, 0x7100A0FF, "veh hp>120 -> hp>40"),
    # --- rush: jarak tempur diinginkan Rusher 15->11, lain 24->16,
    #     Anchor/RankPusher 32 (ldr pool) -> 20 (fmov d1,#20) ---
    (0x4EAF48, 0x1E65D001, 0x1E64D001, "desired range rusher 15->11"),
    (0x4EAF68, 0x1E671001, 0x1E661001, "desired range other 24->16"),
    (0x4EAF60, 0xFD444361, 0x1E669001, "desired range anchor 32->20"),
    # --- rush: speed approach/flank 5.5 -> 6.0 (fmov d2,#6) ---
    (0x4EB4A0, 0x1E62D002, 0x1E631002, "combat approach speed 5.5->6"),
    (0x4EB1DC, 0x1E62D002, 0x1E631002, "flank steer speed 5.5->6"),
]

# Tabel main.brBotStyles VA 0xd040e0, 8 entri x 16 byte (role i64, oneTap, freestyle).
# Asli role: [0,1,2,3,4,5,4,0] -> baru [0,2,2,3,0,5,4,0]
# (Rusher 2->3, Flanker 1->2, Rifler 1->0, RankPusher 2->1).
STYLE_PATCHES = [
    (0xD040E0 + 1 * 16, 1, 2),
    (0xD040E0 + 4 * 16, 4, 0),
]


class Asm:
    """Assembler AArch64 minimal (subset pola patch_training_br_bot.py)."""

    def __init__(self, base):
        self.base = base
        self.words = []
        self.labels = {}

    @property
    def pc(self):
        return self.base + 4 * len(self.words)

    def label(self, name):
        self.labels[name] = self.pc

    def emit(self, w):
        self.words.append(w & 0xFFFFFFFF)

    def fix(self, kind, target, extra=0):
        self.words.append((kind, target, extra, self.pc))

    def ldrw(self, rt, rn, off): self.emit(0xB9400000 | ((off // 4) << 10) | (rn << 5) | rt)
    def strw(self, rt, rn, off): self.emit(0xB9000000 | ((off // 4) << 10) | (rn << 5) | rt)
    def strh(self, rt, rn, off): self.emit(0x79000000 | ((off // 2) << 10) | (rn << 5) | rt)
    def ldrx(self, rt, rn, off): self.emit(0xF9400000 | ((off // 8) << 10) | (rn << 5) | rt)
    def strx(self, rt, rn, off): self.emit(0xF9000000 | ((off // 8) << 10) | (rn << 5) | rt)
    def stp(self, r1, r2, rn, off):
        self.emit(0xA9000000 | ((off // 8) << 15) | (r2 << 10) | (rn << 5) | r1)
    def ldp(self, r1, r2, rn, off):
        self.emit(0xA9400000 | ((off // 8) << 15) | (r2 << 10) | (rn << 5) | r1)
    def addi(self, rd, rn, imm): self.emit(0x91000000 | (imm << 10) | (rn << 5) | rd)
    def subi(self, rd, rn, imm): self.emit(0xD1000000 | (imm << 10) | (rn << 5) | rd)
    def movw(self, rd, imm): self.emit(0x52800000 | (imm << 5) | rd)
    def movx(self, rd, imm): self.emit(0xD2800000 | (imm << 5) | rd)
    def adrp(self, rd, addr):
        imm = ((addr & ~0xFFF) - (self.pc & ~0xFFF)) >> 12
        self.emit(0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd)
    def b(self, t): self.fix('b', t)
    def bl(self, t): self.fix('bl', t)

    def frame(self, size):
        self.subi(31, 31, size)
        self.stp(29, 30, 31, size - 16)
        self.addi(29, 31, size - 16)

    def unframe(self, size):
        self.ldp(29, 30, 31, size - 16)
        self.addi(31, 31, size)

    def resolve(self):
        out = []
        for w in self.words:
            if isinstance(w, int):
                out.append(w)
                continue
            kind, target, extra, pc = w
            addr = self.labels[target] if isinstance(target, str) else target
            off = addr - pc
            assert off % 4 == 0 and -(1 << 27) <= off < (1 << 27), (kind, hex(pc))
            base = 0x14000000 if kind == 'b' else 0x94000000
            out.append(base | ((off >> 2) & 0x3FFFFFF))
        return b''.join(struct.pack('<I', w) for w in out)


def build_cave():
    """Cave emote waiting room.

    Masuk via b dari 0x4f5dd4 (cabang waitingEmoteAt, peluang 1/3 tiap
    timer 4,5-10,5 dtk). Konteks stepBRBots: bot=[sp,#0x490], m=[sp,#0x568].
    Payload cmd 369 sama persis handleEmote manusia:
    [ent u32][emoteID u32][EffIdx u8=0][IsLooping u8=0], kirim ke semua
    session manusia via sendVarAll(m, 369, payload, 10, 10, 1).
    Fake-fire asli dilewati (lompat ke 0x4f5e28).
    """
    a = Asm(CAVE_VA)
    SP = 31
    a.label('emote')
    a.ldrx(8, SP, 0x490)          # bot
    a.ldrx(9, SP, 0x568)          # m
    a.frame(0x40)
    a.strx(9, SP, 0x20)           # simpan m
    a.ldrw(10, 8, 0)              # ent
    a.strw(10, SP, 0x10)          # payload[0:4]
    a.ldrx(10, 8, 0x10)           # idx
    a.movx(11, len(EMOTE_IDS))
    a.emit(0x9AC00C00 | (11 << 16) | (10 << 5) | 12)   # udiv x12,x10,x11
    a.emit(0x9B000000 | (12 << 16) | (10 << 10) | (11 << 5) | 10)  # msub x10,x11,x12,x10
    a.adrp(12, CAVE_VA)           # tabel di halaman cave yang sama
    a.fix('addlabel', 'emote_ids', 12)
    a.emit(0xB8604000 | (10 << 16) | (12 << 5) | 10)   # ldr w10,[x12,x10,lsl #2]
    a.strw(10, SP, 0x14)          # payload[4:8] emoteID
    a.strh(31, SP, 0x18)          # payload[8:10] EffIdx=0 IsLooping=0
    a.ldrx(0, SP, 0x20)           # m
    a.movw(1, 369)                # CmdEmote
    a.addi(2, SP, 0x10)           # payload
    a.movx(3, 10)
    a.movx(4, 10)
    a.movx(5, 1)
    a.bl(SEND_VAR_ALL)
    a.unframe(0x40)
    a.b(EMOTE_RETURN_VA)
    a.label('emote_ids')
    code = a.resolve_with_data()
    return code


def _resolve_with_data(self):
    out = bytearray()
    for w in self.words:
        if isinstance(w, int):
            out += struct.pack('<I', w)
            continue
        kind, target, extra, pc = w
        addr = self.labels[target] if isinstance(target, str) else target
        off = addr - pc
        if kind in ('b', 'bl'):
            assert off % 4 == 0 and -(1 << 27) <= off < (1 << 27), (kind, hex(pc))
            base = 0x14000000 if kind == 'b' else 0x94000000
            out += struct.pack('<I', base | ((off >> 2) & 0x3FFFFFF))
        elif kind == 'addlabel':
            # add x{extra}, x{extra}, #(addr & 0xfff)
            out += struct.pack('<I', 0x91000000 | ((addr & 0xFFF) << 10)
                               | (extra << 5) | extra)
        else:
            raise AssertionError(kind)
    for eid in EMOTE_IDS:
        out += struct.pack('<I', eid)
    return bytes(out)


Asm.resolve_with_data = _resolve_with_data


def branch_word(from_va, to_va):
    off = to_va - from_va
    assert off % 4 == 0 and -(1 << 27) <= off < (1 << 27)
    return 0x14000000 | ((off >> 2) & 0x3FFFFFF)


def patch(data):
    if len(data) < 0xD05000:
        raise SystemExit('binary terlalu kecil, bukan libmatchserver.so yang dikenal')
    out = bytearray(data)

    def getw(va):
        return struct.unpack_from('<I', out, va - 0x10000)[0]

    def setw(va, w):
        struct.pack_into('<I', out, va - 0x10000, w)

    # phdr LOAD R E (indeks 3 di 0xe8): filesz +0x20, memsz +0x28
    filesz, memsz = struct.unpack_from('<QQ', out, PHDR3_OFF + 0x20)
    if filesz != memsz or filesz not in FILESZ_OK:
        raise SystemExit('phdr LOAD R E tidak dikenal: filesz=%#x memsz=%#x'
                         % (filesz, memsz))
    already = filesz == NEW_FILESZ

    cave = build_cave()
    assert len(cave) <= CAVE_SIZE
    region = bytes(out[CAVE_OFF:CAVE_OFF + CAVE_SIZE])
    if already:
        if region[:len(cave)] != cave or any(region[len(cave):]):
            raise SystemExit('cave perilaku tidak cocok (terpatch sebagian?)')
    else:
        if any(region):
            raise SystemExit('region cave perilaku tidak kosong, menolak menimpa')

    hook_new = branch_word(EMOTE_HOOK_VA, CAVE_VA)
    sites = WORD_PATCHES + [(EMOTE_HOOK_VA, EMOTE_HOOK_ORIG, hook_new,
                             'emote hook -> cave')]
    for va, orig, new, desc in sites:
        cur = getw(va)
        if cur == new:
            continue
        if cur != orig:
            raise SystemExit('situs %#x (%s) tidak cocok: %#010x, '
                             'diharapkan %#010x atau %#010x'
                             % (va, desc, cur, orig, new))
        setw(va, new)

    for va, orig, new in STYLE_PATCHES:
        cur, = struct.unpack_from('<q', out, va - 0x10000)
        if cur == new:
            continue
        if cur != orig:
            raise SystemExit('style %#x tidak cocok: %d, diharapkan %d/%d'
                             % (va, cur, orig, new))
        struct.pack_into('<q', out, va - 0x10000, new)

    out[CAVE_OFF:CAVE_OFF + len(cave)] = cave
    struct.pack_into('<QQ', out, PHDR3_OFF + 0x20, NEW_FILESZ, NEW_FILESZ)
    return bytes(out)


def main(argv):
    if len(argv) != 3:
        raise SystemExit('pemakaian: patch_bot_behavior.py <input.so> <output.so>')
    with open(argv[1], 'rb') as f:
        data = f.read()
    out = patch(data)
    # bukti idempotent internal: patch hasil sendiri harus identik
    assert patch(out) == out, 'tidak idempotent'
    with open(argv[2], 'wb') as f:
        f.write(out)
    print('OK %s -> %s (%d byte, idempotent terverifikasi)'
          % (argv[1], argv[2], len(out)))


if __name__ == '__main__':
    main(sys.argv)

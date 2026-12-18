#!/usr/bin/env python3
"""FF22LAN: spawn kendaraan/senjata/item menempel permukaan yang benar.

Audit libmatchserver.so (Go arm64, simbol utuh, FF22LAN 1.70.0) atas
data tertanam + disassembly (angka audit di README.md direktori ini):

BR Bermuda
* seedBattleRoyaleWorld: container dengan loot_y prahitung dipakai
  buta tanpa validasi permukaan (24 dari 1374 titik akhir terkubur
  >0,15 m di bawah lantai collider server, 6 di antaranya >0,5 m);
  poi_loot (287 titik) sama sekali tanpa ground snap dan 3 titik
  terkubur 0,62-0,73 m di bawah lantai, sementara 284 titik lain
  persis surface+0,08. Mushroom sudah di-snap dan tidak diubah.
* initBRVehicles hanya membaca groundY heightmap, bukan surfaceY
  lantai: kendaraan yang titiknya di lantai/atap bisa terkubur di
  bawah lantai itu, dan 1 titik dermaga (1288,83, 0,83, -83,54;
  heightmap -9,07 air, lantai collider 0,04) dilewati seed lama
  karena groundY<-0,5. Origin kendaraan memang ~0,5-0,8 m di atas
  permukaan; kendaraan atap/jembatan TIDAK diturunkan ke heightmap
  dan Y 62 kendaraan lama tidak berubah.
* spawnSupplyCrateLoot memakai groundY heightmap untuk cincin loot
  di sekitar crate: crate yang mendarat di atap/lantai menaruh loot
  di terrain di bawah bangunan (di dalam bangunan).
* pickBRDropPoint memakai groundY heightmap: titik airdrop di atas
  bangunan berakhir di terrain di dalam bangunan.
* dropToGround (senjata/item yang di-drop pemain) memakai posisi
  pemain apa adanya di semua mode: drop sambil lompat/jatuh =
  item melayang di Y pemain.

CS arena / Training / Lone Wolf (+ sosial)
* Tidak ada spawn kendaraan/loot dunia di mode ini (kendaraan hanya
  BR: initBRVehicles/streamBRVehiclesTo bergerbang flag BR; senjata
  CS dari shop, Training dari rack/shop, Lone Wolf equip bawaan).
  Death loot juga hanya BR (killEntity -> dropBattleRoyaleInventory
  bergerbang flag BR). Yang bisa melayang adalah item drop pemain.
* Ground snap item drop memakai data arena/respawn yang sudah
  terbukti dipakai patch lain, tanpa mengarang collider:
  CS = interpolasi Y spawnA->spawnB arena aktif (Match+0x148/0x160,
  sama seperti arena_y cave CS), Training = Y titik respawn
  battleZoneSpawns terdekat (42 titik, sama seperti nearest_pt cave
  training), Lone Wolf = Y spawn loneWolfSpawn (6,0), sosial = 8,0.
  Snap mode non-BR dibatasi jendela lompat (-1,6..+1,6 m dari
  permukaan acuan, hanya bila selisih >+0,55/<-0,35) agar item di
  platform bertingkat tidak diteleport ke lantai acuan.
* BR item drop: fase waiting memakai waitingGroundY, fase battle
  memakai surfaceY lantai Bermuda, fase pesawat tidak diubah.

Yang sengaja TIDAK diubah: Y di atas permukaan pada container/
kendaraan (loot_y dan titik kendaraan berasal dari data klien;
sebagian terbukti di atap/struktur yang tidak ada di collider
lantai server, menurunkannya ke heightmap justru menguburnya),
titik spawn pemain/bot (sudah ditangani patch training/CS),
GameOpeningInfo/matchmaker.

Patch cave VA 0x595800 (file offset 0x585800, alokasi 0x800,
LOAD R E filesz/memsz -> 0x586000; sesudah cave training 0x590600,
CS 0x592600, behavior 0x594600, plane-drop 0x595000). Semua situs
diverifikasi byte aslinya; binary tidak cocok / cave terisi asing /
terpatch sebagian ditolak dan tidak ada yang ditulis. Idempotent.
Input tidak diubah. Belum uji perangkat.

Pemakaian: patch_spawn_ground.py <input.so> <output.so>
           patch_spawn_ground.py --emit-java
"""
import struct
import sys

CAVE_VA = 0x595800
CAVE_OFF = 0x585800
CAVE_SIZE = 0x800
NEW_FILESZ = 0x586000
FILESZ_OK = (0x580580, 0x582600, 0x583000, 0x584600, 0x585000,
             0x585800, 0x586000)

SURFACE_Y = 0x4FC380       # (*brWorldColliderSet).surfaceY
WAITING_Y = 0x4FB2F0       # (*brWorldColliderSet).waitingGroundY
BERMUDA_NAV = 0x11960E0    # main.bermudaNav
RESPAWN_POINTS = 0x1180CE0  # main.battleZoneSpawns []vec3 len 42

EQ, NE, HS, LO, MI, PL, HI, LS, GE, LT, GT, LE = \
    0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13
SP = 31


class Asm:
    """Assembler AArch64 minimal dengan label + fixup (subset cave ini)."""

    def __init__(self, base):
        self.base = base
        self.words = []
        self.labels = {}

    @property
    def pc(self):
        return self.base + 4 * len(self.words)

    def label(self, name):
        assert name not in self.labels, name
        self.labels[name] = self.pc

    def emit(self, w):
        self.words.append(w & 0xFFFFFFFF)

    def fix(self, kind, target, extra=0):
        self.words.append((kind, target, extra, self.pc))

    def ret(self):
        self.emit(0xD65F03C0)

    def nop(self):
        self.emit(0xD503201F)

    def ldrb(self, rt, rn, off):
        self.emit(0x39400000 | (off << 10) | (rn << 5) | rt)

    def ldrw(self, rt, rn, off):
        self.emit(0xB9400000 | ((off // 4) << 10) | (rn << 5) | rt)

    def ldrx(self, rt, rn, off):
        self.emit(0xF9400000 | ((off // 8) << 10) | (rn << 5) | rt)

    def strx(self, rt, rn, off):
        self.emit(0xF9000000 | ((off // 8) << 10) | (rn << 5) | rt)

    def ldrd(self, rt, rn, off):
        self.emit(0xFD400000 | ((off // 8) << 10) | (rn << 5) | rt)

    def strd(self, rt, rn, off):
        self.emit(0xFD000000 | ((off // 8) << 10) | (rn << 5) | rt)

    def stp(self, r1, r2, rn, off):
        self.emit(0xA9000000 | ((off // 8) << 15) | (r2 << 10)
                  | (rn << 5) | r1)

    def ldp(self, r1, r2, rn, off):
        self.emit(0xA9400000 | ((off // 8) << 15) | (r2 << 10)
                  | (rn << 5) | r1)

    def addi(self, rd, rn, imm):
        self.emit(0x91000000 | (imm << 10) | (rn << 5) | rd)

    def subi(self, rd, rn, imm):
        self.emit(0xD1000000 | (imm << 10) | (rn << 5) | rd)

    def movx(self, rd, imm):
        self.emit(0xD2800000 | (imm << 5) | rd)

    def cmpi(self, rn, imm):
        self.emit(0xF100001F | (imm << 10) | (rn << 5))

    def cmpiw(self, rn, imm):
        self.emit(0x7100001F | (imm << 10) | (rn << 5))

    def cmpr(self, rn, rm):
        self.emit(0xEB00001F | (rm << 16) | (rn << 5))

    def addshift(self, rd, rn, rm, sh):
        self.emit(0x8B000000 | (rm << 16) | (sh << 10) | (rn << 5) | rd)

    def fmovd(self, rd, rn):
        self.emit(0x1E604000 | (rn << 5) | rd)

    def fadd(self, rd, rn, rm):
        self.emit(0x1E602800 | (rm << 16) | (rn << 5) | rd)

    def fsub(self, rd, rn, rm):
        self.emit(0x1E603800 | (rm << 16) | (rn << 5) | rd)

    def fmul(self, rd, rn, rm):
        self.emit(0x1E600800 | (rm << 16) | (rn << 5) | rd)

    def fdiv(self, rd, rn, rm):
        self.emit(0x1E601800 | (rm << 16) | (rn << 5) | rd)

    def fcmp(self, rn, rm):
        self.emit(0x1E602000 | (rm << 16) | (rn << 5))

    def fcsel(self, rd, rn, rm, cond):
        self.emit(0x1E600C00 | (rm << 16) | (cond << 12) | (rn << 5) | rd)

    def adrp(self, rd, addr):
        imm = ((addr & ~0xFFF) - (self.pc & ~0xFFF)) >> 12
        self.emit(0x90000000 | ((imm & 3) << 29)
                  | (((imm >> 2) & 0x7FFFF) << 5) | rd)

    def b(self, t):
        self.fix('b', t)

    def bl(self, t):
        self.fix('bl', t)

    def bcond(self, cond, t):
        self.fix('bcond', t, cond)

    def tbz(self, rt, bit, t):
        self.fix('tbz', t, (rt, bit))

    def tbnz(self, rt, bit, t):
        self.fix('tbnz', t, (rt, bit))

    def cbz(self, rt, t):
        self.fix('cbz', t, rt)

    def ldrdlit(self, rt, t):
        self.fix('ldrdlit', t, rt)

    def frame(self, size):
        self.subi(SP, SP, size)
        self.stp(29, 30, SP, size - 16)
        self.addi(29, SP, size - 16)

    def unframe(self, size):
        self.ldp(29, 30, SP, size - 16)
        self.addi(SP, SP, size)

    def const_double(self, name, value):
        while self.pc % 8:
            self.nop()
        self.label(name)
        lo, hi = struct.unpack('<II', struct.pack('<d', value))
        self.emit(lo)
        self.emit(hi)

    def resolve(self):
        out = bytearray()
        for w in self.words:
            if isinstance(w, int):
                out += struct.pack('<I', w & 0xFFFFFFFF)
                continue
            kind, target, extra, pc = w
            addr = self.labels[target] if isinstance(target, str) else target
            off = addr - pc
            if kind in ('b', 'bl'):
                assert off % 4 == 0 and -(1 << 27) <= off < (1 << 27), \
                    (kind, hex(pc))
                base = 0x14000000 if kind == 'b' else 0x94000000
                word = base | ((off >> 2) & 0x3FFFFFF)
            elif kind == 'bcond':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
                word = 0x54000000 | (((off >> 2) & 0x7FFFF) << 5) | extra
            elif kind in ('tbz', 'tbnz'):
                rt, bit = extra
                assert bit < 32 and off % 4 == 0 \
                    and -(1 << 15) <= off < (1 << 15)
                base = 0x36000000 if kind == 'tbz' else 0x37000000
                word = base | (bit << 19) | (((off >> 2) & 0x3FFF) << 5) | rt
            elif kind == 'cbz':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
                word = 0xB4000000 | (((off >> 2) & 0x7FFFF) << 5) | extra
            elif kind == 'ldrdlit':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
                word = 0x5C000000 | (((off >> 2) & 0x7FFFF) << 5) | extra
            else:
                raise AssertionError(kind)
            out += struct.pack('<I', word)
        return bytes(out)


def build_cave():
    a = Asm(CAVE_VA)
    labels = {}

    def nav_arg():
        a.adrp(0, BERMUDA_NAV)
        a.addi(0, 0, BERMUDA_NAV & 0xFFF)

    # ---- helper: snap_bounded(d0=y, d1=ground) -> d0 ----
    # Mode non-BR: hanya jendela lompat. diff>+0,55 atau diff<-0,35
    # dan |diff|<1,6 -> ground+0,08; selain itu y apa adanya.
    a.label('snap_bounded')
    a.fsub(2, 0, 1)
    a.ldrdlit(3, 'const_055')
    a.fcmp(2, 3)
    a.bcond(LS, 'snapb_low')
    a.ldrdlit(3, 'const_16')
    a.fcmp(2, 3)
    a.bcond(HS, 'snapb_ret')
    a.b('snapb_snap')
    a.label('snapb_low')
    a.ldrdlit(3, 'const_m035')
    a.fcmp(2, 3)
    a.bcond(GE, 'snapb_ret')
    a.ldrdlit(3, 'const_m16')
    a.fcmp(2, 3)
    a.bcond(LS, 'snapb_ret')
    a.label('snapb_snap')
    a.ldrdlit(3, 'const_008')
    a.fadd(0, 1, 3)
    a.label('snapb_ret')
    a.ret()

    # ---- helper: snap_br(d0=y, d1=surface) -> d0 ----
    # Permukaan lantai asli: diff>+0,35 (melayang) atau diff<-0,15
    # (terkubur) -> surface+0,08.
    a.label('snap_br')
    a.fsub(2, 0, 1)
    a.ldrdlit(3, 'const_035')
    a.fcmp(2, 3)
    a.bcond(HI, 'snapbr_snap')
    a.ldrdlit(3, 'const_m015')
    a.fcmp(2, 3)
    a.bcond(GE, 'snapbr_ret')
    a.label('snapbr_snap')
    a.ldrdlit(3, 'const_008')
    a.fadd(0, 1, 3)
    a.label('snapbr_ret')
    a.ret()

    # ---- helper: arena_y(x0=match, d0=x, d1=z) -> d0=y ----
    # Interpolasi spawnA (Match+0x148) -> spawnB (Match+0x160),
    # t proyeksi XZ diclamp 0..1. Sama seperti cave CS.
    a.label('arena_y')
    a.ldrd(2, 0, 0x148)
    a.ldrd(3, 0, 0x158)
    a.ldrd(4, 0, 0x160)
    a.ldrd(5, 0, 0x170)
    a.fsub(6, 4, 2)
    a.fsub(7, 5, 3)
    a.fsub(0, 0, 2)
    a.fmul(0, 0, 6)
    a.fsub(1, 1, 3)
    a.fmul(1, 1, 7)
    a.fadd(0, 0, 1)
    a.fmul(6, 6, 6)
    a.fmul(7, 7, 7)
    a.fadd(6, 6, 7)
    a.ldrdlit(7, 'const_zero')
    a.fcmp(6, 7)
    a.bcond(EQ, 'arena_t0')
    a.fdiv(0, 0, 6)
    a.fcmp(0, 7)
    a.fcsel(0, 7, 0, LT)
    a.ldrdlit(7, 'const_one')
    a.fcmp(0, 7)
    a.fcsel(0, 7, 0, GT)
    a.b('arena_have_t')
    a.label('arena_t0')
    a.ldrdlit(0, 'const_zero')
    a.label('arena_have_t')
    a.ldrd(2, 0, 0x150)
    a.ldrd(3, 0, 0x168)
    a.fsub(3, 3, 2)
    a.fmul(0, 0, 3)
    a.fadd(0, 0, 2)
    a.ret()

    # ---- helper: nearest_training(d0=x, d1=z) -> d0=y ----
    # Y titik respawn battleZoneSpawns terdekat (XZ). Sama seperti
    # nearest_pt cave training.
    a.label('nearest_training')
    a.fmovd(3, 0)
    a.fmovd(4, 1)
    a.ldrdlit(5, 'const_big')
    a.ldrdlit(6, 'const_861')
    a.adrp(9, RESPAWN_POINTS)
    a.addi(9, 9, RESPAWN_POINTS & 0xFFF)
    a.ldp(10, 11, 9, 0)              # ptr, len
    a.movx(12, 0)
    a.label('near_loop')
    a.cmpr(12, 11)
    a.bcond(GE, 'near_done')
    a.addshift(13, 10, 12, 3)
    a.addshift(13, 13, 12, 4)        # &titik[i] (24 byte/elemen)
    a.ldrd(7, 13, 0)
    a.fsub(7, 7, 3)
    a.fmul(7, 7, 7)
    a.ldrd(2, 13, 16)
    a.fsub(2, 2, 4)
    a.fmul(2, 2, 2)
    a.fadd(7, 7, 2)                  # jarak2 XZ
    a.fcmp(7, 5)
    a.bcond(HS, 'near_next')
    a.fmovd(5, 7)
    a.ldrd(6, 13, 8)                 # y terbaik
    a.label('near_next')
    a.addi(12, 12, 1)
    a.b('near_loop')
    a.label('near_done')
    a.fmovd(0, 6)
    a.ret()

    # ---- 1. dropToGround entry: snap Y item drop semua mode ----
    # Masuk via b dari 0x5146a0 (pengganti ldr x16,[x28,#0x10]).
    # Argumen: x0=session, w1..w4, x5..x7, d0=x, d1=y, d2=z.
    labels['drop_entry'] = a.pc
    a.frame(0xC0)
    a.stp(0, 1, SP, 0x40)
    a.stp(2, 3, SP, 0x50)
    a.stp(4, 5, SP, 0x60)
    a.stp(6, 7, SP, 0x70)
    a.strd(0, SP, 0x80)
    a.strd(1, SP, 0x88)
    a.strd(2, SP, 0x90)
    a.ldrx(16, 0, 0x38)              # session.match
    a.cbz(16, 'drop_done')
    a.strx(16, SP, 0x98)
    a.ldrb(17, 16, 0x421)            # BR
    a.tbnz(17, 0, 'drop_br')
    a.ldrb(17, 16, 0x410)            # training
    a.tbnz(17, 0, 'drop_training')
    a.ldrb(17, 16, 0x422)            # Lone Wolf
    a.tbnz(17, 0, 'drop_lw')
    a.ldrb(17, 16, 0x420)            # sosial
    a.tbnz(17, 0, 'drop_social')
    # CS: flag lain mati + host game_mode 15
    a.ldrx(16, 16, 0)                # host session
    a.cbz(16, 'drop_done')
    a.ldrw(17, 16, 0xF4)
    a.cmpiw(17, 15)
    a.bcond(NE, 'drop_done')
    a.ldrx(0, SP, 0x98)
    a.ldrd(0, SP, 0x80)
    a.ldrd(1, SP, 0x90)
    a.bl('arena_y')
    a.fmovd(1, 0)
    a.ldrd(0, SP, 0x88)
    a.bl('snap_bounded')
    a.strd(0, SP, 0x88)
    a.b('drop_done')
    a.label('drop_br')
    a.ldrb(17, 16, 0x429)            # brPhase
    a.cmpiw(17, 1)                   # pesawat: jangan diubah
    a.bcond(EQ, 'drop_done')
    a.cmpiw(17, 0)                   # waiting island
    a.bcond(EQ, 'drop_waiting')
    nav_arg()
    a.ldrd(0, SP, 0x80)
    a.ldrd(1, SP, 0x90)
    a.ldrd(2, SP, 0x88)              # fromY = Y pemain
    a.bl(SURFACE_Y)
    a.b('drop_br_snap')
    a.label('drop_waiting')
    nav_arg()
    a.ldrd(0, SP, 0x80)
    a.ldrd(1, SP, 0x90)
    a.bl(WAITING_Y)
    a.label('drop_br_snap')
    a.fmovd(1, 0)
    a.ldrd(0, SP, 0x88)
    a.bl('snap_br')
    a.strd(0, SP, 0x88)
    a.b('drop_done')
    a.label('drop_training')
    a.ldrd(0, SP, 0x80)
    a.ldrd(1, SP, 0x90)
    a.bl('nearest_training')
    a.fmovd(1, 0)
    a.ldrd(0, SP, 0x88)
    a.bl('snap_bounded')
    a.strd(0, SP, 0x88)
    a.b('drop_done')
    a.label('drop_lw')
    a.ldrdlit(1, 'const_6')
    a.ldrd(0, SP, 0x88)
    a.bl('snap_bounded')
    a.strd(0, SP, 0x88)
    a.b('drop_done')
    a.label('drop_social')
    a.ldrdlit(1, 'const_8')
    a.ldrd(0, SP, 0x88)
    a.bl('snap_bounded')
    a.strd(0, SP, 0x88)
    a.label('drop_done')
    a.ldp(0, 1, SP, 0x40)
    a.ldp(2, 3, SP, 0x50)
    a.ldp(4, 5, SP, 0x60)
    a.ldp(6, 7, SP, 0x70)
    a.ldrd(0, SP, 0x80)
    a.ldrd(1, SP, 0x88)
    a.ldrd(2, SP, 0x90)
    a.unframe(0xC0)
    a.emit(0xF9400B90)               # ldr x16,[x28,#0x10] asli
    a.b(0x5146A4)

    # ---- 2. poi_loot: angkat titik terkubur ke surface+0,08 ----
    # Masuk via bl dari 0x4e7488 (pengganti str d5,[sp,#0x248]);
    # d3=x, d4=y, d5=z. Hanya angkat, tidak pernah menurunkan.
    labels['poi_snap'] = a.pc
    a.frame(0xC0)
    a.stp(0, 1, SP, 0x40)
    a.stp(2, 3, SP, 0x50)
    a.stp(4, 5, SP, 0x60)
    a.stp(6, 7, SP, 0x70)
    a.strd(3, SP, 0x80)
    a.strd(4, SP, 0x88)
    a.strd(5, SP, 0x90)
    nav_arg()
    a.fmovd(0, 3)
    a.fmovd(1, 5)
    a.fmovd(2, 4)
    a.bl(SURFACE_Y)
    a.ldrd(4, SP, 0x88)
    a.ldrdlit(3, 'const_015')
    a.fsub(3, 0, 3)
    a.fcmp(4, 3)
    a.bcond(GE, 'poi_done')
    a.ldrdlit(3, 'const_008')
    a.fadd(4, 0, 3)
    a.strd(4, SP, 0x88)
    a.label('poi_done')
    a.ldp(0, 1, SP, 0x40)
    a.ldp(2, 3, SP, 0x50)
    a.ldp(4, 5, SP, 0x60)
    a.ldp(6, 7, SP, 0x70)
    a.ldrd(3, SP, 0x80)
    a.ldrd(4, SP, 0x88)
    a.ldrd(5, SP, 0x90)
    a.strd(5, SP, 0xC0 + 0x248)      # str asli ke frame pemanggil
    a.unframe(0xC0)
    a.ret()

    # ---- 3. container loot_y: angkat yang terkubur ----
    # Masuk via bl dari 0x4e7c64 (pengganti adrp x27,0x5c7000);
    # d0=x, d1=z, d2=y asli, d3=Y final (loot_y / hasil snap lama).
    # Kembali dengan x27=0x5c7000 seperti instruksi asli.
    labels['cont_snap'] = a.pc
    a.frame(0xC0)
    a.stp(0, 1, SP, 0x40)
    a.stp(2, 3, SP, 0x50)
    a.stp(4, 5, SP, 0x60)
    a.stp(6, 7, SP, 0x70)
    a.strd(0, SP, 0x80)
    a.strd(1, SP, 0x88)
    a.strd(2, SP, 0x90)
    a.strd(3, SP, 0x98)
    a.fmovd(2, 3)                    # fromY = Y final
    nav_arg()
    a.bl(SURFACE_Y)
    a.ldrd(3, SP, 0x98)
    a.ldrdlit(4, 'const_015')
    a.fsub(4, 0, 4)
    a.fcmp(3, 4)
    a.bcond(GE, 'cont_done')
    a.ldrdlit(4, 'const_008')
    a.fadd(3, 0, 4)
    a.strd(3, SP, 0x98)
    a.label('cont_done')
    a.ldp(0, 1, SP, 0x40)
    a.ldp(2, 3, SP, 0x50)
    a.ldp(4, 5, SP, 0x60)
    a.ldp(6, 7, SP, 0x70)
    a.ldrd(0, SP, 0x80)
    a.ldrd(1, SP, 0x88)
    a.ldrd(2, SP, 0x90)
    a.ldrd(3, SP, 0x98)
    a.unframe(0xC0)
    a.adrp(27, 0x5C7000)             # instruksi asli
    a.ret()

    # ---- 4/5/6. surface pengganti groundY heightmap ----
    # vehicle: fromY = Y tersimpan titik kendaraan ([sp,#0x80]
    # frame initBRVehicles). Hasil dipakai logika lama persis
    # (skip bila <-0,5; angkat ke hasil+0,5 bila Y<hasil+0,15).
    labels['veh_surface'] = a.pc
    a.ldrd(2, SP, 0x80)
    a.b('surface_call')
    # crate loot: fromY = Y crate ([sp,#0x138] frame
    # spawnSupplyCrateLoot), XZ = titik cincin loot.
    labels['crate_surface'] = a.pc
    a.ldrd(2, SP, 0x138)
    a.b('surface_call')
    # airdrop: crate turun dari langit, permukaan = lantai
    # tertinggi di XZ itu (atap), fromY besar.
    labels['drop_surface'] = a.pc
    a.ldrdlit(2, 'const_10000')
    a.label('surface_call')
    a.frame(0x70)
    a.strd(0, SP, 0x40)
    a.strd(1, SP, 0x48)
    a.strd(2, SP, 0x50)
    nav_arg()
    a.ldrd(0, SP, 0x40)
    a.ldrd(1, SP, 0x48)
    a.ldrd(2, SP, 0x50)
    a.bl(SURFACE_Y)
    a.unframe(0x70)
    a.ret()

    # ---- konstanta ----
    a.const_double('const_zero', 0.0)
    a.const_double('const_one', 1.0)
    a.const_double('const_008', 0.08)
    a.const_double('const_015', 0.15)
    a.const_double('const_m015', -0.15)
    a.const_double('const_035', 0.35)
    a.const_double('const_m035', -0.35)
    a.const_double('const_055', 0.55)
    a.const_double('const_16', 1.6)
    a.const_double('const_m16', -1.6)
    a.const_double('const_6', 6.0)
    a.const_double('const_8', 8.0)
    a.const_double('const_861', 8.61)
    a.const_double('const_10000', 10000.0)
    a.const_double('const_big', 1e18)

    data = a.resolve()
    assert len(data) <= CAVE_SIZE, len(data)
    return data, labels


def branch_word(from_va, to_va, link=False):
    delta = to_va - from_va
    assert delta % 4 == 0
    return (0x94000000 if link else 0x14000000) | ((delta // 4) & 0x3FFFFFF)


# VA situs -> (kata asli, label cave, pakai bl, keterangan)
HOOKS = [
    (0x5146A0, 0xF9400B90, 'drop_entry', False,
     'spawn-ground dropToGround entry'),
    (0x4E7488, 0xFD0127E5, 'poi_snap', True,
     'spawn-ground poi_loot snap'),
    (0x4E7C64, 0x9000071B, 'cont_snap', True,
     'spawn-ground container loot_y snap'),
    (0x539B74, 0x94000E93, 'veh_surface', True,
     'spawn-ground vehicle surfaceY'),
    (0x4DEFC0, 0x94017980, 'crate_surface', True,
     'spawn-ground supply crate loot surfaceY'),
    (0x4DE594, 0x94017C0B, 'drop_surface', True,
     'spawn-ground airdrop point surfaceY'),
    (0x4DE614, 0x94017BEB, 'drop_surface', True,
     'spawn-ground airdrop fallback surfaceY'),
    (0x4DE658, 0x94017BDA, 'drop_surface', True,
     'spawn-ground airdrop center surfaceY'),
]


def patch(data):
    if len(data) < CAVE_OFF + CAVE_SIZE:
        raise SystemExit('berkas terlalu kecil, bukan libmatchserver.so ini')
    out = bytearray(data)
    cave, labels = build_cave()

    for va, orig, label, link, what in HOOKS:
        new = branch_word(va, labels[label], link)
        cur = struct.unpack_from('<I', out, va - 0x10000)[0]
        if cur not in (orig, new):
            raise SystemExit('%s @%#x tidak cocok: %#010x' % (what, va, cur))
        struct.pack_into('<I', out, va - 0x10000, new)

    filesz = struct.unpack_from('<Q', out, 0x108)[0]
    memsz = struct.unpack_from('<Q', out, 0x110)[0]
    if filesz not in FILESZ_OK or memsz not in FILESZ_OK:
        raise SystemExit('phdr LOAD R E tidak cocok: filesz=%#x memsz=%#x'
                         % (filesz, memsz))
    struct.pack_into('<Q', out, 0x108, NEW_FILESZ)
    struct.pack_into('<Q', out, 0x110, NEW_FILESZ)

    region = bytes(out[CAVE_OFF:CAVE_OFF + CAVE_SIZE])
    padded = cave + bytes(CAVE_SIZE - len(cave))
    if region != padded and any(region):
        raise SystemExit('cave spawn-ground terisi asing (terpatch sebagian?)')
    out[CAVE_OFF:CAVE_OFF + CAVE_SIZE] = padded
    return bytes(out), labels


def emit_java():
    cave, labels = build_cave()
    for va, orig, label, link, what in HOOKS:
        new = branch_word(va, labels[label], link)
        print('            new BytePatch(%#xL, "%s", "%s", "%s"),'
              % (va - 0x10000, struct.pack('<I', orig).hex(),
                 struct.pack('<I', new).hex(), what))
    padded = cave + bytes(CAVE_SIZE - len(cave))
    for i in range(0, CAVE_SIZE, 512):
        chunk = padded[i:i + 512]
        if not any(chunk):
            continue
        end = len(chunk)
        while end > 16 and not any(chunk[end - 16:end]):
            end -= 16
        chunk = chunk[:end]
        print('            new BytePatch(%#xL, "%s", "%s", '
              '"spawn-ground cave @%#x"),'
              % (CAVE_OFF + i, bytes(len(chunk)).hex(), chunk.hex(),
                 CAVE_OFF + i))


def main(argv):
    if len(argv) == 2 and argv[1] == '--emit-java':
        emit_java()
        return 0
    if len(argv) != 3:
        raise SystemExit(__doc__.splitlines()[-3])
    with open(argv[1], 'rb') as f:
        data = f.read()
    out, labels = patch(data)
    with open(argv[2], 'wb') as f:
        f.write(out)
    print('spawn-ground: cave %#x..%#x drop=%#x poi=%#x cont=%#x '
          'veh=%#x crate=%#x airdrop=%#x -> %s'
          % (CAVE_VA, CAVE_VA + CAVE_SIZE, labels['drop_entry'],
             labels['poi_snap'], labels['cont_snap'],
             labels['veh_surface'], labels['crate_surface'],
             labels['drop_surface'], argv[2]))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))

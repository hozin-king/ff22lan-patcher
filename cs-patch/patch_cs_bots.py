#!/usr/bin/env python3
"""FF22LAN Clash Squad 4v4 memakai AI BR, tanpa menyalakan flag BR global.

Patch libmatchserver.so (Go arm64, simbol utuh) secara per-gerbang:

* CS dikenali dari MATCH_CS_BOT + mode host 15 + flag
  training/social/BR/LoneWolf mati.
* setupMatch men-spawn brBot sampai total 8 peserta, lalu cave
  membagi bot ke faction 1/2, me-rekey ent, menaruh bot di spawn
  arena timnya, dan memberi senjata/armor/gloo.
* stepBRBots + relayBRBots hanya dibuka selama phase fight CS (4);
  brPhase dipaksa 2 hanya lokal di step/relay/equip.
* join/equip/PRI bot dibuka untuk admitFirst/admitLater/takeover.
* roam/zone goal CS diarahkan ke tengah arena agar kedua tim kontak.
* fallback bot statis lama ditekan bila bot CS aktif.
* postBannerEdge me-reset HP/status/posisi/state bot ke arena baru
  dan menyiarkan NotifyRevive + PRI + equip.
  Timer/state tempur basi ronde lalu (heal/pause/reload/skill/
  gloo/patrol/loot/revive/vehicle) dinolkan agar bot tidak diam
  di awal ronde baru.
* manusia yang join terlambat menggantikan satu bot faction yang sama,
  hanya bila pointer sesinya unik dan total faction-nya melebihi 4;
  CS tidak pernah fallback ke retireOneBRBot dan tidak tergantung
  MATCH_BOT.
* fill pasti: CS selalu spawn 7 bot (bukan 8-sesi), faction bot diisi
  ke tim yang totalnya paling kecil -> 4 lawan 4 untuk 1 manusia.
  Tim dicap 4: bot berlebih dipotong dari slice sebelum rekey.
  count_humans mendedup pointer sesi yang sama.
* rekey CS kecil berurutan seperti allocSlot manusia: slot =
  ++Match.nextSlot (1 manusia -> bot slot 2..8), ent =
  (faction<<24)|slot, repID/UID = slot+999, pl.TeamIdx (bot+0xbc) =
  ordinal di dalam tim (0..3), bukan faction.
* antar-ronde/awal fight: PlayerJoin -> bindPRIs ulang semua sesi
  unik -> PRI -> equip, dalam urutan itu.
* nav arena CS (bukan nav Bermuda): Y diinterpolasi sepanjang
  spawnA->spawnB (arena_y). brGroundY/brGroundYFrom mengembalikan
  Y arena; brTraceWalkExceptWall CS mengembalikan tujuan XZ +
  Y arena + ok=1 tanpa memanggil trace Bermuda (hybrid lama
  mengambil XZ+ok dari navgrid/collider Bermuda: kotak spawn CS
  tidak walkable di data itu, ok=0 terus, locomotion menolak
  gerak dan bot diam di kotak spawn). Helper nav lain yang dulu
  tidak diintercept CS kini juga berbasis arena: brPointBlocked
  ExceptWall / brWalkSegmentBlocked / brSegmentBlocked (LOS) /
  brFindCoverPoint mengembalikan false di CS, brFindPath
  mengembalikan path kosong (steer langsung ke goal arena/
  combat, bukan waypoint Bermuda), brEjectFromCollider no-op
  posisi. brWallBetween sengaja tetap asli agar gloo wall match
  tetap menghalangi. Konsekuensi jujur: bot CS bisa menembak/
  berjalan menembus dinding arena klien yang tidak ada di data
  server; itu lebih baik daripada diam, dan goal tetap di
  koridor arena. place_bot formasi lebih kecil, Y arena, field
  path direset. nav goal per-faction di t=0.58 menuju spawn
  lawan dengan sebaran lateral tegak lurus.
* emote CS awal fight: sebagian bot (idx+ronde)%3==0 mengirim
  cmd 369 payload sama seperti emote manusia/behavior, ID
  bergilir (idx+ronde)%5. Belum uji perangkat.
* friendly-fire mati di CS: applyDamage menolak damage antar ent
  se-faction (penyerang != korban, faction byte ent sama & nonzero).
* spawn di dalam kotak merah: spawnA/spawnB adalah titik fence
  klien (contra_squad_fences_positions.txt), bukan titik berdiri.
  Manusia digeser hanya 1,1 m ke belakang fence (spawn_for_back)
  dan bot 0,8 m (ordinal 1/2) / 1,1 m (ordinal 0/3) ke belakang
  fence dengan lateral +-0,45/+-1,35 m: cukup lepas dari collider
  pagar (tidak terdorong ke atas) tetapi tetap di dalam area
  spawn. Geser lama 3,0/2,6 m menaruh pemain/bot di luar kotak
  merah. Y tidak diubah dari Y fence (manusia) / Y arena terclamp
  ke Y fence sendiri (bot), jadi tetap di lantai spawn.
* spectator CS: spectateFor versi CS mencari session/bot hidup
  se-faction dulu, lalu faction lawan (asli hanya session+fallback,
  sehingga pemain solo yang mati tidak dapat target penonton).

Dua varian input diterima:
  1. binary asli          -> hasil CS-only
  2. binary patch training persis (patch_training_br_bot.py)
                          -> hasil training+CS; situs gerbang bersama
                             dialihkan ke cave CS yang mendelegasikan
                             perilaku training ke cave training lama.

Cave CS di padding nol VA 0x592600 (file offset 0x582600), sesudah
cave training VA 0x590600. LOAD R E diperluas ke filesz/memsz
0x584600. Input tidak diubah. Idempotent untuk hasil persis.
Binary sebagian terpatch / tidak cocok ditolak.

Env runtime: MATCH_CS_BOT=1 wajib. MATCH_BOT tidak wajib untuk CS
(target spawn CS dipaksa lokal), tetapi tetap dipakai BR seperti biasa.
MATCH_BR_BOT_DIFFICULTY=-1 (Diam, pilihan UI training) TIDAK lagi
mematikan bot CS: gerbang step CS selalu aktif, difficulty hanya
mengatur kualitas AI BR (reaksi/akurasi), bukan gerak CS.

Pemakaian: patch_cs_bots.py <input.so> <output.so>
"""
import hashlib
import struct
import sys

CAVE_VA = 0x592600
CAVE_OFF = 0x582600
CAVE_SIZE = 0x2000
TRAIN_CAVE_OFF = 0x580600
TRAIN_CAVE_SIZE = 0x2000
TRAIN_CAVE_SHA256 = (
    '14f458ca1b7ea3da735d528bfe7122f3036a64b070ef189139db6b0e06c6cc31')
ZERO_SHA256 = (
    '9f1dcbc35c350d6027f98be0f5c8b43b42ca52b7604459c0c42be3aa88913d47')
PHDR3_OFF = 0xe8
OLD_FILESZ = 0x580580
TRAIN_FILESZ = 0x582600
NEW_FILESZ = 0x584600

F = dict(
    spawnBRBots=0x4eb890, retireOneBRBot=0x4ecbe0,
    sendBRBotEquipsTo=0x4ec7f0, sendBRBotJoinsTo=0x4ec5e0,
    startFight=0x51fa20, faceToward=0x52c250,
    yawByte=0x5287d0, notifyRevive=0x4d1b60, playerDead=0x4cb3c0,
    sendVarAll=0x51dc90, priPayload=0x5024f0,
    postBannerEdge=0x520f30, bindPRIs=0x505960,
    spawnFor=0x52c150,
    mapassign_fast32=0x1a840, mapdelete_fast32=0x1ac50,
    gcWriteBarrier2=0x9b690, mapaccess1_fast32=0x1a550,
)
CFG_TARGET = 0x1195fa8        # target bot BR (int64)
CFG_DIFFICULTY = 0x1195fb0    # brBotDifficulty (int64)
CFG_CS_BOT = 0x1195fb8        # csBot (byte)
WB_ENABLED = 0x11bec0         # runtime.writeBarrier.enabled (uint32)
TYPE_LIFE = 0xc355c8          # map[uint32]uint8
TYPE_HP = 0xc358f8            # map[uint32]uint16

# Label cave training (patch_training_br_bot.py) untuk delegasi.
TRAIN_LABEL = dict(
    gate_spawn=0x590610, gate_run=0x590620, gate_relay=0x590630,
    gate_admit_first=0x590640, gate_admit_later=0x590650,
    gate_takeover=0x590660, gate_joins=0x590670,
    gate_equips=0x590680, gate_step=0x590690,
    phase_step=0x5906b8, phase_relay=0x5906d0,
    phase_admit_first=0x5906e8, phase_admit_later=0x590700,
    phase_takeover=0x590718, spawn_cap=0x590730,
    nav_roam=0x590ac8, nav_zone_goal=0x590bb8,
    # Label nav training (target cabang TRAIN_SITES di bawah):
    nav_ground_y=0x5909d4, nav_ground_y_from=0x590a00,
    nav_trace_walk=0x590a2c, nav_eject=0x590ab4,
    nav_point_blocked=0x59096c, nav_segment_blocked=0x590930,
    nav_walk_blocked=0x590944, nav_cover=0x5909bc,
)

# Situs patch training: VA -> (byte asli hex, kata hasil training).
# Situs bersama akan dialihkan lagi ke cave CS; situs lain harus tetap.
TRAIN_SITES = {
    0x4eb8b0: ('01845039', 0x14029358), 0x4eb8d4: ('3ff000f1', 0x14029397),
    0x4eb8f4: ('028c5039', 0x14029396), 0x4ec600: ('02845039', 0x1402901c),
    0x4ec810: ('03845039', 0x14028f9c), 0x4efd24: ('238041fd', 0x140283fe),
    0x4f0180: ('900b40f9', 0x14028252), 0x4f04e0: ('900b40f9', 0x140281b6),
    0x4f4b5c: ('06845039', 0x14026ecd), 0x4f4cac: ('06a45039', 0x14026e83),
    0x4f9d74: ('06845039', 0x14025a2f), 0x4f9e98: ('87a45039', 0x14025a0e),
    0x4fc610: ('900b40f9', 0x140250f1), 0x4fc690: ('900b40f9', 0x140250dc),
    0x4fc710: ('900b40f9', 0x14025097), 0x4fceb0: ('900b40f9', 0x14024ea0),
    0x4fd300: ('900b40f9', 0x14024d91), 0x4fd520: ('900b40f9', 0x14024d0e),
    0x4fd960: ('900b40f9', 0x14024c33), 0x4fde60: ('900b40f9', 0x14024b15),
    0x4fefb0: ('900b40f9', 0x14024683), 0x500d00: ('e3031faa', 0x92800003),
    0x51b204: ('02845039', 0x1401d50f), 0x51b220: ('02a45039', 0x1401d532),
    0x51c100: ('02845039', 0x1401d140), 0x51c1ec: ('a93dff97', 0x9401d2d8),
    0x51cb8c: ('02845039', 0x1401ceb1), 0x51cba8: ('02a45039', 0x1401ced6),
    0x51d74c: ('01845039', 0x1401cbb5), 0x522494: ('02845039', 0x1401b873),
    0x52e350: ('80000036', 0x14000004),  # shop rack cmd466 enter=1
    # portal arena Training (sosial/tak dikenal -> battle, zona1 bebas)
    0x531ce0: ('a0000054', 0xD503201F), 0x531ce8: ('60000054', 0xD503201F),
    0x531cf0: ('01050054', 0x14000028), 0x531e50: ('c1140054', 0x17FFFFEE),
    0x531ee0: ('400b0054', 0x54FFF940), 0x532668: ('c00e0054', 0xD503201F),
    0x501f80: ('c7144039', 0x14023C8C),  # PRI faksi lawan Training
    0x5224b0: ('02a45039', 0x1401b89a), 0x52d018: ('a60300b4', 0xb4000106),
    0x51ec20: ('900b40f9', 0x1401c974),  # reseed join bot (cave training)
    0x52d01c: ('870300b4', 0xb40000e7), 0x52d498: ('e7fbffb4', 0xb431d3c7),
}
SHARED_SITES = {
    0x4eb8b0, 0x4eb8d4, 0x4ec600, 0x4ec810, 0x4f0180, 0x4f04e0,
    0x4f4b5c, 0x4f4cac, 0x4f9d74, 0x4f9e98, 0x51b204, 0x51b220,
    0x51cb8c, 0x51cba8, 0x51d74c, 0x522494, 0x5224b0,
    # Situs nav yang kini juga diintercept CS (delegasi training
    # dipertahankan untuk match non-CS):
    0x4fc610, 0x4fc690, 0x4fd960, 0x4fde60,
    0x4fc710, 0x4fceb0, 0x4fd300, 0x4fefb0,
}


class Asm:
    """Assembler AArch64 minimal dengan label + fixup."""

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

    def ret(self): self.emit(0xD65F03C0)
    def nop(self): self.emit(0xD503201F)
    def ldrb(self, rt, rn, off): self.emit(0x39400000 | (off << 10) | (rn << 5) | rt)
    def strb(self, rt, rn, off): self.emit(0x39000000 | (off << 10) | (rn << 5) | rt)
    def ldrh(self, rt, rn, off): self.emit(0x79400000 | ((off // 2) << 10) | (rn << 5) | rt)
    def strh(self, rt, rn, off): self.emit(0x79000000 | ((off // 2) << 10) | (rn << 5) | rt)
    def ldrw(self, rt, rn, off): self.emit(0xB9400000 | ((off // 4) << 10) | (rn << 5) | rt)
    def strw(self, rt, rn, off): self.emit(0xB9000000 | ((off // 4) << 10) | (rn << 5) | rt)
    def ldrx(self, rt, rn, off): self.emit(0xF9400000 | ((off // 8) << 10) | (rn << 5) | rt)
    def strx(self, rt, rn, off): self.emit(0xF9000000 | ((off // 8) << 10) | (rn << 5) | rt)
    def ldrd(self, rt, rn, off): self.emit(0xFD400000 | ((off // 8) << 10) | (rn << 5) | rt)
    def strd(self, rt, rn, off): self.emit(0xFD000000 | ((off // 8) << 10) | (rn << 5) | rt)
    def stp(self, r1, r2, rn, off):
        self.emit(0xA9000000 | ((off // 8) << 15) | (r2 << 10) | (rn << 5) | r1)
    def ldp(self, r1, r2, rn, off):
        self.emit(0xA9400000 | ((off // 8) << 15) | (r2 << 10) | (rn << 5) | r1)
    def addi(self, rd, rn, imm): self.emit(0x91000000 | (imm << 10) | (rn << 5) | rd)
    def subi(self, rd, rn, imm): self.emit(0xD1000000 | (imm << 10) | (rn << 5) | rd)
    def addiw(self, rd, rn, imm): self.emit(0x11000000 | (imm << 10) | (rn << 5) | rd)
    def movw(self, rd, imm): self.emit(0x52800000 | (imm << 5) | rd)
    def movx(self, rd, imm): self.emit(0xD2800000 | (imm << 5) | rd)
    def movk(self, rd, imm, shift):
        self.emit(0xF2800000 | ((shift // 16) << 21) | (imm << 5) | rd)
    def movr(self, rd, rn): self.emit(0xAA0003E0 | (rn << 16) | rd)
    def movrw(self, rd, rn): self.emit(0x2A0003E0 | (rn << 16) | rd)
    def orrw(self, rd, rn, rm): self.emit(0x2A000000 | (rm << 16) | (rn << 5) | rd)
    def orrreg(self, rd, rn, rm): self.emit(0xAA000000 | (rm << 16) | (rn << 5) | rd)
    def addreg(self, rd, rn, rm): self.emit(0x8B000000 | (rm << 16) | (rn << 5) | rd)
    def subreg(self, rd, rn, rm): self.emit(0xCB000000 | (rm << 16) | (rn << 5) | rd)
    def cmpi(self, rn, imm): self.emit(0xF100001F | (imm << 10) | (rn << 5))
    def cmpiw(self, rn, imm): self.emit(0x7100001F | (imm << 10) | (rn << 5))
    def cmpr(self, rn, rm): self.emit(0xEB00001F | (rm << 16) | (rn << 5))
    def cmprw(self, rn, rm): self.emit(0x6B00001F | (rm << 16) | (rn << 5))
    def mulx(self, rd, rn, rm): self.emit(0x9B007C00 | (rm << 16) | (rn << 5) | rd)
    def addshift(self, rd, rn, rm, sh):
        self.emit(0x8B000000 | (rm << 16) | (sh << 10) | (rn << 5) | rd)
    def ubfx(self, rd, rn, lsb, width):
        # ubfx x (UBFM): immr = lsb, imms = lsb+width-1
        self.emit(0xD3400000 | (lsb << 16) | ((lsb + width - 1) << 10)
                  | (rn << 5) | rd)
    def fmovd(self, rd, rn): self.emit(0x1E604000 | (rn << 5) | rd)
    def fadd(self, rd, rn, rm): self.emit(0x1E602800 | (rm << 16) | (rn << 5) | rd)
    def fsub(self, rd, rn, rm): self.emit(0x1E603800 | (rm << 16) | (rn << 5) | rd)
    def fmul(self, rd, rn, rm): self.emit(0x1E600800 | (rm << 16) | (rn << 5) | rd)
    def fdiv(self, rd, rn, rm): self.emit(0x1E601800 | (rm << 16) | (rn << 5) | rd)
    def fneg(self, rd, rn): self.emit(0x1E614000 | (rn << 5) | rd)
    def fsqrt(self, rd, rn): self.emit(0x1E61C000 | (rn << 5) | rd)
    def fcmp(self, rn, rm): self.emit(0x1E602000 | (rm << 16) | (rn << 5))
    def fcsel(self, rd, rn, rm, cond):
        self.emit(0x1E600C00 | (rm << 16) | (cond << 12) | (rn << 5) | rd)
    def scvtf(self, rd, rn): self.emit(0x9E620000 | (rn << 5) | rd)
    def adrp(self, rd, addr):
        imm = ((addr & ~0xFFF) - (self.pc & ~0xFFF)) >> 12
        self.emit(0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd)

    def b(self, t): self.fix('b', t)
    def bl(self, t): self.fix('bl', t)
    def bcond(self, cond, t): self.fix('bcond', t, cond)
    def tbz(self, rt, bit, t): self.fix('tbz', t, (rt, bit))
    def tbnz(self, rt, bit, t): self.fix('tbnz', t, (rt, bit))
    def cbz(self, rt, t): self.fix('cbz', t, rt)
    def cbnz(self, rt, t): self.fix('cbnz', t, rt)
    def ldrdlit(self, rt, t): self.fix('ldrdlit', t, rt)
    def adr(self, rd, t): self.fix('adr', t, rd)

    def frame(self, size):
        self.subi(31, 31, size)
        self.stp(29, 30, 31, size - 16)
        self.addi(29, 31, size - 16)

    def unframe(self, size):
        self.ldp(29, 30, 31, size - 16)
        self.addi(31, 31, size)

    def resolve(self):
        out = bytearray()
        for w in self.words:
            if isinstance(w, tuple) and w[0] == 'skip':
                continue
            if isinstance(w, tuple) and w[0] == 'data':
                out += w[1]
                continue
            if isinstance(w, int):
                out += struct.pack('<I', w & 0xFFFFFFFF)
                continue
            kind, target, extra, pc = w
            addr = self.labels[target] if isinstance(target, str) else target
            off = addr - pc
            if kind in ('b', 'bl'):
                assert off % 4 == 0 and -(1 << 27) <= off < (1 << 27), (kind, hex(pc))
                base = 0x14000000 if kind == 'b' else 0x94000000
                word = base | ((off >> 2) & 0x3FFFFFF)
            elif kind == 'bcond':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
                word = 0x54000000 | (((off >> 2) & 0x7FFFF) << 5) | extra
            elif kind in ('tbz', 'tbnz'):
                rt, bit = extra
                assert bit < 32 and off % 4 == 0 and -(1 << 15) <= off < (1 << 15)
                base = 0x36000000 if kind == 'tbz' else 0x37000000
                word = base | (bit << 19) | (((off >> 2) & 0x3FFF) << 5) | rt
            elif kind in ('cbz', 'cbnz'):
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
                base = 0xB4000000 if kind == 'cbz' else 0xB5000000
                word = base | (((off >> 2) & 0x7FFFF) << 5) | extra
            elif kind == 'ldrdlit':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
                word = 0x5C000000 | (((off >> 2) & 0x7FFFF) << 5) | extra
            elif kind == 'adr':
                assert -(1 << 20) <= off < (1 << 20)
                word = 0x10000000 | ((off & 3) << 29) \
                    | (((off >> 2) & 0x7FFFF) << 5) | extra
            else:
                raise AssertionError(kind)
            out += struct.pack('<I', word)
        return bytes(out)


# Kondisi bcond
EQ, NE, HS, LO, MI, PL, HI, LS, GE, LT, GT, LE = \
    0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13


def build_cave(has_training):
    a = Asm(CAVE_VA)
    SP = 31
    counter = [0]

    def uniq(tag):
        counter[0] += 1
        return '%s_%d' % (tag, counter[0])

    def is_cs(mreg, tag):
        """w16 = 1 bila match CS aktif; hanya mengotori x16/x17."""
        done = tag + '_done'
        a.movw(16, 0)
        a.adrp(17, CFG_CS_BOT)
        a.ldrb(17, 17, CFG_CS_BOT & 0xFFF)
        a.tbz(17, 0, done)
        for off in (0x410, 0x420, 0x421, 0x422):
            a.ldrb(17, mreg, off)
            a.tbnz(17, 0, done)
        a.ldrx(17, mreg, 0)               # host session
        a.cbz(17, done)
        a.ldrw(17, 17, 0xf4)              # host game_mode
        a.cmpiw(17, 15)
        a.bcond(NE, done)
        a.movw(16, 1)
        a.label(done)

    def delegate_or_original(train_name, orig_fn):
        if has_training:
            a.b(TRAIN_LABEL[train_name])
        else:
            orig_fn()

    # ---------- gerbang OR: hasil 1 untuk CS, selain itu asli/training --
    def gate(name, reg, back, train_name):
        a.label(name)
        is_cs(0, uniq(name))
        a.tbnz(16, 0, name + '_yes')
        def orig():
            a.ldrb(reg, 0, 0x421)
            a.b(back)
        delegate_or_original(train_name, orig)
        a.label(name + '_yes')
        a.movw(reg, 1)
        a.b(back)

    gate('gate_spawn', 1, 0x4eb8b4, 'gate_spawn')
    gate('gate_relay', 6, 0x4f9d78, 'gate_relay')
    gate('gate_admit_first', 2, 0x51b208, 'gate_admit_first')
    gate('gate_admit_later', 2, 0x51cb90, 'gate_admit_later')
    gate('gate_takeover', 2, 0x522498, 'gate_takeover')
    gate('gate_joins', 2, 0x4ec604, 'gate_joins')
    gate('gate_equips', 3, 0x4ec814, 'gate_equips')

    # ---------- step gate: CS selalu aktif ----------
    # Difficulty -1 adalah pilihan Diam untuk training; dulu ia juga
    # mematikan step CS (relay tetap jalan, bot diam di kotak spawn
    # persis gejala yang dilaporkan). CS harus bergerak seperti
    # player, jadi gerbang step CS tidak lagi membaca difficulty.
    a.label('gate_step')
    is_cs(0, uniq('gate_step'))
    a.tbz(16, 0, 'gate_step_other')
    a.movw(6, 1)
    a.b(0x4f4b60)
    a.label('gate_step_other')
    def step_orig():
        a.ldrb(6, 0, 0x421)
        a.b(0x4f4b60)
    delegate_or_original('gate_step', step_orig)

    # ---------- run gate: CS hanya phase fight (4) ----------
    a.label('gate_run')
    is_cs(0, uniq('gate_run'))
    a.tbz(16, 0, 'gate_run_other')
    a.ldrx(17, 0, 0x30)                   # phase
    a.cmpi(17, 4)
    a.bcond(EQ, 'gate_run_yes')
    a.movrw(1, 31)
    a.b(0x51d750)
    a.label('gate_run_yes')
    a.movw(1, 1)
    a.b(0x51d750)
    a.label('gate_run_other')
    def run_orig():
        a.ldrb(1, 0, 0x421)
        a.b(0x51d750)
    delegate_or_original('gate_run', run_orig)

    # ---------- paksa brPhase=2 lokal khusus CS ----------
    def phase_force(name, reg, base, back, train_name):
        a.label(name)
        is_cs(base, uniq(name))
        a.tbnz(16, 0, name + '_yes')
        def orig():
            a.ldrb(reg, base, 0x429)
            a.b(back)
        delegate_or_original(train_name, orig)
        a.label(name + '_yes')
        a.movw(reg, 2)
        a.b(back)

    phase_force('phase_step', 6, 0, 0x4f4cb0, 'phase_step')
    phase_force('phase_relay', 7, 4, 0x4f9e9c, 'phase_relay')
    phase_force('phase_admit_first', 2, 0, 0x51b224, 'phase_admit_first')
    phase_force('phase_admit_later', 2, 0, 0x51cbac, 'phase_admit_later')
    phase_force('phase_takeover', 2, 0, 0x5224b4, 'phase_takeover')

    # ---------- target spawn CS dipaksa 42 (cap di bawah memotong ke 8) --
    a.label('spawn_target')               # ganti adrp x27 di 0x4eb8b8
    is_cs(0, uniq('spawn_target'))
    a.tbnz(16, 0, 'spawn_target_cs')
    a.adrp(27, CFG_TARGET)
    a.ldrx(1, 27, CFG_TARGET & 0xFFF)
    a.b(0x4eb8c0)
    a.label('spawn_target_cs')
    a.movx(1, 42)
    a.b(0x4eb8c0)

    # ---------- fill CS pasti 7 bot ----------
    # Asli: jumlah bot = cap - len(sessions). Sesi ekstra/duplikat saat
    # setup membuat bot kurang dari 7 (tim tidak 4v4 di perangkat).
    # CS: cap = 7 + len(sessions) sehingga bot selalu 7; manusia yang
    # join terlambat me-retire bot se-faction (total kembali 8).
    a.label('spawn_cap')                  # ganti cmp x1,#60 di 0x4eb8d4
    is_cs(0, uniq('spawn_cap'))
    a.tbnz(16, 0, 'spawn_cap_cs')
    def cap_orig():
        a.cmpi(1, 60)
        a.b(0x4eb8d8)                     # mov x3,#60; csel
    delegate_or_original('spawn_cap', cap_orig)
    a.label('spawn_cap_cs')
    a.addi(1, 2, 7)                       # x2 = len(sessions)
    a.movr(3, 1)
    a.cmpr(1, 3)
    a.b(0x4eb8dc)                         # csel -> 7+sesi; sub sesi -> 7

    # ---------- arena_y: Y interpolasi spawnA->spawnB ----------
    # arena_y(x0=m, d0=x, d1=z) -> d0=y. t = proyeksi XZ ke ruas
    # spawnA(+0x148) -> spawnB(+0x160), diclamp 0..1;
    # y = Ay + t*(By-Ay). Leaf, mengotori d2..d7/x16/x17 saja.
    a.label('arena_y')
    a.ldrd(2, 0, 0x148)                   # Ax
    a.ldrd(3, 0, 0x158)                   # Az
    a.ldrd(4, 0, 0x160)                   # Bx
    a.ldrd(5, 0, 0x170)                   # Bz
    a.fsub(6, 4, 2)                       # dx
    a.fsub(7, 5, 3)                       # dz
    a.fsub(0, 0, 2)
    a.fmul(0, 0, 6)
    a.fsub(1, 1, 3)
    a.fmul(1, 1, 7)
    a.fadd(0, 0, 1)                       # num
    a.fmul(6, 6, 6)
    a.fmul(7, 7, 7)
    a.fadd(6, 6, 7)                       # den = dx*dx + dz*dz
    a.ldrdlit(7, 'const_zero')
    a.fcmp(6, 7)
    a.bcond(EQ, 'arena_y_t0')
    a.fdiv(0, 0, 6)                       # t
    a.fcmp(0, 7)
    a.fcsel(0, 7, 0, LT)                  # t = max(t, 0)
    a.ldrdlit(7, 'const_one')
    a.fcmp(0, 7)
    a.fcsel(0, 7, 0, GT)                  # t = min(t, 1)
    a.b('arena_y_have_t')
    a.label('arena_y_t0')
    a.ldrdlit(0, 'const_zero')
    a.label('arena_y_have_t')
    a.ldrd(2, 0, 0x150)                   # Ay
    a.ldrd(3, 0, 0x168)                   # By
    a.fsub(3, 3, 2)
    a.fmul(0, 0, 3)
    a.fadd(0, 0, 2)
    a.ret()

    # ---------- intercept nav anti-clipping CS ----------
    # brGroundY(m, x, z, waiting) / brGroundYFrom(m, x, z, fromY,
    # waiting): CS mengembalikan Y arena di XZ itu, bukan Y Bermuda.
    def ground_entry(name, entry, train_name):
        a.label(name)
        is_cs(0, uniq(name))
        a.tbnz(16, 0, 'arena_y')          # tail: d0=x, d1=z sudah pas
        def orig():
            a.emit(0xF9400B90)            # ldr x16,[x28,#0x10] asli
            a.b(entry + 4)
        delegate_or_original(train_name, orig)

    ground_entry('ground_y', 0x4fc610, 'nav_ground_y')
    ground_entry('ground_y_from', 0x4fc690, 'nav_ground_y_from')

    # brTraceWalkExceptWall(m, waiting, wallID, from d0..d2,
    #   toX d3, toZ d4) -> (x, y, z, ok d0..d2/x0).
    # CS: tujuan XZ + Y arena + ok=1, TANPA trace Bermuda. Hybrid
    # lama memanggil badan asli dan hanya mengganti Y: ok/XZ tetap
    # dari brWalkSurface+brPointBlockedExceptWall+brWalkSegment
    # Blocked atas navgrid/collider Bermuda. Kotak spawn CS tidak
    # walkable di data itu (fence/props arena tidak ada di server,
    # Y fence beda dari permukaan Bermuda), ok=0 terus, dan
    # moveBRBotOnGround/brSlideMove menolak semua langkah ->
    # bot diam di kotak spawn. arena_y hanya mengotori d2..d7,
    # jadi toX/toZ di d3/d4 selamat melewati call.
    a.label('trace_walk')
    is_cs(0, uniq('trace_walk'))
    a.tbz(16, 0, 'trace_walk_other')
    a.frame(0x80)  # audit morestack: x29/x30 di sp+0x70, di atas spill
    a.fmovd(0, 3)                         # toX
    a.fmovd(1, 4)                         # toZ
    a.bl('arena_y')                       # x0=m sudah pas
    a.fmovd(1, 0)                         # y arena
    a.fmovd(0, 3)                         # x tujuan
    a.fmovd(2, 4)                         # z tujuan
    a.movx(0, 1)                          # ok=true
    a.unframe(0x80)
    a.ret()
    a.label('trace_walk_other')
    def trace_orig():
        a.emit(0xF9400B90)
        a.b(0x4fd964)
    delegate_or_original('nav_trace_walk', trace_orig)

    # Helper nav/LOS lain yang dulu tidak diintercept CS sehingga
    # tetap membaca navgrid/collider Bermuda battle (CS bukan BR,
    # jadi bukan waiting surface, tetapi tetap data Bermuda):
    # brPointBlockedExceptWall, brWalkSegmentBlocked,
    # brSegmentBlocked (LOS target/tembak), brFindCoverPoint
    # (ok=false, posisi pemanggil tetap). CS: false. Non-CS:
    # delegasi cave training bila ada, selain itu badan asli.
    # brWallBetween (0x4fd520) sengaja TIDAK diintercept: ia
    # mengecek wall/gloo slice match, jadi gloo tetap menghalangi.
    def nav_false(name, entry, train_name):
        a.label(name)
        is_cs(0, uniq(name))
        a.tbnz(16, 0, name + '_cs')
        def orig():
            a.emit(0xF9400B90)            # ldr x16,[x28,#0x10] asli
            a.b(entry + 4)
        delegate_or_original(train_name, orig)
        a.label(name + '_cs')
        a.movr(0, 31)                     # false / ok=false
        a.ret()

    nav_false('point_blocked', 0x4fc710, 'nav_point_blocked')
    nav_false('segment_blocked', 0x4fceb0, 'nav_segment_blocked')
    nav_false('walk_blocked', 0x4fd300, 'nav_walk_blocked')
    nav_false('find_cover', 0x4fefb0, 'nav_cover')

    # brEjectFromCollider(m, pos, waiting) -> pos: CS no-op posisi
    # (eject Bermuda menggeser bot keluar collider arena CS).
    a.label('eject')
    is_cs(0, uniq('eject'))
    a.tbz(16, 0, 'eject_other')
    a.ret()                               # d0..d2 tidak diubah
    a.label('eject_other')
    def eject_orig():
        a.emit(0xF9400B90)
        a.b(0x4fde64)
    delegate_or_original('nav_eject', eject_orig)

    # brFindPath(m, waiting, from d0..d2, to d3..d5) -> []vec3
    # (x0=ptr, x1=len, x2=cap). CS: path kosong. Waypoint Bermuda
    # lama menyesatkan bot keluar koridor arena; path kosong membuat
    # steerAlongBotPath mengarah langsung ke goal arena/combat dan
    # setBotPathGoal menyimpan len=0 dengan aman. Non-CS: badan asli
    # (training tidak mengintercept entry ini).
    a.label('find_path')
    is_cs(0, uniq('find_path'))
    a.tbz(16, 0, 'find_path_orig')
    a.movr(0, 31)
    a.movr(1, 31)
    a.movr(2, 31)
    a.ret()
    a.label('find_path_orig')
    a.emit(0xF9400B90)
    a.b(0x4fe414)

    # ---------- roam/zone goal CS per-faction t=0.58 ----------
    # goal = spawn sendiri + 0.58*(spawn lawan - spawn sendiri),
    # digeser lateral tegak lurus ruas arena sebesar
    # ordinal*1.2 - 1.8 (ordinal tim di bot+0xbc).
    def nav_goal(name, entry, train_name):
        a.label(name)
        is_cs(0, uniq(name))
        a.tbnz(16, 0, name + '_cs')
        def orig():
            a.emit(0xF9400B90)            # ldr x16,[x28,#0x10] asli
            a.b(entry + 4)
        delegate_or_original(train_name, orig)
        a.label(name + '_cs')
        # d8..d10 = spawn sendiri, d11..d13 = spawn lawan
        a.ldrb(17, 1, 5)                  # faction bot
        a.cmpiw(17, 1)
        a.bcond(EQ, name + '_f1')
        for i, off in enumerate((0x160, 0x168, 0x170)):
            a.ldrd(8 + i, 0, off)
        for i, off in enumerate((0x148, 0x150, 0x158)):
            a.ldrd(11 + i, 0, off)
        a.b(name + '_have')
        a.label(name + '_f1')
        for i, off in enumerate((0x148, 0x150, 0x158)):
            a.ldrd(8 + i, 0, off)
        for i, off in enumerate((0x160, 0x168, 0x170)):
            a.ldrd(11 + i, 0, off)
        a.label(name + '_have')
        a.ldrdlit(14, 'const_t58')
        for i in range(3):
            a.fsub(i, 11 + i, 8 + i)
            a.fmul(i, i, 14)
            a.fadd(i, i, 8 + i)           # d0..d2 = titik t=0.58
        # lateral: perp satuan (-dz, dx)/len * (ordinal*1.2-1.8)
        a.fsub(3, 13, 10)                 # dz ruas
        a.fsub(4, 11, 8)                  # dx ruas
        a.fmul(5, 3, 3)
        a.fmul(6, 4, 4)
        a.fadd(5, 5, 6)
        a.ldrdlit(6, 'const_zero')
        a.fcmp(5, 6)
        a.bcond(EQ, name + '_done')       # arena degenerat: tanpa geser
        a.fsqrt(5, 5)                     # len
        a.ldrb(17, 1, 0xbc)               # ordinal tim
        a.scvtf(6, 17)
        a.ldrdlit(7, 'const_spread')      # 1.2
        a.fmul(6, 6, 7)
        a.ldrdlit(7, 'const_nav_lat_mid')  # 1.8
        a.fsub(6, 6, 7)                   # lateral
        a.fdiv(6, 6, 5)                   # lateral/len
        a.fmul(3, 3, 6)
        a.fsub(0, 0, 3)                   # x -= dz*lateral/len
        a.fmul(4, 4, 6)
        a.fadd(2, 2, 4)                   # z += dx*lateral/len
        a.label(name + '_done')
        a.ret()

    nav_goal('nav_roam', 0x4f0180, 'nav_roam')
    nav_goal('nav_zone_goal', 0x4f04e0, 'nav_zone_goal')

    # ---------- bindPRIs admitFirst: CS ikut bind ----------
    a.label('gate_bind')                  # ganti ldrb w3,[x2,#0x421]
    is_cs(2, uniq('gate_bind'))
    a.tbnz(16, 0, 'gate_bind_yes')
    a.ldrb(3, 2, 0x421)
    a.b(0x51b640)
    a.label('gate_bind_yes')
    a.movw(3, 1)
    a.b(0x51b640)

    # ---------- tekan fallback statis bila bot CS aktif ----------
    a.label('fallback_entry')             # ganti instruksi pertama
    is_cs(0, uniq('fallback'))
    a.tbz(16, 0, 'fallback_orig')
    a.ldrx(17, 0, 0x580)                  # brBots len
    a.cbz(17, 'fallback_orig')
    a.ret()
    a.label('fallback_orig')
    a.emit(0xF9400B90)
    a.b(0x51fd54)

    # ---------- gerbang retire admitLater ----------
    a.label('retire_gate')                # ganti ldrb w1,[x0,#0x421]
    is_cs(0, uniq('retire_gate'))
    a.tbnz(16, 0, 'retire_gate_yes')
    a.ldrb(1, 0, 0x421)
    a.b(0x51c5d4)
    a.label('retire_gate_yes')
    a.movw(1, 1)
    a.b(0x51c5d4)

    a.label('retire_phase')               # ganti ldrb w1,[x0,#0x429]
    is_cs(0, uniq('retire_phase'))
    a.tbnz(16, 0, 'retire_phase_yes')
    a.ldrb(1, 0, 0x429)
    a.b(0x51c5dc)
    a.label('retire_phase_yes')
    a.movrw(1, 31)
    a.b(0x51c5dc)

    # Retire CS tidak tergantung MATCH_BOT: target cfg diganti 1
    # untuk CS (lolos cek target>0), lalu cmp dipaksa selalu masuk
    # retire_same; keputusan retire murni di retire_same (manusia
    # unik + total faction pendatang > 4).
    a.label('retire_target')              # ganti ldr x1,[x27,#0xfa8]
    is_cs(0, uniq('retire_target'))
    a.tbnz(16, 0, 'retire_target_cs')
    a.adrp(27, CFG_TARGET)
    a.ldrx(1, 27, CFG_TARGET & 0xFFF)
    a.b(0x51c5e8)
    a.label('retire_target_cs')
    a.movx(1, 1)
    a.b(0x51c5e8)

    a.label('retire_cmp')                 # ganti cmp x1,x2 di 0x51c5fc
    is_cs(0, uniq('retire_cmp'))
    a.tbz(16, 0, 'retire_cmp_orig')
    a.movr(1, 31)                         # 0 < total: selalu retire_same
    a.label('retire_cmp_orig')
    a.cmpr(1, 2)
    a.b(0x51c600)

    # ================= helper =================
    # set_hp_life(x0=m, w1=ent): life[ent]=0, hp[ent]=maxHP
    a.label('set_hp_life')
    a.frame(0x50)  # audit morestack: ent 0x34 di atas spill 0x20
    a.strx(0, SP, 0x38)
    a.strw(1, SP, 0x34)
    a.adrp(0, TYPE_LIFE)
    a.addi(0, 0, TYPE_LIFE & 0xFFF)
    a.ldrx(3, SP, 0x38)
    a.ldrx(1, 3, 0x3d0)
    a.ldrw(2, SP, 0x34)
    a.bl(F['mapassign_fast32'])
    a.strb(31, 0, 0)
    a.adrp(0, TYPE_HP)
    a.addi(0, 0, TYPE_HP & 0xFFF)
    a.ldrx(3, SP, 0x38)
    a.ldrx(1, 3, 0x298)
    a.ldrw(2, SP, 0x34)
    a.bl(F['mapassign_fast32'])
    a.ldrx(3, SP, 0x38)
    a.ldrh(16, 3, 0xc8)
    a.strh(16, 0, 0)
    a.unframe(0x50)
    a.ret()

    # delete_hp_life(x0=m, w1=ent)
    a.label('delete_hp_life')
    a.frame(0x50)  # audit morestack: ent 0x34 di atas spill 0x20
    a.strx(0, SP, 0x38)
    a.strw(1, SP, 0x34)
    a.adrp(0, TYPE_HP)
    a.addi(0, 0, TYPE_HP & 0xFFF)
    a.ldrx(3, SP, 0x38)
    a.ldrx(1, 3, 0x298)
    a.ldrw(2, SP, 0x34)
    a.bl(F['mapdelete_fast32'])
    a.adrp(0, TYPE_LIFE)
    a.addi(0, 0, TYPE_LIFE & 0xFFF)
    a.ldrx(3, SP, 0x38)
    a.ldrx(1, 3, 0x3d0)
    a.ldrw(2, SP, 0x34)
    a.bl(F['mapdelete_fast32'])
    a.unframe(0x50)
    a.ret()

    # equip_bot(x0=m, x1=bot): senjata/armor/gloo manual, tanpa broadcast
    # (equipBRBotWeapon menyiarkan ke session; di setup client belum join).
    a.label('equip_bot')
    a.movx(16, 301)
    a.strw(16, 1, 0x2a8)                  # vestData tier1
    a.movx(16, 201)
    a.strw(16, 1, 0x2b0)                  # helmetData tier1
    a.movx(16, 3)
    a.strx(16, 1, 0x298)                  # syarat loot-skip AI
    a.strx(16, 1, 0x2a0)                  # glooLeft
    a.ldrw(16, 1, 0x2b8)                  # counter UID
    a.addiw(16, 16, 1)
    a.strw(16, 1, 0x278)                  # primaryUID
    a.addiw(17, 16, 1)
    a.strw(17, 1, 0x284)                  # closeUID
    a.strw(17, 1, 0x2b8)
    a.movw(16, 2)
    a.strw(16, 1, 0x274)                  # primaryData
    a.strw(16, 1, 0x28c)                  # heldWeapon
    a.movw(16, 3)
    a.strw(16, 1, 0x280)                  # closeData
    a.strw(31, 1, 0x27c)                  # primarySkin
    a.strw(31, 1, 0x288)                  # closeSkin
    a.strw(31, 1, 0x294)                  # heldSkin
    a.ldrw(16, 1, 0x278)
    a.strw(16, 1, 0x290)                  # heldUID
    a.ret()

    # place_bot(x0=m, x1=bot, x2=ordinal tim): posisi formasi di spawn
    # arena tim bot, hadap spawn lawan, state gerak/target direset.
    # frame 0xd0: b8=m b0=bot a8=ord a0=faction
    #             88/90/98=base 70/78/80=target 58/60/68=face 40/48=pos
    a.label('place_bot')
    a.frame(0xd0)  # audit morestack: lokal >=0x40 > spill faceToward 0x38
    a.strx(0, SP, 0xb8)
    a.strx(1, SP, 0xb0)
    a.strx(2, SP, 0xa8)
    a.ldrb(16, 1, 5)
    a.strx(16, SP, 0xa0)
    a.cmpiw(16, 1)
    a.bcond(EQ, 'place_f1')
    # csArena.spawnFor(teamIndex=faction-1): faction 1 -> spawnA
    # (+0x148) hadap spawnB; faction 2 -> spawnB (+0x160) hadap
    # spawnA. (Versi lama tertukar: bot teammate spawn di sisi
    # musuh dan bot musuh di sisi pemain.)
    # faction 2: base spawnB, target spawnA
    a.ldrd(0, 0, 0x160); a.ldrd(1, 0, 0x168); a.ldrd(2, 0, 0x170)
    a.ldrd(3, 0, 0x148); a.ldrd(4, 0, 0x150); a.ldrd(5, 0, 0x158)
    a.b('place_have')
    a.label('place_f1')
    # faction 1: base spawnA, target spawnB
    a.ldrd(0, 0, 0x148); a.ldrd(1, 0, 0x150); a.ldrd(2, 0, 0x158)
    a.ldrd(3, 0, 0x160); a.ldrd(4, 0, 0x168); a.ldrd(5, 0, 0x170)
    a.label('place_have')
    a.strd(0, SP, 0x88); a.strd(1, SP, 0x90); a.strd(2, SP, 0x98)
    a.strd(3, SP, 0x70); a.strd(4, SP, 0x78); a.strd(5, SP, 0x80)
    a.bl(F['faceToward'])                 # d0..d2 = arah hadap
    a.strd(0, SP, 0x58); a.strd(1, SP, 0x60); a.strd(2, SP, 0x68)
    # formasi di dalam kotak merah: lateral = ordinal*0.9 - 1.35 ;
    # belakang fence = 1,1 m (ordinal 0/3) / 0,8 m (ordinal 1/2,
    # sedikit lebih depan agar tidak menumpuk manusia di tengah
    # yang 1,1 m di belakang fence). JANGAN 2,6-3,0 m: itu keluar
    # kotak spawn (terbukti di perangkat).
    a.ldrx(16, SP, 0xa8)
    a.scvtf(6, 16)
    a.ldrdlit(7, 'const_lat_step')
    a.fmul(6, 6, 7)
    a.ldrdlit(7, 'const_lat_mid')
    a.fsub(6, 6, 7)                       # d6 = lateral
    a.ldrdlit(7, 'const_back_neg')
    a.cmpi(16, 1)
    a.bcond(EQ, 'place_fwd')
    a.cmpi(16, 2)
    a.bcond(NE, 'place_pos')
    a.label('place_fwd')
    a.ldrdlit(7, 'const_fwd')
    a.label('place_pos')                  # d7 = maju
    # pos.x = base.x - face.z*lateral + face.x*maju
    a.ldrd(0, SP, 0x88)
    a.ldrd(3, SP, 0x68)
    a.fmul(3, 3, 6)
    a.fsub(0, 0, 3)
    a.ldrd(3, SP, 0x58)
    a.fmul(3, 3, 7)
    a.fadd(0, 0, 3)
    # pos.z = base.z + face.x*lateral + face.z*maju
    a.ldrd(2, SP, 0x98)
    a.ldrd(3, SP, 0x58)
    a.fmul(3, 3, 6)
    a.fadd(2, 2, 3)
    a.ldrd(3, SP, 0x68)
    a.fmul(3, 3, 7)
    a.fadd(2, 2, 3)
    # pos.y = Y arena di XZ formasi (bukan base.y mentah)
    a.strd(0, SP, 0x40)
    a.strd(2, SP, 0x48)
    a.ldrx(0, SP, 0xb8)
    a.fmovd(1, 2)
    a.ldrd(0, SP, 0x40)
    a.bl('arena_y')
    a.fmovd(1, 0)
    a.ldrd(0, SP, 0x40)
    a.ldrd(2, SP, 0x48)
    a.ldrx(3, SP, 0xb0)                   # bot
    a.strd(0, 3, 0x130); a.strd(1, 3, 0x138); a.strd(2, 3, 0x140)
    a.strd(0, 3, 0xf8); a.strd(1, 3, 0x100); a.strd(2, 3, 0x108)
    a.strd(0, 3, 0x300); a.strd(1, 3, 0x308); a.strd(2, 3, 0x310)
    a.ldrd(0, SP, 0x58); a.ldrd(1, SP, 0x60); a.ldrd(2, SP, 0x68)
    for off in (0x160, 0x190, 0x110):     # face, aimDir, pl.SpawnFace
        a.strd(0, 3, off); a.strd(1, 3, off + 8); a.strd(2, 3, off + 16)
    for off in (0x148, 0x150, 0x158,      # vel
                0x178, 0x180, 0x188):     # moveDir
        a.strx(31, 3, off)
    for off in (0x1a8, 0x1a9, 0x1aa, 0x1ab, 0x450, 0x4e8, 0x520):
        a.strb(31, 3, off)
    a.strw(31, 3, 0x418)                  # targetEnt
    a.strw(31, 3, 0x474)                  # lastTargetEnt
    a.strx(31, 3, 0x2e0)                 # state
    # reset field path/nav agar rute ronde lalu tidak dipakai lagi:
    # navPath len (ptr/cap dipertahankan), navIdx, nextPathAt (Time
    # 24 byte), pathStep, flankTarget/flankUntil, resetUntil,
    # zoneGoalStage, curSpeed, jumpFrac.
    for off in (0x320, 0x330, 0x338, 0x340, 0x348, 0x350,
                0x370, 0x378, 0x380, 0x388, 0x3a8, 0x3b0, 0x3b8,
                0x220, 0x1b0, 0x1b8):
        a.strx(31, 3, off)
    a.strh(31, 3, 0x630)                  # weapon state
    a.movx(16, 30)
    a.strx(16, 3, 0x490)                  # mag
    a.ldrx(0, SP, 0xb8)
    a.ldrh(16, 0, 0xc8)
    a.strh(16, 3, 0x470)                  # lastHP
    # navGoal + zoneGoal awal = base + 0.58*(target-base), searah
    # nav_goal per-faction (base/target sudah per tim bot ini).
    for i, (ob, ot) in enumerate(((0x88, 0x70), (0x90, 0x78),
                                  (0x98, 0x80))):
        a.ldrd(i, SP, ob)
        a.ldrd(4, SP, ot)
        a.fsub(4, 4, i)
        a.ldrdlit(5, 'const_t58')
        a.fmul(4, 4, 5)
        a.fadd(i, i, 4)
        a.strd(i, 3, 0x2e8 + 8 * i)       # navGoal
        a.strd(i, 3, 0x208 + 8 * i)       # zoneGoal
    a.unframe(0xd0)
    a.ret()

    # broadcast_revive(x0=m, x1=bot)
    a.label('broadcast_revive')
    a.frame(0x80)  # audit morestack: lokal >=0x48 > spill sendVarAll 0x38
    a.strx(0, SP, 0x68)
    a.strx(1, SP, 0x60)
    a.ldrd(0, 1, 0x160); a.ldrd(1, 1, 0x168); a.ldrd(2, 1, 0x170)
    a.bl(F['yawByte'])
    a.movrw(1, 0)
    a.ldrx(3, SP, 0x60)
    a.ldrd(0, 3, 0x130); a.ldrd(1, 3, 0x138); a.ldrd(2, 3, 0x140)
    a.ldrw(0, 3, 0)                       # ent (sesudah pos dimuat)
    # w1 yaw tertimpa d1? tidak: yaw di w1, d1 register FP terpisah,
    # tetapi argumen NotifyRevive: w0 ent, w1 yaw, d0..d2 pos.
    a.bl(F['notifyRevive'])
    a.strx(0, SP, 0x50); a.strx(1, SP, 0x58); a.strx(2, SP, 0x48)
    a.ldrx(0, SP, 0x68)
    a.movw(1, 0x184)
    a.ldrx(2, SP, 0x50); a.ldrx(3, SP, 0x58); a.ldrx(4, SP, 0x48)
    a.movx(5, 1)
    a.bl(F['sendVarAll'])
    a.unframe(0x80)
    a.ret()

    # broadcast_pri(x0=m)
    # frame 0x60 (bukan 0x40): stub morestack sendVarAll (argsize
    # 0x30) men-spill argumen register ke [sp+8, sp+0x38); frame
    # 0x40 menaruh x29 simpanan di sp+0x30 sehingga tertimpa x4
    # (cap) saat stack tumbuh -> rantai FP rusak. m di sp+0x48,
    # x29/x30 di sp+0x50, keduanya di atas area spill (margin 0x10).
    a.label('broadcast_pri')
    a.frame(0x60)
    a.strx(0, SP, 0x48)
    a.bl(F['priPayload'])
    a.movr(4, 2); a.movr(3, 1); a.movr(2, 0)
    a.ldrx(0, SP, 0x48)
    a.movw(1, 0x384)
    a.movx(5, 1)
    a.bl(F['sendVarAll'])
    a.unframe(0x60)
    a.ret()

    # send_equips_all(x0=m): equip semua bot ke tiap session
    a.label('send_equips_all')
    a.frame(0x50)
    a.strx(0, SP, 0x38)
    a.strx(31, SP, 0x30)                  # i
    a.label('equips_loop')
    a.ldrx(0, SP, 0x38)
    a.ldrx(1, SP, 0x30)
    a.ldrx(2, 0, 0x10)                    # sessions len
    a.cmpr(1, 2)
    a.bcond(GE, 'equips_done')
    a.ldrx(2, 0, 0x8)                     # sessions ptr
    a.addshift(2, 2, 1, 3)
    a.ldrx(1, 2, 0)
    a.bl(F['sendBRBotEquipsTo'])
    a.ldrx(1, SP, 0x30)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x30)
    a.b('equips_loop')
    a.label('equips_done')
    a.unframe(0x50)
    a.ret()


    # send_joins_all(x0=m): PlayerJoin semua bot ke tiap session.
    # Wajib antar-ronde: klien menghapus avatar bot yang mati (PlayerDead);
    # NotifyRevive saja tidak membuat avatar lagi -> musuh tak terlihat
    # tetapi tetap menembak di ronde 2+. PlayerJoin (cmd 0x65, sama seperti
    # respawnBot bawaan) membuat ulang avatar di posisi spawn baru.
    a.label('send_joins_all')
    a.frame(0x50)
    a.strx(0, SP, 0x38)
    a.strx(31, SP, 0x30)                  # i
    a.label('joins_loop')
    a.ldrx(0, SP, 0x38)
    a.ldrx(1, SP, 0x30)
    a.ldrx(2, 0, 0x10)                    # sessions len
    a.cmpr(1, 2)
    a.bcond(GE, 'joins_done')
    a.ldrx(2, 0, 0x8)                     # sessions ptr
    a.addshift(2, 2, 1, 3)
    a.ldrx(1, 2, 0)
    a.bl(F['sendBRBotJoinsTo'])
    a.ldrx(1, SP, 0x30)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x30)
    a.b('joins_loop')
    a.label('joins_done')
    a.unframe(0x50)
    a.ret()

    # bind_all(x0=m): bindPRIs ulang untuk tiap session unik.
    # Wajib sesudah PlayerJoin antar-ronde/awal fight: tanpa bind
    # ulang, PRI bot tidak terikat ke avatar hasil join ulang.
    # frame 0x50: 38=m 30=i 28=j 20=session
    a.label('bind_all')
    a.frame(0x50)
    a.strx(0, SP, 0x38)
    a.strx(31, SP, 0x30)                  # i
    a.label('bind_loop')
    a.ldrx(0, SP, 0x38)
    a.ldrx(1, SP, 0x30)
    a.ldrx(2, 0, 0x10)                    # sessions len
    a.cmpr(1, 2)
    a.bcond(GE, 'bind_done')
    a.ldrx(2, 0, 0x8)                     # sessions ptr
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)
    a.cbz(2, 'bind_next')
    a.strx(2, SP, 0x20)                   # session
    a.strx(31, SP, 0x28)                  # j = 0 (cek duplikat)
    a.label('bind_dup_loop')
    a.ldrx(1, SP, 0x28)
    a.ldrx(2, SP, 0x30)
    a.cmpr(1, 2)
    a.bcond(GE, 'bind_do')
    a.ldrx(0, SP, 0x38)
    a.ldrx(2, 0, 0x8)
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)
    a.ldrx(3, SP, 0x20)
    a.cmpr(2, 3)
    a.bcond(EQ, 'bind_next')              # pointer sama: sudah di-bind
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x28)
    a.b('bind_dup_loop')
    a.label('bind_do')
    a.ldrx(0, SP, 0x20)
    a.bl(F['bindPRIs'])
    a.label('bind_next')
    a.ldrx(1, SP, 0x30)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x30)
    a.b('bind_loop')
    a.label('bind_done')
    a.unframe(0x50)
    a.ret()

    # emote_cs(x0=m): sebagian bot emote di awal fight, seperti
    # player asli. Emote behavior hanya jalan di waiting room BR
    # (brPhase lokal CS dipaksa 2 + step hanya phase fight), jadi
    # CS tidak pernah emote. Di sini bot dengan (idx+ronde)%3==0
    # mengirim cmd 369 payload sama persis handleEmote manusia /
    # emote behavior: [ent u32][emoteID u32][EffIdx u8=0]
    # [IsLooping u8=0] via sendVarAll(m,369,payload,10,10,1),
    # ID bergilir (idx+ronde)%5. Belum uji perangkat: apakah
    # klien menampilkan emote avatar bot CS belum terbukti.
    # frame 0x80: 68=i 60=ronde 58=m 48=payload (di atas spill
    # morestack sendVarAll [sp+8,sp+0x38), x29/x30 di sp+0x70).
    a.label('emote_cs')
    a.frame(0x80)
    a.strx(0, SP, 0x58)
    a.ldrx(16, 0, 0x70)                  # ronde
    a.strx(16, SP, 0x60)
    a.strx(31, SP, 0x68)                  # i = 0
    a.label('emote_loop')
    a.ldrx(0, SP, 0x58)
    a.ldrx(1, SP, 0x68)
    a.ldrx(2, 0, 0x580)                   # brBots len
    a.cmpr(1, 2)
    a.bcond(GE, 'emote_done')
    a.ldrx(2, 0, 0x578)                   # brBots ptr
    a.addshift(2, 2, 1, 3)
    a.ldrx(8, 2, 0)                       # bot
    a.cbz(8, 'emote_next')
    a.ldrx(10, 8, 0x10)                   # idx bot
    a.ldrx(11, SP, 0x60)
    a.addreg(11, 10, 11)                  # sel = idx + ronde
    a.movx(12, 3)
    a.emit(0x9AC00800 | (12 << 16) | (11 << 5) | 13)   # udiv x13,x11,x12
    a.emit(0x9B008000 | (13 << 16) | (11 << 10) | (12 << 5) | 13)  # msub
    a.cbnz(13, 'emote_next')              # hanya sel%3==0
    a.ldrw(10, 8, 0)                      # ent
    a.strw(10, SP, 0x48)                  # payload[0:4]
    a.movx(12, 5)
    a.emit(0x9AC00800 | (12 << 16) | (11 << 5) | 10)   # udiv x10,x11,x12
    a.emit(0x9B008000 | (10 << 16) | (11 << 10) | (12 << 5) | 10)  # msub
    a.adr(12, 'emote_ids')
    a.emit(0xB8607800 | (10 << 16) | (12 << 5) | 10)   # ldr w10,[x12,x10,lsl #2]
    a.strw(10, SP, 0x4c)                  # payload[4:8] emoteID
    a.strh(31, SP, 0x50)                  # payload[8:10] EffIdx/IsLooping=0
    a.ldrx(0, SP, 0x58)                   # m
    a.movw(1, 369)                        # CmdEmote
    a.addi(2, SP, 0x48)                   # payload
    a.movx(3, 10)
    a.movx(4, 10)
    a.movx(5, 1)
    a.bl(F['sendVarAll'])
    a.label('emote_next')
    a.ldrx(1, SP, 0x68)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x68)
    a.b('emote_loop')
    a.label('emote_done')
    a.unframe(0x80)
    a.ret()
    a.label('emote_ids')
    # Data 20 byte = 5 kata pc; tambah 1 kata padding nol agar pc
    # dan panjang resolve sama (kalau tidak, label sesudah tabel
    # bergeser 4 byte dari byte aslinya di cave).
    a.words.append(('data', b''.join(struct.pack('<I', e) for e in
                    (909000002, 909000014, 909000063,
                     909000085, 909000094))))
    for _ in range(4):
        a.words.append(('skip',))
    a.nop()                               # padding, tidak dieksekusi

    # count_humans(x0=m) -> x0=h1, x1=h2 (tanpa call). Pointer sesi
    # yang sama dihitung sekali: sesi duplikat saat setup/admit
    # tidak boleh menggeser cap tim/ordinal/retire.
    a.label('count_humans')
    a.ldrx(2, 0, 0x8)                     # sessions ptr
    a.ldrx(3, 0, 0x10)                    # sessions len
    a.movr(0, 31)
    a.movr(1, 31)
    a.movr(4, 31)                         # i
    a.label('count_loop')
    a.cmpr(4, 3)
    a.bcond(GE, 'count_done')
    a.addshift(5, 2, 4, 3)
    a.ldrx(5, 5, 0)
    a.cbz(5, 'count_next')
    a.movr(7, 31)                         # j: cari pointer sama < i
    a.label('count_dup_loop')
    a.cmpr(7, 4)
    a.bcond(GE, 'count_unique')
    a.addshift(8, 2, 7, 3)
    a.ldrx(8, 8, 0)
    a.cmpr(8, 5)
    a.bcond(EQ, 'count_next')             # duplikat: lewati
    a.addi(7, 7, 1)
    a.b('count_dup_loop')
    a.label('count_unique')
    a.ldrb(6, 5, 0x191)
    a.cmpiw(6, 1)
    a.bcond(EQ, 'count_f1')
    a.cmpiw(6, 2)
    a.bcond(NE, 'count_next')
    a.addi(1, 1, 1)
    a.b('count_next')
    a.label('count_f1')
    a.addi(0, 0, 1)
    a.label('count_next')
    a.addi(4, 4, 1)
    a.b('count_loop')
    a.label('count_done')
    a.ret()

    # ================= setupMatch: spawn + fixup =================
    # Mengganti mov x2,#1 di 0x51c268; x0=m. Kembali ke 0x51c270
    # dengan ronde=1 sudah ditulis dan x0=m.
    # frame 0xc0: 88=m 80=i 68=ord1 60=ord2 58=bot 50=faction
    #             48=ordinal 40=oldent 38=newent 30=keep 28=j
    a.label('setup_spawn')
    a.frame(0xc0)
    a.strx(0, SP, 0x88)
    is_cs(0, uniq('setup'))
    a.tbz(16, 0, 'setup_round')
    a.ldrx(0, SP, 0x88)
    a.bl(F['spawnBRBots'])
    a.ldrx(0, SP, 0x88)
    a.bl('count_humans')                  # x0=h1 x1=h2 (unik)
    a.strx(0, SP, 0x68)                   # ord1 = total faction 1 (h1)
    a.strx(1, SP, 0x60)                   # ord2 = total faction 2 (h2)
    # Cap tim 4: keep = (4-min(h1,4)) + (4-min(h2,4)), maks len bot.
    a.cmpi(0, 4)
    a.bcond(LE, 'setup_keep1')
    a.movx(0, 4)
    a.label('setup_keep1')
    a.movx(16, 4)
    a.subreg(16, 16, 0)
    a.cmpi(1, 4)
    a.bcond(LE, 'setup_keep2')
    a.movx(1, 4)
    a.label('setup_keep2')
    a.movx(17, 4)
    a.subreg(17, 17, 1)
    a.addreg(16, 16, 17)                 # keep
    a.ldrx(0, SP, 0x88)
    a.ldrx(2, 0, 0x580)                   # len bot
    a.cmpr(16, 2)
    a.bcond(LE, 'setup_keep_have')
    a.movr(16, 2)
    a.label('setup_keep_have')
    a.strx(16, SP, 0x30)                  # keep
    a.strx(16, SP, 0x28)                  # j = keep
    # Potong bot berlebih dari slice: hapus map HP/life ent lama,
    # kosongkan pointer ekor (write barrier), lalu len = keep.
    a.label('setup_trim_loop')
    a.ldrx(0, SP, 0x88)
    a.ldrx(1, SP, 0x28)
    a.ldrx(2, 0, 0x580)
    a.cmpr(1, 2)
    a.bcond(GE, 'setup_trim_done')
    a.ldrx(2, 0, 0x578)
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)
    a.strx(2, SP, 0x58)                   # bot berlebih
    a.ldrw(1, 2, 0)                       # oldent
    a.bl('delete_hp_life')                # x0=m sudah pas
    a.ldrx(0, SP, 0x88)
    a.ldrx(1, SP, 0x28)
    a.ldrx(2, 0, 0x578)
    a.addshift(8, 2, 1, 3)                # &slice[j]
    a.adrp(17, WB_ENABLED)
    a.ldrw(17, 17, WB_ENABLED & 0xFFF)
    a.cbz(17, 'setup_trim_clear')
    a.ldrx(9, 8, 0)                       # old
    a.movr(0, 31)                         # new = nil
    a.bl(F['gcWriteBarrier2'])
    a.stp(31, 9, 25, 0)
    a.label('setup_trim_clear')
    a.strx(31, 8, 0)
    a.ldrx(1, SP, 0x28)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x28)
    a.b('setup_trim_loop')
    a.label('setup_trim_done')
    a.ldrx(0, SP, 0x88)
    a.ldrx(16, SP, 0x30)
    a.strx(16, 0, 0x580)                  # len = keep
    a.strx(31, SP, 0x80)                  # i = 0
    a.label('setup_loop')
    a.ldrx(0, SP, 0x88)
    a.ldrx(1, SP, 0x80)
    a.ldrx(2, 0, 0x580)
    a.cmpr(1, 2)
    a.bcond(GE, 'setup_round')
    a.ldrx(2, 0, 0x578)
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)
    a.strx(2, SP, 0x58)                   # bot
    # faction: selalu ke tim yang totalnya paling kecil (seri -> 1).
    # 1 manusia + 7 bot berakhir tepat 4 lawan 4 dari faction mana pun.
    a.ldrx(16, SP, 0x68)
    a.ldrx(17, SP, 0x60)
    a.cmpr(16, 17)
    a.bcond(LE, 'setup_f1')
    a.b('setup_f2')
    a.label('setup_f1')
    a.movx(16, 1)
    a.strx(16, SP, 0x50)
    a.b('setup_ord')
    a.label('setup_f2')
    a.movx(16, 2)
    a.strx(16, SP, 0x50)
    a.label('setup_ord')
    a.ldrx(16, SP, 0x50)
    a.cmpi(16, 1)
    a.bcond(EQ, 'setup_ord1')
    a.ldrx(16, SP, 0x60)
    a.strx(16, SP, 0x48)
    a.addi(16, 16, 1)
    a.strx(16, SP, 0x60)
    a.b('setup_rekey')
    a.label('setup_ord1')
    a.ldrx(16, SP, 0x68)
    a.strx(16, SP, 0x48)
    a.addi(16, 16, 1)
    a.strx(16, SP, 0x68)
    a.label('setup_rekey')
    a.ldrx(3, SP, 0x58)                   # bot
    a.ldrw(16, 3, 0)
    a.strw(16, SP, 0x40)                  # oldent (slot BR 150+)
    # Slot CS kecil berurutan seperti allocSlot manusia:
    # slot = ++Match.nextSlot (+0x20); 1 manusia -> bot 2..8.
    a.ldrx(0, SP, 0x88)
    a.ldrb(16, 0, 0x20)                   # nextSlot
    a.addi(16, 16, 1)
    a.strb(16, 0, 0x20)                   # naikkan counter slot Match
    a.strb(16, 3, 4)                      # bot.slot
    a.movx(17, 999)
    a.addreg(17, 17, 16)
    a.strw(17, 3, 8)                      # repID/UID = slot+999
    a.ldrx(17, SP, 0x50)                  # faction
    a.movx(9, 1)
    a.movk(9, 0x100, 16)                  # 0x1000000
    a.mulx(17, 17, 9)
    a.orrreg(16, 16, 17)                  # ent = (faction<<24)|slot
    a.strw(16, SP, 0x38)                  # newent
    a.ldrx(17, SP, 0x50)
    a.strb(17, 3, 5)                      # bot.team = faction
    a.ldrx(17, SP, 0x48)
    a.strb(17, 3, 0xbc)                   # pl.TeamIdx = ordinal tim
    a.strw(16, 3, 0)                      # bot ent
    a.strw(16, 3, 0x20)                   # player ent
    a.ldrw(17, SP, 0x40)
    a.cmprw(16, 17)
    a.bcond(EQ, 'setup_maps')
    a.ldrx(0, SP, 0x88)
    a.movrw(1, 17)
    a.bl('delete_hp_life')
    a.label('setup_maps')
    a.ldrx(0, SP, 0x88)
    a.ldrw(1, SP, 0x38)
    a.bl('set_hp_life')
    a.ldrx(0, SP, 0x88)
    a.ldrx(1, SP, 0x58)
    a.ldrx(2, SP, 0x48)
    a.bl('place_bot')
    a.ldrx(0, SP, 0x88)
    a.ldrx(1, SP, 0x58)
    a.bl('equip_bot')
    a.ldrx(1, SP, 0x80)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x80)
    a.b('setup_loop')
    a.label('setup_round')
    a.ldrx(0, SP, 0x88)
    a.movx(2, 1)
    a.strx(2, 0, 0x70)                    # ronde = 1
    a.unframe(0xc0)
    a.b(0x51c270)

    # ================= antar-ronde: reset bot =================
    # Mengganti bl postBannerEdge di 0x520448; args x0=m, x1..x3 waktu.
    # frame 0xa0: 88=m 80/78/70=waktu 68=i 60=bot 58=ord1 50=ord2 48=ord
    a.label('post_banner')
    a.frame(0xa0)
    a.strx(0, SP, 0x88)
    a.strx(1, SP, 0x80)
    a.strx(2, SP, 0x78)
    a.strx(3, SP, 0x70)
    a.bl(F['postBannerEdge'])
    a.ldrx(0, SP, 0x88)
    is_cs(0, uniq('post'))
    a.tbz(16, 0, 'post_done')
    a.ldrx(0, SP, 0x88)
    a.ldrx(16, 0, 0x580)
    a.cbz(16, 'post_done')
    a.bl('count_humans')
    a.strx(0, SP, 0x58)
    a.strx(1, SP, 0x50)
    a.strx(31, SP, 0x68)
    a.label('post_loop')
    a.ldrx(0, SP, 0x88)
    a.ldrx(1, SP, 0x68)
    a.ldrx(2, 0, 0x580)
    a.cmpr(1, 2)
    a.bcond(GE, 'post_broadcast')
    a.ldrx(2, 0, 0x578)
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)
    a.strx(2, SP, 0x60)                   # bot
    a.ldrb(16, 2, 5)
    a.cmpiw(16, 1)
    a.bcond(EQ, 'post_ord1')
    a.ldrx(16, SP, 0x50)
    a.strx(16, SP, 0x48)
    a.addi(16, 16, 1)
    a.strx(16, SP, 0x50)
    a.b('post_reset')
    a.label('post_ord1')
    a.ldrx(16, SP, 0x58)
    a.strx(16, SP, 0x48)
    a.addi(16, 16, 1)
    a.strx(16, SP, 0x58)
    a.label('post_reset')
    a.ldrx(3, SP, 0x60)
    a.ldrx(16, SP, 0x48)
    a.strb(16, 3, 0xbc)                   # pl.TeamIdx = ordinal tim
    # Nolkan timer/state tempur basi ronde lalu (offset DWARF
    # main.brBot) yang tidak direset place_bot: landedAt/
    # placeRank/vehicleID/vehYaw/vehSpeed, vehGoal/vehNextAt/
    # vehReverseEnd, nextStrafeAt, stuckSince, lastSeenAt,
    # reactAt, lastHitAt, dan seluruh rentang reloadTill..
    # reviveFinish (burst/pause/firing/heal/gloo/skill/patrol/
    # loot/reviveTarget+reviveFinish). Timer absolut yang masih
    # di masa depan membuat bot diam (heal/pause/revive/skill)
    # di awal ronde baru; reviveTarget basi menunjuk ent ronde
    # lalu. skillID/laneBias/stuckRef/lastSeenPos dipertahankan.
    for lo, hi in ((0x1d8, 0x208), (0x228, 0x270), (0x3c8, 0x3e0),
                   (0x400, 0x418), (0x438, 0x450), (0x458, 0x470),
                   (0x478, 0x490), (0x498, 0x6a8)):
        ztag = uniq('post_zero')
        a.movx(16, lo)
        a.label(ztag)
        a.emit(0xF830687F)                # str xzr,[x3,x16]
        a.addi(16, 16, 8)
        a.cmpi(16, hi)
        a.bcond(LT, ztag)
    a.ldrx(3, SP, 0x60)                   # bot (x3 tidak berubah)
    a.ldrx(0, SP, 0x88)
    a.ldrw(1, 3, 0)
    a.bl('set_hp_life')
    a.ldrx(0, SP, 0x88)
    a.ldrx(1, SP, 0x60)
    a.ldrx(2, SP, 0x48)
    a.bl('place_bot')
    a.ldrx(0, SP, 0x88)
    a.ldrx(1, SP, 0x60)
    a.bl('equip_bot')
    a.ldrx(0, SP, 0x88)
    a.ldrx(1, SP, 0x60)
    a.bl('broadcast_revive')
    a.ldrx(1, SP, 0x68)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x68)
    a.b('post_loop')
    a.label('post_broadcast')
    # Urutan wajib: join -> bindPRIs ulang -> PRI -> equip.
    a.ldrx(0, SP, 0x88)
    a.bl('send_joins_all')
    a.ldrx(0, SP, 0x88)
    a.bl('bind_all')
    a.ldrx(0, SP, 0x88)
    a.bl('broadcast_pri')
    a.ldrx(0, SP, 0x88)
    a.bl('send_equips_all')
    a.label('post_done')
    a.unframe(0xa0)
    a.ret()


    # ================= awal fight: broadcast ulang visibilitas =================
    # Mengganti bl startFight di 0x5203d8; args x0=m, x1..x3 waktu.
    # Ronde >=2: kirim ulang join -> bindPRIs -> PRI -> equip sesudah
    # startFight asli, berjaga-jaga transisi banner/buy menghapus
    # avatar bot di klien.
    a.label('start_fight')
    a.frame(0x60)
    a.strx(0, SP, 0x48)
    a.strx(1, SP, 0x40)
    a.strx(2, SP, 0x38)
    a.strx(3, SP, 0x30)
    a.bl(F['startFight'])
    a.ldrx(0, SP, 0x48)
    is_cs(0, uniq('fight'))
    a.tbz(16, 0, 'fight_done')
    a.ldrx(0, SP, 0x48)
    a.ldrx(16, 0, 0x580)
    a.cbz(16, 'fight_done')
    # Emote sebagian bot di awal fight semua ronde (termasuk ronde 1),
    # sebelum rush; join ulang di bawah hanya ronde >=2.
    a.ldrx(0, SP, 0x48)
    a.bl('emote_cs')
    a.ldrx(0, SP, 0x48)
    a.ldrx(16, 0, 0x70)                  # ronde
    a.cmpi(16, 2)
    a.bcond(LT, 'fight_done')
    a.ldrx(0, SP, 0x48)
    a.bl('send_joins_all')
    a.ldrx(0, SP, 0x48)
    a.bl('bind_all')
    a.ldrx(0, SP, 0x48)
    a.bl('broadcast_pri')
    a.ldrx(0, SP, 0x48)
    a.bl('send_equips_all')
    a.label('fight_done')
    a.unframe(0x60)
    a.ret()

    # ================= retire bot se-faction =================
    # Mengganti bl retireOneBRBot di 0x51c604; x0=m, session pemanggil
    # di [sp,#0x4f0] sebelum frame cave dibuat.
    # CS: retire HANYA bila pointer sesi pendatang unik di slice
    # sessions dan total faction pendatang (manusia unik + bot) > 4.
    # Selain itu tidak melakukan apa-apa; CS tidak pernah fallback
    # ke retireOneBRBot. Non-CS: perilaku asli persis.
    # frame 0xe0: a8=m a0=session 98=faction 90=i 88=bot 80=idx 78=ent
    #             70/68/60=payload 58=total faction 50=j
    a.label('retire_same')
    a.ldrx(1, SP, 0x4f0)                  # session baru (stack pemanggil)
    a.frame(0xe0)  # audit morestack: lokal >=0x50 > spill PlayerDead 0x40
    a.strx(0, SP, 0xa8)
    a.strx(1, SP, 0xa0)
    is_cs(0, uniq('retire'))
    a.tbz(16, 0, 'retire_original')
    a.ldrx(1, SP, 0xa0)
    a.cbz(1, 'retire_done')
    a.ldrb(16, 1, 0x191)
    a.strx(16, SP, 0x98)
    a.cmpiw(16, 1)
    a.bcond(EQ, 'retire_unique_init')
    a.cmpiw(16, 2)
    a.bcond(NE, 'retire_done')
    a.label('retire_unique_init')
    # Hitung kemunculan pointer sesi pendatang; harus tepat 1.
    a.strx(31, SP, 0x58)                  # kemunculan = 0
    a.strx(31, SP, 0x50)                  # j = 0
    a.label('retire_unique_loop')
    a.ldrx(0, SP, 0xa8)
    a.ldrx(1, SP, 0x50)
    a.ldrx(2, 0, 0x10)                    # sessions len
    a.cmpr(1, 2)
    a.bcond(GE, 'retire_unique_done')
    a.ldrx(2, 0, 0x8)
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)
    a.ldrx(3, SP, 0xa0)
    a.cmpr(2, 3)
    a.bcond(NE, 'retire_unique_next')
    a.ldrx(16, SP, 0x58)
    a.addi(16, 16, 1)
    a.strx(16, SP, 0x58)
    a.label('retire_unique_next')
    a.ldrx(1, SP, 0x50)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x50)
    a.b('retire_unique_loop')
    a.label('retire_unique_done')
    a.ldrx(16, SP, 0x58)
    a.cmpi(16, 1)
    a.bcond(NE, 'retire_done')            # duplikat: bukan manusia baru
    # Total faction pendatang = manusia unik faction itu + bot-nya.
    a.ldrx(0, SP, 0xa8)
    a.bl('count_humans')                  # x0=h1 x1=h2
    a.ldrx(16, SP, 0x98)
    a.cmpi(16, 1)
    a.bcond(EQ, 'retire_total_h')
    a.movr(0, 1)
    a.label('retire_total_h')
    a.strx(0, SP, 0x58)                   # total = manusia faction
    a.strx(31, SP, 0x50)                  # j = 0
    a.label('retire_botcount_loop')
    a.ldrx(0, SP, 0xa8)
    a.ldrx(1, SP, 0x50)
    a.ldrx(2, 0, 0x580)                   # brBots len
    a.cmpr(1, 2)
    a.bcond(GE, 'retire_total_done')
    a.ldrx(2, 0, 0x578)
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)
    a.cbz(2, 'retire_botcount_next')
    a.ldrb(16, 2, 5)
    a.ldrx(17, SP, 0x98)
    a.cmpr(16, 17)
    a.bcond(NE, 'retire_botcount_next')
    a.ldrx(16, SP, 0x58)
    a.addi(16, 16, 1)
    a.strx(16, SP, 0x58)
    a.label('retire_botcount_next')
    a.ldrx(1, SP, 0x50)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x50)
    a.b('retire_botcount_loop')
    a.label('retire_total_done')
    a.ldrx(16, SP, 0x58)
    a.cmpi(16, 4)
    a.bcond(LE, 'retire_done')            # total <= 4: tidak retire
    a.label('retire_find_init')
    a.ldrx(0, SP, 0xa8)
    a.ldrx(16, 0, 0x580)
    a.subi(16, 16, 1)
    a.strx(16, SP, 0x90)                  # i = len-1
    a.label('retire_find')
    a.ldrx(1, SP, 0x90)
    a.cmpi(1, 0)
    a.bcond(LT, 'retire_done')            # tidak ada bot se-faction
    a.ldrx(0, SP, 0xa8)
    a.ldrx(2, 0, 0x578)
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)
    a.ldrb(16, 2, 5)
    a.ldrx(17, SP, 0x98)
    a.cmpr(16, 17)
    a.bcond(EQ, 'retire_found')
    a.subi(1, 1, 1)
    a.strx(1, SP, 0x90)
    a.b('retire_find')
    a.label('retire_found')
    a.strx(2, SP, 0x88)                   # bot
    a.strx(1, SP, 0x80)                   # idx
    a.ldrw(16, 2, 0)
    a.strw(16, SP, 0x78)                  # ent
    # PlayerDead(ent, pos, 0,0,0,0, 1, 0) -> broadcast cmd 0x6b
    a.ldrd(0, 2, 0x130); a.ldrd(1, 2, 0x138); a.ldrd(2, 2, 0x140)
    a.ldrw(0, SP, 0x78)
    a.movr(1, 31); a.movr(2, 31); a.movr(3, 31)
    a.movr(4, 31); a.movr(5, 31)
    a.movx(6, 1)
    a.movr(7, 31)
    a.bl(F['playerDead'])
    a.strx(0, SP, 0x70); a.strx(1, SP, 0x68); a.strx(2, SP, 0x60)
    a.ldrx(0, SP, 0xa8)
    a.movw(1, 0x6b)
    a.ldrx(2, SP, 0x70); a.ldrx(3, SP, 0x68); a.ldrx(4, SP, 0x60)
    a.movx(5, 1)
    a.bl(F['sendVarAll'])
    a.ldrx(0, SP, 0xa8)
    a.ldrw(1, SP, 0x78)
    a.bl('delete_hp_life')
    # hapus dari slice: tukar dengan elemen terakhir, len--
    # (store pointer memakai write barrier seperti kode Go asli)
    a.ldrx(0, SP, 0xa8)
    a.ldrx(2, 0, 0x578)                   # ptr
    a.ldrx(3, 0, 0x580)                   # len
    a.subi(4, 3, 1)                       # last idx
    a.addshift(5, 2, 4, 3)
    a.ldrx(6, 5, 0)                       # last bot
    a.ldrx(7, SP, 0x80)                   # idx
    a.addshift(8, 2, 7, 3)                # &slice[idx]
    a.adrp(17, WB_ENABLED)
    a.ldrw(17, 17, WB_ENABLED & 0xFFF)
    a.cbz(17, 'retire_swap')
    a.ldrx(9, 8, 0)                       # old
    a.movr(0, 6)                          # new (pola gcWriteBarrier2 Go:
    a.bl(F['gcWriteBarrier2'])             #  x0=new, lalu stp new,old)
    a.stp(6, 9, 25, 0)
    a.label('retire_swap')
    a.strx(6, 8, 0)
    a.ldrx(0, SP, 0xa8)
    a.ldrx(2, 0, 0x578)
    a.ldrx(3, 0, 0x580)
    a.subi(4, 3, 1)
    a.addshift(5, 2, 4, 3)                # &slice[last]
    a.adrp(17, WB_ENABLED)
    a.ldrw(17, 17, WB_ENABLED & 0xFFF)
    a.cbz(17, 'retire_clear')
    a.ldrx(9, 5, 0)
    a.movr(0, 31)
    a.bl(F['gcWriteBarrier2'])
    a.stp(31, 9, 25, 0)
    a.label('retire_clear')
    a.strx(31, 5, 0)
    a.ldrx(0, SP, 0xa8)
    a.ldrx(3, 0, 0x580)
    a.subi(3, 3, 1)
    a.strx(3, 0, 0x580)
    a.label('retire_done')
    a.unframe(0xe0)
    a.ret()
    a.label('retire_original')
    a.ldrx(0, SP, 0xa8)
    a.bl(F['retireOneBRBot'])
    a.unframe(0xe0)
    a.ret()

    # ================= friendly-fire CS mati =================
    # Mengganti instruksi pertama applyDamage (0x506070).
    # x0=m w1=korban w2=penyerang w3=damage w4=jenis.
    # Asli tidak punya cek friendly sama sekali: HP dikurang sebelum
    # cek faction untuk kredit/ShowDamage, jadi tembakan nyasar atau
    # target bot yang salah faction tetap melukai teammate.
    a.label('ff_guard')
    is_cs(0, uniq('ff_guard'))
    a.tbz(16, 0, 'ff_orig')
    a.cbz(2, 'ff_orig')                   # penyerang 0 = zona/sistem
    a.cmprw(1, 2)
    a.bcond(EQ, 'ff_orig')                # damage diri sendiri boleh
    a.ubfx(16, 1, 24, 8)                 # faction korban dari ent
    a.cbz(16, 'ff_orig')
    a.ubfx(17, 2, 24, 8)                 # faction penyerang dari ent
    a.cmpr(16, 17)
    a.bcond(NE, 'ff_orig')
    a.ret()                               # se-faction: damage ditolak
    a.label('ff_orig')
    a.emit(0xF9400B90)                    # ldr x16,[x28,#0x10] asli
    a.b(0x506074)

    # ================= spectator CS termasuk bot =================
    # Mengganti instruksi pertama spectateFor (0x509090).
    # x0=m w1=ent yang mati. Asli hanya mencari session hidup
    # se-faction, fallback bot, lalu session faction lawan; bot BR
    # tidak pernah dipertimbangkan, jadi pemain solo CS yang mati
    # menerima target penonton 0. Versi CS: session se-faction,
    # bot se-faction, session lawan, bot lawan (yang hidup saja).
    # frame 0x80: 68=m 60=dead 58=wanted 50=pass 48=i 40=cand
    a.label('spectate_entry')
    is_cs(0, uniq('spectate'))
    a.tbz(16, 0, 'spectate_orig')
    a.frame(0x80)
    a.strx(0, SP, 0x68)
    a.strw(1, SP, 0x60)
    a.ubfx(16, 1, 24, 8)
    a.strx(16, SP, 0x58)                  # wanted = faction yang mati
    a.strx(31, SP, 0x50)                  # pass = 0
    a.label('spectate_pass')
    a.strx(31, SP, 0x48)                  # i = 0 (session)
    a.label('spectate_sess_loop')
    a.ldrx(0, SP, 0x68)
    a.ldrx(1, SP, 0x48)
    a.ldrx(2, 0, 0x10)                    # sessions len
    a.cmpr(1, 2)
    a.bcond(GE, 'spectate_bots_init')
    a.ldrx(2, 0, 0x8)                     # sessions ptr
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)
    a.cbz(2, 'spectate_sess_next')
    a.ldrw(3, 2, 0x188)                   # ent session
    a.strw(3, SP, 0x40)
    a.ldrw(4, SP, 0x60)
    a.cmprw(3, 4)
    a.bcond(EQ, 'spectate_sess_next')
    a.ldrb(3, 2, 0x191)                   # faction session
    a.ldrx(4, SP, 0x58)
    a.cmpr(3, 4)
    a.bcond(NE, 'spectate_sess_next')
    a.b('spectate_alive')
    a.label('spectate_sess_next')
    a.ldrx(1, SP, 0x48)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x48)
    a.b('spectate_sess_loop')
    a.label('spectate_bots_init')
    a.strx(31, SP, 0x48)                  # i = 0 (bot)
    a.label('spectate_bot_loop')
    a.ldrx(0, SP, 0x68)
    a.ldrx(1, SP, 0x48)
    a.ldrx(2, 0, 0x580)                   # brBots len
    a.cmpr(1, 2)
    a.bcond(GE, 'spectate_next_pass')
    a.ldrx(2, 0, 0x578)                   # brBots ptr
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)
    a.cbz(2, 'spectate_bot_next')
    a.ldrw(3, 2, 0)                       # ent bot
    a.strw(3, SP, 0x40)
    a.ldrw(4, SP, 0x60)
    a.cmprw(3, 4)
    a.bcond(EQ, 'spectate_bot_next')
    a.ldrb(3, 2, 5)                       # faction bot
    a.ldrx(4, SP, 0x58)
    a.cmpr(3, 4)
    a.bcond(NE, 'spectate_bot_next')
    a.b('spectate_alive_bot')
    a.label('spectate_bot_next')
    a.ldrx(1, SP, 0x48)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x48)
    a.b('spectate_bot_loop')
    # cek hidup kandidat di [sp,#0x40]; session dan bot beda jalur
    # lanjut karena loop-nya beda, jadi dua label masuk.
    a.label('spectate_alive')
    a.movx(16, 0)                         # penanda: dari session
    a.b('spectate_alive_check')
    a.label('spectate_alive_bot')
    a.movx(16, 1)                         # penanda: dari bot
    a.label('spectate_alive_check')
    a.strx(16, SP, 0x38)
    a.adrp(0, TYPE_LIFE)
    a.addi(0, 0, TYPE_LIFE & 0xFFF)
    a.ldrx(3, SP, 0x68)
    a.ldrx(1, 3, 0x3d0)                   # life map
    a.ldrw(2, SP, 0x40)
    a.bl(F['mapaccess1_fast32'])
    a.ldrb(3, 0, 0)
    a.cbnz(3, 'spectate_dead_cand')
    a.ldrw(0, SP, 0x40)                   # target penonton ditemukan
    a.unframe(0x80)
    a.ret()
    a.label('spectate_dead_cand')
    a.ldrx(16, SP, 0x38)
    a.cbnz(16, 'spectate_bot_next')
    a.b('spectate_sess_next')
    a.label('spectate_next_pass')
    a.ldrx(16, SP, 0x50)
    a.cbnz(16, 'spectate_none')           # pass lawan sudah dicoba
    a.ldrw(16, SP, 0x60)
    a.ubfx(16, 16, 24, 8)
    a.cmpi(16, 1)
    a.bcond(EQ, 'spectate_want2')
    a.cmpi(16, 2)
    a.bcond(NE, 'spectate_none')
    a.movx(16, 1)
    a.b('spectate_set_wanted')
    a.label('spectate_want2')
    a.movx(16, 2)
    a.label('spectate_set_wanted')
    a.strx(16, SP, 0x58)
    a.movx(16, 1)
    a.strx(16, SP, 0x50)
    a.b('spectate_pass')
    a.label('spectate_none')
    a.movr(0, 31)
    a.unframe(0x80)
    a.ret()
    a.label('spectate_orig')
    a.emit(0xF9400B90)                    # ldr x16,[x28,#0x10] asli
    a.b(0x509094)

    # spawn_for_back: spawnFor mengembalikan titik fence persis;
    # geser 1,1 m ke belakang fence: lepas dari collider pagar
    # (klien mendorong pemain ke atas bila di dalam collider)
    # tetapi tetap di dalam kotak merah area spawn. Geser lama
    # 3 m keluar kotak. Y fence dipertahankan persis (lantai).
    a.label('spawn_for_back')
    # frame 0x70: morestack arg-area spawnFor tidak menimpa frame/x29/x30
    a.frame(0x70)
    a.bl(F['spawnFor'])
    a.ldrdlit(6, 'const_back')
    a.fmul(7, 3, 6); a.fsub(0, 0, 7)
    a.fmul(7, 5, 6); a.fsub(2, 2, 7)
    a.unframe(0x70)
    a.ret()

    # ---------- konstanta double ----------
    while (a.pc - CAVE_VA) % 8:
        a.nop()

    def data_double(name, value):
        a.label(name)
        a.words.append(('data', struct.pack('<d', value)))
        a.words.append(('skip',))

    data_double('const_half', 0.5)
    data_double('const_zero', 0.0)
    data_double('const_one', 1.0)
    data_double('const_t58', 0.58)
    data_double('const_spread', 1.2)
    data_double('const_nav_lat_mid', 1.8)
    data_double('const_lat_step', 0.9)
    data_double('const_lat_mid', 1.35)
    # Offset spawn dari titik fence (lihat spawn_for_back/place_bot):
    # const_back = manusia 1,1 m ke belakang fence;
    # const_back_neg/const_fwd = bot ordinal 0/3 dan 1/2, bertanda
    # maju (negatif = ke belakang fence).
    data_double('const_fwd', -0.8)
    data_double('const_back', 1.1)
    data_double('const_back_neg', -1.1)

    cave = a.resolve()
    assert len(cave) == a.pc - CAVE_VA, (len(cave), a.pc - CAVE_VA)
    assert len(cave) <= CAVE_SIZE, len(cave)
    return cave, a.labels


def branch_word(pc, target, link=False):
    off = target - pc
    assert off % 4 == 0 and -(1 << 27) <= off < (1 << 27)
    return (0x94000000 if link else 0x14000000) | ((off >> 2) & 0x3FFFFFF)


def sites(labels):
    """VA -> (byte asli hex, kata baru cave CS)."""
    L = labels
    b = lambda va, name: branch_word(va, L[name])
    bl = lambda va, name: branch_word(va, L[name], link=True)
    return {
        0x4eb8b0: ('01845039', b(0x4eb8b0, 'gate_spawn')),
        0x4eb8b8: ('5b6500d0', b(0x4eb8b8, 'spawn_target')),
        0x4eb8d4: ('3ff000f1', b(0x4eb8d4, 'spawn_cap')),
        0x4ec600: ('02845039', b(0x4ec600, 'gate_joins')),
        0x4ec810: ('03845039', b(0x4ec810, 'gate_equips')),
        0x4f0180: ('900b40f9', b(0x4f0180, 'nav_roam')),
        0x4f04e0: ('900b40f9', b(0x4f04e0, 'nav_zone_goal')),
        0x4f4b5c: ('06845039', b(0x4f4b5c, 'gate_step')),
        0x4f4cac: ('06a45039', b(0x4f4cac, 'phase_step')),
        0x4f9d74: ('06845039', b(0x4f9d74, 'gate_relay')),
        0x4f9e98: ('87a45039', b(0x4f9e98, 'phase_relay')),
        0x51b204: ('02845039', b(0x51b204, 'gate_admit_first')),
        0x51b220: ('02a45039', b(0x51b220, 'phase_admit_first')),
        0x51b63c: ('43845039', b(0x51b63c, 'gate_bind')),
        0x51c268: ('e20340b2', b(0x51c268, 'setup_spawn')),
        0x51c5d0: ('01845039', b(0x51c5d0, 'retire_gate')),
        0x51c5d8: ('01a45039', b(0x51c5d8, 'retire_phase')),
        0x51c5fc: ('3f0002eb', b(0x51c5fc, 'retire_cmp')),
        0x51c604: ('7741ff97', bl(0x51c604, 'retire_same')),
        0x51cb8c: ('02845039', b(0x51cb8c, 'gate_admit_later')),
        0x51cba8: ('02a45039', b(0x51cba8, 'phase_admit_later')),
        0x51d74c: ('01845039', b(0x51d74c, 'gate_run')),
        0x51fd50: ('900b40f9', b(0x51fd50, 'fallback_entry')),
        0x520448: ('ba020094', bl(0x520448, 'post_banner')),
        0x5203d8: ('92fdff97', bl(0x5203d8, 'start_fight')),
        0x522494: ('02845039', b(0x522494, 'gate_takeover')),
        0x5224b0: ('02a45039', b(0x5224b0, 'phase_takeover')),
        0x506070: ('900b40f9', b(0x506070, 'ff_guard')),
        0x509090: ('900b40f9', b(0x509090, 'spectate_entry')),
        # intercept nav arena CS (entry fungsi):
        0x4fc610: ('900b40f9', b(0x4fc610, 'ground_y')),
        0x4fc690: ('900b40f9', b(0x4fc690, 'ground_y_from')),
        0x4fc710: ('900b40f9', b(0x4fc710, 'point_blocked')),
        0x4fceb0: ('900b40f9', b(0x4fceb0, 'segment_blocked')),
        0x4fd300: ('900b40f9', b(0x4fd300, 'walk_blocked')),
        0x4fd960: ('900b40f9', b(0x4fd960, 'trace_walk')),
        0x4fde60: ('900b40f9', b(0x4fde60, 'eject')),
        0x4fe410: ('900b40f9', b(0x4fe410, 'find_path')),
        0x4fefb0: ('900b40f9', b(0x4fefb0, 'find_cover')),
        # retire CS bebas MATCH_BOT (ldr x1,[x27,#0xfa8]):
        0x51c5e4: ('61d747f9', b(0x51c5e4, 'retire_target')),
        # spawn manusia 1,1 m di belakang fence, di dalam kotak
        # merah (semua jalur):
        0x51c240: ('c43f0094', bl(0x51c240, 'spawn_for_back')),
        0x51c51c: ('0d3f0094', bl(0x51c51c, 'spawn_for_back')),
        0x520ca8: ('2a2d0094', bl(0x520ca8, 'spawn_for_back')),
        0x524dc4: ('e31c0094', bl(0x524dc4, 'spawn_for_back')),
    }


def va2off(va):
    return va - 0x10000


def word_at(data, va):
    return struct.unpack_from('<I', data, va2off(va))[0]


def sha(region):
    return hashlib.sha256(region).hexdigest()


def classify(data):
    """Kembalikan 'orig' | 'training' | 'cs' | 'training+cs' | None."""
    if len(data) < CAVE_OFF + CAVE_SIZE:
        return None
    p_type, p_flags = struct.unpack_from('<II', data, PHDR3_OFF)
    p_offset, p_vaddr, _p_paddr, p_filesz, p_memsz, p_align = \
        struct.unpack_from('<QQQQQQ', data, PHDR3_OFF + 8)
    if (p_type, p_flags, p_offset, p_vaddr, p_align) != (1, 5, 0, 0x10000, 0x10000):
        return None
    train_region = bytes(data[TRAIN_CAVE_OFF:TRAIN_CAVE_OFF + TRAIN_CAVE_SIZE])
    cs_region = bytes(data[CAVE_OFF:CAVE_OFF + CAVE_SIZE])
    train_sha = sha(train_region)
    cs_sha = sha(cs_region)
    has_train_cave = train_sha == TRAIN_CAVE_SHA256
    train_zero = train_sha == ZERO_SHA256
    cs_zero = cs_sha == ZERO_SHA256

    def train_sites_ok(shared_state):
        # shared_state: 'orig' | 'training' | 'cs' | 'training+cs'.
        # Situs bersama pada hasil CS dicek terpisah oleh cs_sites_ok.
        for va, (orig_hex, train_word) in TRAIN_SITES.items():
            cur = word_at(data, va)
            if va in SHARED_SITES and shared_state in ('cs', 'training+cs'):
                continue
            want = train_word if shared_state in ('training', 'training+cs') \
                else struct.unpack('<I', bytes.fromhex(orig_hex))[0]
            if cur != want:
                return False
        return True

    def cs_sites_ok(has_training):
        _cave, labels = build_cave(has_training)
        for va, (_orig, new_word) in sites(labels).items():
            if word_at(data, va) != new_word:
                return False
        return True

    def cs_cave_ok(has_training):
        cave, _labels = build_cave(has_training)
        return cs_region[:len(cave)] == cave and not any(cs_region[len(cave):])

    def cs_orig_sites_ok():
        _cave, labels = build_cave(False)
        for va, (orig_hex, _new) in sites(labels).items():
            if va in SHARED_SITES:
                continue
            if word_at(data, va) != struct.unpack(
                    '<I', bytes.fromhex(orig_hex))[0]:
                return False
        return True

    if p_filesz == OLD_FILESZ and p_memsz == OLD_FILESZ:
        if train_zero and cs_zero and train_sites_ok('orig') \
                and cs_orig_sites_ok():
            return 'orig'
        return None
    if p_filesz == TRAIN_FILESZ and p_memsz == TRAIN_FILESZ:
        if has_train_cave and cs_zero and train_sites_ok('training') \
                and cs_orig_sites_ok():
            return 'training'
        return None
    if p_filesz == NEW_FILESZ and p_memsz == NEW_FILESZ:
        if train_zero and cs_cave_ok(False) and train_sites_ok('cs') \
                and cs_sites_ok(False):
            return 'cs'
        if has_train_cave and cs_cave_ok(True) \
                and train_sites_ok('training+cs') and cs_sites_ok(True):
            return 'training+cs'
        return None
    return None


def main(argv):
    if len(argv) != 3:
        print(__doc__)
        return 2
    data = bytearray(open(argv[1], 'rb').read())
    kind = classify(data)
    if kind is None:
        print('TOLAK: binary tidak cocok (bukan asli, bukan patch '
              'training persis, bukan hasil CS persis)', file=sys.stderr)
        return 1
    if kind in ('cs', 'training+cs'):
        open(argv[2], 'wb').write(data)
        print('sudah terpatch persis (%s); output sama dengan input' % kind)
        return 0
    has_training = kind == 'training'
    cave, labels = build_cave(has_training)
    site_map = sites(labels)
    struct.pack_into('<Q', data, PHDR3_OFF + 32, NEW_FILESZ)
    struct.pack_into('<Q', data, PHDR3_OFF + 40, NEW_FILESZ)
    data[CAVE_OFF:CAVE_OFF + len(cave)] = cave
    for va, (_orig, new_word) in site_map.items():
        struct.pack_into('<I', data, va2off(va), new_word)
    # verifikasi hasil sebelum ditulis
    want = 'training+cs' if has_training else 'cs'
    if classify(data) != want:
        print('TOLAK: verifikasi hasil patch gagal', file=sys.stderr)
        return 1
    open(argv[2], 'wb').write(data)
    print('OK: %s -> %s, %d situs patch, cave %d byte di VA %#x'
          % (kind, want, len(site_map), len(cave), CAVE_VA))
    for name in ('gate_step', 'setup_spawn', 'post_banner', 'retire_same'):
        print('  %s = %#x' % (name, labels[name]))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))

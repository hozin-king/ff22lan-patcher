#!/usr/bin/env python3
"""FF22LAN: training bot aktif memakai AI BR (bergerak, menembak, respawn).

Patch libmatchserver.so (Go arm64, simbol utuh) secara per-gerbang:
flag BR global TIDAK dinyalakan; gerbang spawn/step/relay/join/equip
dibuka untuk training|BR, brPhase dipaksa 2 hanya lokal di
step/relay/equip, damage dua arah dibuka, respawn bot ditangani cave,
navigasi Bermuda diganti jaringan titik respawn training: Y lantai dari
titik terdekat, segmen LOS/jalan yang jauh dari jaringan titik aman
ditolak (tidak tembus dinding/cover), bot maks 20. Spawn/route TIDAK
acak bersama: 40 dari 42 titik respawn dipartisi jadi 20 wilayah
(spawn,patroli) yang berbeda per bot (lihat TERRITORY), bot berpatroli
bolak-balik di wilayahnya dan respawn pulang ke titik spawn wilayahnya,
sehingga 20 bot tetap tersebar di seluruh map dan route tidak menumpuk
di satu area (goal acak lama membuat semua bot berkumpul).

Cave code ditaruh di padding nol sesudah .text (VA 0x590600) dan
LOAD R E diperluas filesz/memsz 0x580580 -> 0x582600.

Env saat runtime:
  MATCH_BOT=1                       wajib (mengaktifkan bot BR)
  MATCH_BR_BOTS=<total entity>      opsional; training dicap total 21
                                    (1 pemain + maks 20 bot)
  MATCH_BR_BOT_DIFFICULTY=-1        Diam (bot spawn, tidak bergerak/
                                    menembak, tetap bisa ditembak/respawn)
  MATCH_BR_BOT_DIFFICULTY=0         Santai (hit chance dasar 0.22)
  MATCH_BR_BOT_DIFFICULTY=1         Normal (0.34, default)
  MATCH_BR_BOT_DIFFICULTY=2         Brutal (0.48)

Pemakaian: patch_training_br_bot.py <input.so> <output.so>
Input tidak diubah. Idempotent: binary yang sudah terpatch persis
dihasilkan apa adanya. Binary yang tidak cocok ditolak.
"""
import struct
import sys

CAVE_VA = 0x590600
CAVE_OFF = 0x580600
CAVE_SIZE = 0x2000
PHDR3_OFF = 0xe8
OLD_FILESZ = 0x580580
NEW_FILESZ = 0x582600

# Alamat fungsi/field terbukti dari disassembly (lihat README).
F = dict(
    spawnBRBots=0x4eb890, equipBRBotWeapon=0x4ede60, faceToward=0x52c250,
    yawByte=0x5287d0, notifyRevive=0x4d1b60, sendVarAll=0x51dc90,
    priPayload=0x5024f0, trainingGRIPayload=0x52cdd0,
    mapassign_fast32=0x1a840, randIntn=0x1b2a10,
    sendBRBotJoinsTo=0x4ec5e0, sendBRBotEquipsTo=0x4ec7f0,
    bindPRIs=0x505960, reseedJoinBurstBody=0x51ec24,
    timeNow=0xeb160, timeSub=0xe5f00,
)
CFG_DIFFICULTY = 0x1195fb0       # cfg+0x70 brBotDifficulty
RESPAWN_POINTS = 0x1180ce0       # slice header []vec3, len 42
TYPE_LIFE = 0xc355c8             # map[uint32]uint8
TYPE_HP = 0xc358f8               # map[uint32]uint16
GROUND_Y = 8.61                  # y titik respawn training
FACE_TARGET = (63.25, 11.6, 16.43)  # spawn default training

# Wilayah per bot: (indeks titik spawn, indeks titik patroli) dari 42
# titik respawn training. 40 titik dipakai tepat sekali (39/41 adalah
# duplikat atap XZ titik 38/36, sengaja tidak dipakai); pasangan dipilih
# dari koordinat asli slice respawn agar: jarak antar-spawn >= 11,9 m
# (cara lama i*2+3 hanya >= 7,1 m dan 4 bot berjejal di baris utara
# z~80), jarak spawn<->patroli 8,4-27,0 m, dan segmen patroli selalu
# <= 8,4 m dari jaringan titik aman (batas seg_blocked 9 m) sehingga
# route tidak tertolak trace di tengah jalan. Bot i memakai wilayah i
# (team unik 20+i yang dipasang spawn_wrap); goal roam/zone bergantian
# spawn<->patroli wilayahnya sendiri, bukan titik acak bersama.
TERRITORY = (
    (5, 0), (2, 1), (3, 15), (4, 22), (6, 31),
    (7, 8), (30, 9), (11, 10), (12, 35), (13, 34),
    (14, 37), (24, 16), (17, 21), (18, 33), (19, 20),
    (23, 27), (25, 40), (26, 32), (28, 29), (38, 36),
)


class Asm:
    """Assembler AArch64 minimal dengan label + fixup."""

    def __init__(self, base):
        self.base = base
        self.words = []          # int atau tuple fixup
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

    # --- instruksi dasar ---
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
    def movr(self, rd, rn): self.emit(0xAA0003E0 | (rn << 16) | rd)      # orr rd,xzr,rn
    def movrw(self, rd, rn): self.emit(0x2A0003E0 | (rn << 16) | rd)
    def orrw(self, rd, rn, rm): self.emit(0x2A000000 | (rm << 16) | (rn << 5) | rd)
    def cmpi(self, rn, imm): self.emit(0xF100001F | (imm << 10) | (rn << 5))
    def cmpiw(self, rn, imm): self.emit(0x7100001F | (imm << 10) | (rn << 5))
    def cmprw(self, rn, rm): self.emit(0x6B00001F | (rm << 16) | (rn << 5))
    def mulx(self, rd, rn, rm): self.emit(0x9B007C00 | (rm << 16) | (rn << 5) | rd)
    def addshift(self, rd, rn, rm, sh):
        self.emit(0x8B000000 | (rm << 16) | (sh << 10) | (rn << 5) | rd)
    def fmovd(self, rd, rn): self.emit(0x1E604000 | (rn << 5) | rd)
    def faddd(self, rd, rn, rm): self.emit(0x1E602800 | (rm << 16) | (rn << 5) | rd)
    def fsubd(self, rd, rn, rm): self.emit(0x1E603800 | (rm << 16) | (rn << 5) | rd)
    def fmuld(self, rd, rn, rm): self.emit(0x1E600800 | (rm << 16) | (rn << 5) | rd)
    # Basis 0x1E602000 (bukti: fcmp d2,d0 asli = 0x1E602040). Basis lama
    # 0x1E602020 membuat Rn jadi rn|1: nearest_pt membandingkan komponen
    # Z saja dan cek beda-lantai seg_blocked selalu lolos.
    def fcmpd(self, rn, rm): self.emit(0x1E602000 | (rm << 16) | (rn << 5))
    def fabsd(self, rd, rn): self.emit(0x1E60C000 | (rn << 5) | rd)
    def adrp(self, rd, addr):
        imm = ((addr & ~0xFFF) - (self.pc & ~0xFFF)) >> 12
        self.emit(0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd)

    # --- cabang (label atau alamat absolut int) ---
    def b(self, t): self.fix('b', t)
    def bl(self, t): self.fix('bl', t)
    def bcond(self, cond, t): self.fix('bcond', t, cond)
    def tbz(self, rt, bit, t): self.fix('tbz', t, (rt, bit))
    def tbnz(self, rt, bit, t): self.fix('tbnz', t, (rt, bit))
    def cbz(self, rt, t): self.fix('cbz', t, rt)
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
        out = []
        for w in self.words:
            if isinstance(w, int):
                out.append(w)
                continue
            kind, target, extra, pc = w
            addr = self.labels[target] if isinstance(target, str) else target
            off = addr - pc
            if kind in ('b', 'bl'):
                assert off % 4 == 0 and -(1 << 27) <= off < (1 << 27), (kind, hex(pc), hex(addr))
                base = 0x14000000 if kind == 'b' else 0x94000000
                out.append(base | ((off >> 2) & 0x3FFFFFF))
            elif kind == 'bcond':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
                out.append(0x54000000 | (((off >> 2) & 0x7FFFF) << 5) | extra)
            elif kind in ('tbz', 'tbnz'):
                rt, bit = extra
                assert bit < 32 and off % 4 == 0 and -(1 << 15) <= off < (1 << 15)
                base = 0x36000000 if kind == 'tbz' else 0x37000000
                out.append(base | (bit << 19) | (((off >> 2) & 0x3FFF) << 5) | rt)
            elif kind == 'cbz':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
                out.append(0xB4000000 | (((off >> 2) & 0x7FFFF) << 5) | extra)
            elif kind == 'ldrdlit':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
                out.append(0x5C000000 | (((off >> 2) & 0x7FFFF) << 5) | extra)
            elif kind == 'adr':
                assert -(1 << 20) <= off < (1 << 20)
                out.append(0x10000000 | ((off & 3) << 29)
                           | (((off >> 2) & 0x7FFFF) << 5) | extra)
            else:
                raise AssertionError(kind)
        return b''.join(struct.pack('<I', w) for w in out)


def build_cave():
    a = Asm(CAVE_VA)
    SP = 31

    # --- gerbang OR training|BR: ldrb wR,[x0,#0x421] diganti b ke sini ---
    def gate_orr(name, reg, back):
        a.label(name)
        a.ldrb(reg, 0, 0x421)
        a.ldrb(16, 0, 0x410)
        a.orrw(reg, reg, 16)
        a.b(back)

    gate_orr('gate_setup', 2, 0x51c104)
    gate_orr('gate_spawn', 1, 0x4eb8b4)
    gate_orr('gate_run', 1, 0x51d750)
    gate_orr('gate_relay', 6, 0x4f9d78)
    gate_orr('gate_admit_first', 2, 0x51b208)
    gate_orr('gate_admit_later', 2, 0x51cb90)
    gate_orr('gate_takeover', 2, 0x522498)
    gate_orr('gate_joins', 2, 0x4ec604)
    gate_orr('gate_equips', 3, 0x4ec814)

    # --- stepBRBots gate + Diam (difficulty<0 khusus training) ---
    a.label('gate_step')
    a.ldrb(6, 0, 0x421)
    a.ldrb(16, 0, 0x410)
    a.orrw(6, 6, 16)
    a.tbz(16, 0, 'gate_step_done')
    a.adrp(16, CFG_DIFFICULTY)
    a.ldrx(16, 16, CFG_DIFFICULTY & 0xFFF)
    a.cmpi(16, 0)
    a.bcond(0xA, 'gate_step_done')        # b.ge
    a.movrw(6, 31)                        # w6=0 -> tbz asli return
    a.label('gate_step_done')
    a.b(0x4f4b60)

    # --- paksa brPhase=2 lokal khusus training ---
    def phase_force(name, reg, base, back):
        a.label(name)
        a.ldrb(reg, base, 0x429)
        a.ldrb(16, base, 0x410)
        a.tbnz(16, 0, name + '_train')
        a.b(back)
        a.label(name + '_train')
        a.movw(reg, 2)
        a.b(back)

    phase_force('phase_step', 6, 0, 0x4f4cb0)
    phase_force('phase_relay', 7, 4, 0x4f9e9c)
    phase_force('phase_admit_first', 2, 0, 0x51b224)
    phase_force('phase_admit_later', 2, 0, 0x51cbac)
    phase_force('phase_takeover', 2, 0, 0x5224b4)

    # --- cap jumlah bot training: total entity maks 21 (20 bot) ---
    a.label('spawn_cap')                  # ganti cmp x1,#60 di 0x4eb8d4
    a.ldrb(16, 0, 0x410)
    a.tbz(16, 0, 'spawn_cap_br')
    a.movx(3, 21)
    a.emit(0xEB03003F)                    # cmp x1,x3
    a.b(0x4eb8dc)                         # csel x1,x3,x1,gt
    a.label('spawn_cap_br')
    a.cmpi(1, 60)
    a.b(0x4eb8d8)

    # --- teamSize training=1 (groupMode dipaksa 0) ---
    a.label('spawn_team')                 # ganti ldrb w2,[x0,#0x423]
    a.ldrb(2, 0, 0x423)
    a.ldrb(16, 0, 0x410)
    a.tbz(16, 0, 'spawn_team_done')
    a.movrw(2, 31)
    a.label('spawn_team_done')
    a.b(0x4eb8f8)

    # --- wrapper entry fungsi nav: instruksi pertama diganti b ke sini ---
    def nav_entry(name, entry, body):
        a.label(name)
        a.ldrb(16, 0, 0x410)
        a.tbnz(16, 0, name + '_train')
        a.emit(0xF9400B90)                # ldr x16,[x28,#0x10] asli
        a.b(entry + 4)
        a.label(name + '_train')
        body()

    def ret_false():
        a.movr(0, 31)
        a.ret()

    # --- helper jaringan titik aman training ---
    # nearest_pt(d0=x, d1=z) -> d0=y titik terdekat, d1=jarak2 XZ.
    # 42 titik respawn adalah posisi lantai terbukti di semua level
    # training (8.61/9.24/9.61/10.04/12.83); Y konstan lama membuat
    # bot melayang/terkubur dan LOS selalu jelas menembus dinding.
    a.label('nearest_pt')
    a.fmovd(16, 0)                        # x
    a.fmovd(17, 1)                        # z
    a.ldrdlit(18, 'const_big')            # best dist2
    a.ldrdlit(19, 'const_ground_y')       # best y
    a.adrp(16, RESPAWN_POINTS)
    a.addi(16, 16, RESPAWN_POINTS & 0xFFF)
    a.ldp(17, 22, 16, 0)                  # ptr, len
    a.movx(19, 0)                         # i
    a.label('nearest_loop')
    a.emit(0xEB16027F)                    # cmp x19,x22
    a.bcond(0xA, 'nearest_done')          # b.ge
    a.addshift(20, 17, 19, 3)
    a.addshift(20, 20, 19, 4)             # &titik[i]
    a.ldrd(20, 20, 0)
    a.fsubd(20, 20, 16)
    a.fmuld(20, 20, 20)
    a.addshift(21, 17, 19, 3)
    a.addshift(21, 21, 19, 4)
    a.ldrd(21, 21, 16)
    a.fsubd(21, 21, 17)
    a.fmuld(21, 21, 21)
    a.faddd(20, 20, 21)                   # dist2
    a.fcmpd(20, 18)
    a.bcond(0x2, 'nearest_next')          # b.hs: tidak lebih dekat
    a.fmovd(18, 20)
    a.addshift(21, 17, 19, 3)
    a.addshift(21, 21, 19, 4)
    a.ldrd(19, 21, 8)                     # best y
    a.label('nearest_next')
    a.addi(19, 19, 1)
    a.b('nearest_loop')
    a.label('nearest_done')
    a.fmovd(0, 19)
    a.fmovd(1, 18)
    a.ret()

    # seg_blocked(d0..d2=from, d3..d5=to) -> x0=1 bila segmen jauh
    # dari jaringan titik aman (menembus bangunan/dinding) atau beda
    # lantai jauh. Sampel titik tengah + seperempat.
    a.label('seg_blocked')
    a.frame(0x60)
    for i, off in enumerate((0x48, 0x40, 0x38, 0x30, 0x28, 0x20)):
        a.strd(i, SP, off)
    # beda lantai: |from.y-to.y|>2.5 dan jarak XZ>36 -> blocked
    a.ldrd(0, SP, 0x40)
    a.ldrd(1, SP, 0x28)
    a.fsubd(0, 0, 1)
    a.fabsd(0, 0)
    a.ldrdlit(1, 'const_dy')
    a.fcmpd(0, 1)
    a.bcond(0x9, 'seg_samples')           # b.ls
    a.ldrd(0, SP, 0x48)
    a.ldrd(1, SP, 0x30)
    a.fsubd(0, 0, 1)
    a.fmuld(0, 0, 0)
    a.ldrd(1, SP, 0x38)
    a.ldrd(2, SP, 0x20)
    a.fsubd(1, 1, 2)
    a.fmuld(1, 1, 1)
    a.faddd(0, 0, 1)
    a.ldrdlit(1, 'const_far2')
    a.fcmpd(0, 1)
    a.bcond(0x8, 'seg_yes')               # b.hi
    a.label('seg_samples')
    for tag, num in (('q1', 1), ('mid', 2), ('q3', 3)):
        # sampel = from + (to-from)*num/4
        a.ldrd(0, SP, 0x48)
        a.ldrd(1, SP, 0x30)
        a.fsubd(1, 1, 0)
        a.ldrdlit(2, 'const_q%d' % num)
        a.fmuld(1, 1, 2)
        a.faddd(0, 0, 1)                  # x sampel
        a.ldrd(1, SP, 0x38)
        a.ldrd(2, SP, 0x20)
        a.fsubd(2, 2, 1)
        a.ldrdlit(3, 'const_q%d' % num)
        a.fmuld(2, 2, 3)
        a.faddd(1, 1, 2)                  # z sampel
        a.bl('nearest_pt')                # d1=jarak2
        a.ldrdlit(2, 'const_net2')
        a.fcmpd(1, 2)
        a.bcond(0x8, 'seg_yes')           # b.hi: jauh dari jaringan
    a.movr(0, 31)
    a.unframe(0x60)
    a.ret()
    a.label('seg_yes')
    a.movx(0, 1)
    a.unframe(0x60)
    a.ret()

    def seg_body():
        a.b('seg_blocked')
    nav_entry('nav_segment_blocked', 0x4fceb0, seg_body)
    nav_entry('nav_walk_blocked', 0x4fd300, seg_body)
    nav_entry('nav_wall_between', 0x4fd520, seg_body)

    def point_body():                     # pos d0..d2
        a.fmovd(1, 2)
        a.frame(0x20)
        a.bl('nearest_pt')
        a.ldrdlit(2, 'const_net2')
        a.fcmpd(1, 2)
        a.bcond(0x8, 'point_yes')
        a.movr(0, 31)
        a.unframe(0x20)
        a.ret()
        a.label('point_yes')
        a.movx(0, 1)
        a.unframe(0x20)
        a.ret()
    nav_entry('nav_point_blocked', 0x4fc710, point_body)
    nav_entry('nav_cover', 0x4fefb0, ret_false)      # ok=false, pos bot tetap

    def ground_body():                    # (x=d0, z=d1) -> y titik terdekat
        a.frame(0x20)
        a.bl('nearest_pt')
        a.unframe(0x20)
        a.ret()
    nav_entry('nav_ground_y', 0x4fc610, ground_body)
    nav_entry('nav_ground_y_from', 0x4fc690, ground_body)

    def trace_body():                     # (m,from d0-2,toX d3,toZ d4)
        a.frame(0x60)
        a.strd(0, SP, 0x48)
        a.strd(1, SP, 0x40)
        a.strd(2, SP, 0x38)
        a.strd(3, SP, 0x30)
        a.strd(4, SP, 0x28)
        a.fmovd(5, 4)                     # to.z
        a.fmovd(4, 1)                     # to.y=from.y (cek XZ saja)
        # d3=to.x sudah; seg_blocked(from,to)
        a.bl('seg_blocked')
        a.cmpi(0, 0)
        a.bcond(0x1, 'trace_blocked')     # b.ne
        a.ldrd(0, SP, 0x30)               # toX
        a.ldrd(1, SP, 0x28)               # toZ
        a.bl('nearest_pt')                # d0=y lantai tujuan
        a.fmovd(1, 0)
        a.ldrd(0, SP, 0x30)
        a.ldrd(2, SP, 0x28)
        a.movx(0, 1)                      # ok=true
        a.unframe(0x60)
        a.ret()
        a.label('trace_blocked')
        a.ldrd(0, SP, 0x48)               # tetap di from, ok=false
        a.ldrd(1, SP, 0x40)
        a.ldrd(2, SP, 0x38)
        a.movr(0, 31)
        a.unframe(0x60)
        a.ret()
    nav_entry('nav_trace_walk', 0x4fd960, trace_body)

    def eject_body():                     # posisi tidak diubah
        a.ret()
    nav_entry('nav_eject', 0x4fde60, eject_body)

    # Goal wilayah per bot (pengganti titik acak bersama yang membuat
    # semua bot berkumpul): bot i (team 20+i) berpatroli bolak-balik
    # titik spawn<->patroli TERRITORY[i] saja. Leaf tanpa call/frame:
    # tidak menyentuh sp, jadi tidak ada risiko morestack arg-area.
    # x1=bot; cache goal roam di bot+0x2e8, zone di bot+0x208.
    def goal_body(tag, cache_off, sticky):
        a.ldrb(16, 1, 5)                  # team unik 20+i
        a.subi(16, 16, 20)
        a.cmpi(16, 20)
        a.bcond(0x2, 'goal_fallback_' + tag)     # b.hs: bukan bot wilayah
        a.adr(17, 'territory_table')
        a.addshift(17, 17, 16, 1)         # &TERRITORY[i]
        a.ldrb(19, 17, 0)                 # idx spawn
        a.ldrb(20, 17, 1)                 # idx patroli
        a.adrp(21, RESPAWN_POINTS)
        a.addi(21, 21, RESPAWN_POINTS & 0xFFF)
        a.ldp(21, 22, 21, 0)              # ptr, len titik respawn
        a.emit(0xEB16027F)                # cmp x19,x22
        a.bcond(0x2, 'goal_fallback_' + tag)
        a.emit(0xEB16029F)                # cmp x20,x22
        a.bcond(0x2, 'goal_fallback_' + tag)
        # d18/d19 = patroli XZ, d20/d21 = spawn XZ, d16/d17 = cache XZ
        a.addshift(23, 21, 20, 3)
        a.addshift(23, 23, 20, 4)
        a.ldrd(18, 23, 0)
        a.ldrd(19, 23, 16)
        a.addshift(23, 21, 19, 3)
        a.addshift(23, 23, 19, 4)
        a.ldrd(20, 23, 0)
        a.ldrd(21, 23, 16)
        a.ldrd(16, 1, cache_off)
        a.ldrd(17, 1, cache_off + 16)

        def dist2_to_cache(px, pz):
            a.fsubd(22, 16, px)
            a.fmuld(22, 22, 22)
            a.fsubd(23, 17, pz)
            a.fmuld(23, 23, 23)
            a.faddd(22, 22, 23)

        def dist2_bot_to(px, pz):
            a.ldrd(22, 1, 0x130)          # bot.pos.x
            a.fsubd(22, 22, px)
            a.fmuld(22, 22, 22)
            a.ldrd(23, 1, 0x140)          # bot.pos.z
            a.fsubd(23, 23, pz)
            a.fmuld(23, 23, 23)
            a.faddd(22, 22, 23)

        if not sticky:
            # Roam dipanggil hanya saat tiba/kedaluwarsa: ganti ujung.
            dist2_to_cache(18, 19)
            a.ldrdlit(23, 'const_one')
            a.fcmpd(22, 23)
            a.bcond(0x9, 'goal_spawn_' + tag)    # b.ls: cache=patroli
            a.b('goal_patrol_' + tag)
        else:
            # Zone dipanggil tiap tick: pegang goal cache sampai bot
            # tiba (<3,5 m), baru ganti ujung. Goal acak per tick lama
            # membuat arah gerak semua bot rata-rata ke centroid map.
            dist2_to_cache(18, 19)
            a.ldrdlit(23, 'const_one')
            a.fcmpd(22, 23)
            a.bcond(0x8, 'goal_cache_spawn_' + tag)   # b.hi
            dist2_bot_to(18, 19)
            a.ldrdlit(23, 'const_arrive2')
            a.fcmpd(22, 23)
            a.bcond(0x8, 'goal_patrol_' + tag)        # belum tiba
            a.b('goal_spawn_' + tag)
            a.label('goal_cache_spawn_' + tag)
            dist2_to_cache(20, 21)
            a.ldrdlit(23, 'const_one')
            a.fcmpd(22, 23)
            a.bcond(0x8, 'goal_patrol_' + tag)        # cache asing/kosong
            dist2_bot_to(20, 21)
            a.ldrdlit(23, 'const_arrive2')
            a.fcmpd(22, 23)
            a.bcond(0x8, 'goal_spawn_' + tag)         # belum tiba
            a.b('goal_patrol_' + tag)

        for name, idx_reg in (('patrol', 20), ('spawn', 19)):
            a.label('goal_%s_%s' % (name, tag))
            a.addshift(23, 21, idx_reg, 3)
            a.addshift(23, 23, idx_reg, 4)   # &titik[idx]
            a.ldrd(0, 23, 0)
            a.ldrd(1, 23, 8)
            a.ldrd(2, 23, 16)
            a.strd(0, 1, cache_off)       # cache goal wilayah
            a.strd(1, 1, cache_off + 8)
            a.strd(2, 1, cache_off + 16)
            a.ret()
        a.label('goal_fallback_' + tag)
        a.ldrdlit(0, 'const_face_x')
        a.ldrdlit(1, 'const_ground_y')
        a.ldrdlit(2, 'const_face_z')
        a.ret()
    nav_entry('nav_roam', 0x4f0180,
              lambda: goal_body('roam', 0x2e8, sticky=False))
    nav_entry('nav_zone_goal', 0x4f04e0,
              lambda: goal_body('zone', 0x208, sticky=True))

    # --- setBotPathGoal training: direct steer, navPath dikosongkan ---
    a.label('path_goal')                  # ganti ldr d3,[x1,#0x300]
    a.ldrb(16, 0, 0x410)
    a.tbnz(16, 0, 'path_goal_train')
    a.ldrd(3, 1, 0x300)
    a.b(0x4efd28)
    a.label('path_goal_train')
    a.strd(0, 1, 0x300)
    a.strd(1, 1, 0x308)
    a.strd(2, 1, 0x310)
    a.strx(31, 1, 0x320)                  # navPath len=0
    a.strx(31, 1, 0x330)                  # pathStep=0
    a.emit(0xF85F83FD)                    # ldur x29,[sp,#-8]
    a.emit(0xF84907FE)                    # ldr x30,[sp],#0x90
    a.ret()

    # --- helper: muat titik respawn[idx] ke d0,d1,d2 (x17=ptr header) ---
    # Dipakai inline di spawn_wrap/respawn dengan idx di x0.

    # --- spawn_wrap: bl spawnBRBots diganti bl ke sini ---
    # frame 0x80 (morestack arg-area aman): [sp,0x58]=m [sp,0x50]=i [sp,0x48]=bot
    a.label('spawn_wrap')
    a.frame(0x80)
    a.strx(0, SP, 0x58)   # m
    a.bl(F['spawnBRBots'])
    a.ldrx(0, SP, 0x58)
    a.ldrb(16, 0, 0x410)
    a.tbz(16, 0, 'spawn_done')
    a.strx(31, SP, 0x50)
    a.label('spawn_loop')
    a.ldrx(0, SP, 0x58)
    a.ldrx(1, SP, 0x50)
    a.ldrx(2, 0, 0x580)                   # brBots len
    a.emit(0xEB02003F)                    # cmp x1,x2
    a.bcond(0xA, 'spawn_done')            # b.ge
    a.ldrx(2, 0, 0x578)                   # brBots ptr
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)
    a.strx(2, SP, 0x48)                   # bot
    # posisi = titik spawn wilayah i (TERRITORY[i][0]); 20 titik spawn
    # berbeda dan tersebar di seluruh map (jarak antar-spawn >= 11,9 m)
    a.cmpi(1, 20)
    a.bcond(0x2, 'spawn_next')            # b.hs: di luar tabel wilayah
    a.adr(16, 'territory_table')
    a.addshift(16, 16, 1, 1)             # &TERRITORY[i]
    a.ldrb(0, 16, 0)                     # idx titik spawn
    a.adrp(16, RESPAWN_POINTS)
    a.addi(16, 16, RESPAWN_POINTS & 0xFFF)
    a.ldp(17, 22, 16, 0)
    a.emit(0xEB16001F)                    # cmp x0,x22
    a.bcond(0x2, 'spawn_next')            # b.hs: lewati pemindahan
    a.addshift(17, 17, 0, 3)
    a.addshift(17, 17, 0, 4)
    a.ldrd(0, 17, 0)
    a.ldrd(1, 17, 8)
    a.ldrd(2, 17, 16)
    a.ldrx(3, SP, 0x48)
    a.strd(0, 3, 0x130)                   # bot.pos
    a.strd(1, 3, 0x138)
    a.strd(2, 3, 0x140)
    a.strd(0, 3, 0xf8)                    # pl.SpawnPos
    a.strd(1, 3, 0x100)
    a.strd(2, 3, 0x108)
    # hadap ke spawn training
    a.ldrdlit(3, 'const_face_x')
    a.ldrdlit(4, 'const_face_y')
    a.ldrdlit(5, 'const_face_z')
    a.bl(F['faceToward'])
    a.ldrx(3, SP, 0x48)
    for off in (0x160, 0x190, 0x110):     # face, aimDir, pl.SpawnFace
        a.strd(0, 3, off)
        a.strd(1, 3, off + 8)
        a.strd(2, 3, off + 16)
    a.label('spawn_next')
    a.ldrx(3, SP, 0x48)
    a.ldrx(1, SP, 0x50)
    a.addiw(16, 1, 20)                    # team unik 20+i (internal AI)
    a.strb(16, 3, 0x5)                    # bot.team
    # Identitas eksternal harus domain faksi Training (1/2), bukan
    # 20+i: pl.TeamIdx adalah slot dalam team (0), byte team join
    # pl+0x8 (bot+0x23) = faksi lawan manusia pertama. Nilai lama
    # (PRI 19+i, join 15+i, slot 20+i) membuat klien menandai bot
    # sebagai teman/default di minimap.
    a.strb(31, 3, 0xbc)                   # pl.TeamIdx = slot 0
    a.ldrx(16, SP, 0x58)                  # m
    a.ldrx(17, 16, 0x10)                  # sessions len
    a.cbz(17, 'spawn_faction_fb')
    a.ldrx(16, 16, 0x8)                   # sessions ptr
    a.cbz(16, 'spawn_faction_fb')
    a.ldrx(16, 16, 0)                     # session manusia pertama
    a.cbz(16, 'spawn_faction_fb')
    a.ldrb(17, 16, 0x190)                 # PRI faksi manusia (0/1)
    a.tbz(17, 0, 'spawn_faction_fb')      # manusia faksi 1 -> bot 2
    a.movw(17, 1)
    a.b('spawn_faction_store')
    a.label('spawn_faction_fb')
    a.movw(17, 2)
    a.label('spawn_faction_store')
    a.strb(17, 3, 0x23)                   # pl team join = faksi lawan
    a.strb(31, 3, 0x1a8)                  # physx=0
    # kosongkan goal warisan spawn BR (zone 0x208, roam 0x2e8, nav
    # 0x300) agar route pertama dipilih dari wilayah bot ini sendiri
    for off in (0x208, 0x210, 0x218, 0x220,
                0x2e8, 0x2f0, 0x2f8, 0x300, 0x308, 0x310):
        a.strx(31, 3, off)
    a.movx(16, 301)
    a.strw(16, 3, 0x2a8)                  # vestData tier1
    a.movx(16, 201)
    a.strw(16, 3, 0x2b0)                  # helmetData tier1
    a.movx(16, 3)
    a.strx(16, 3, 0x2a0)                  # glooLeft=3
    # equip primary dataID 2, close dataID 3 (katalog senjata training)
    a.ldrx(0, SP, 0x58)
    a.movr(1, 3)
    a.movw(2, 2)
    a.movrw(3, 31)
    a.bl(F['equipBRBotWeapon'])
    a.ldrx(0, SP, 0x58)
    a.ldrx(1, SP, 0x48)
    a.movw(2, 3)
    a.movw(3, 1)
    a.bl(F['equipBRBotWeapon'])
    a.ldrx(3, SP, 0x48)
    a.ldrw(16, 3, 0x274)                  # primaryData
    a.strw(16, 3, 0x28c)                  # heldWeapon
    a.ldrw(16, 3, 0x278)                  # primaryUID
    a.strw(16, 3, 0x290)                  # heldUID
    a.ldrw(16, 3, 0x27c)                  # primarySkin
    a.strw(16, 3, 0x294)                  # heldSkin
    a.ldrx(1, SP, 0x50)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x50)
    a.b('spawn_loop')
    a.label('spawn_done')
    a.unframe(0x80)
    a.ret()

    # --- respawn bot: cbz x7 di stepTraining diarahkan ke sini ---
    # masuk: x3=m, w2=ent, frame stepTraining aktif.
    # frame 0x90 (morestack arg-area aman, lokal +0x20):
    #             [sp,0x70]=m [sp,0x68]=bot [sp,0x60]=cap
    #             [sp,0x58]=len [sp,0x50]=ptr [sp,0x4c]=ent
    a.label('respawn_bot')
    a.frame(0x90)
    a.strx(3, SP, 0x70)
    a.strw(2, SP, 0x4c)
    a.movx(4, 0)
    a.label('respawn_find')
    a.ldrx(0, SP, 0x70)
    a.ldrx(1, 0, 0x580)
    a.emit(0xEB01009F)                    # cmp x4,x1
    a.bcond(0xA, 'respawn_out')           # b.ge: bukan bot
    a.ldrx(1, 0, 0x578)
    a.addshift(1, 1, 4, 3)
    a.ldrx(1, 1, 0)
    a.ldrw(2, 1, 0)                       # bot.ent
    a.ldrw(3, SP, 0x4c)
    a.cmprw(2, 3)
    a.bcond(0x0, 'respawn_found')         # b.eq
    a.addi(4, 4, 1)
    a.b('respawn_find')
    a.label('respawn_found')
    a.strx(1, SP, 0x68)   # bot
    # life[ent]=0
    a.adrp(0, TYPE_LIFE)
    a.addi(0, 0, TYPE_LIFE & 0xFFF)
    a.ldrx(3, SP, 0x70)
    a.ldrx(1, 3, 0x3d0)
    a.ldrw(2, SP, 0x4c)
    a.bl(F['mapassign_fast32'])
    a.strb(31, 0, 0)
    # hp[ent]=maxHP
    a.adrp(0, TYPE_HP)
    a.addi(0, 0, TYPE_HP & 0xFFF)
    a.ldrx(3, SP, 0x70)
    a.ldrx(1, 3, 0x298)
    a.ldrw(2, SP, 0x4c)
    a.bl(F['mapassign_fast32'])
    a.ldrx(3, SP, 0x70)
    a.ldrh(16, 3, 0xc8)
    a.strh(16, 0, 0)
    # posisi pulang ke titik spawn wilayah bot ini (team 20+i), bukan
    # titik acak bersama: respawn tidak mengumpul di satu area.
    # Frame 0x90/lokal tidak berubah; satu call randIntn hilang.
    a.ldrx(3, SP, 0x68)   # bot
    a.ldrb(16, 3, 5)                      # team unik 20+i
    a.subi(16, 16, 20)
    a.cmpi(16, 20)
    a.bcond(0x2, 'respawn_reset')         # b.hs: di luar tabel wilayah
    a.adr(17, 'territory_table')
    a.addshift(17, 17, 16, 1)             # &TERRITORY[i]
    a.ldrb(0, 17, 0)                      # idx titik spawn wilayah
    a.adrp(16, RESPAWN_POINTS)
    a.addi(16, 16, RESPAWN_POINTS & 0xFFF)
    a.ldp(17, 22, 16, 0)
    a.emit(0xEB16001F)                    # cmp x0,x22
    a.bcond(0x2, 'respawn_reset')         # b.hs
    a.addshift(17, 17, 0, 3)
    a.addshift(17, 17, 0, 4)
    a.ldrd(0, 17, 0)
    a.ldrd(1, 17, 8)
    a.ldrd(2, 17, 16)
    a.ldrx(3, SP, 0x68)   # bot
    a.strd(0, 3, 0x130)
    a.strd(1, 3, 0x138)
    a.strd(2, 3, 0x140)
    a.strd(0, 3, 0xf8)
    a.strd(1, 3, 0x100)
    a.strd(2, 3, 0x108)
    a.ldrdlit(3, 'const_face_x')
    a.ldrdlit(4, 'const_face_y')
    a.ldrdlit(5, 'const_face_z')
    a.bl(F['faceToward'])
    a.ldrx(3, SP, 0x68)   # bot
    for off in (0x160, 0x190, 0x110):
        a.strd(0, 3, off)
        a.strd(1, 3, off + 8)
        a.strd(2, 3, off + 16)
    a.label('respawn_reset')
    a.ldrx(3, SP, 0x68)   # bot
    a.strb(31, 3, 0x1a8)                  # physx
    a.strb(31, 3, 0x1ab)                  # moving
    for off in (0x148, 0x150, 0x158,      # vel
                0x178, 0x180, 0x188):     # moveDir
        a.strx(31, 3, off)
    a.strw(31, 3, 0x418)                  # targetEnt
    a.strb(31, 3, 0x4e8)                  # firing
    a.movw(16, 30)
    a.strx(16, 3, 0x490)                  # mag
    a.ldrx(0, SP, 0x70)
    a.ldrh(16, 0, 0xc8)
    a.strh(16, 3, 0x470)                  # lastHP
    # Isi ulang item + nolkan timer item/skill: respawn Training
    # berulang tanpa loot BR (lootBRContainerForBot hanya BR),
    # jadi medkits/glooLeft yang habis tidak pernah kembali dan
    # bot berhenti heal/gloo selamanya; healTill/nextWallAt/
    # skillEnd/skillCD basi dari sebelum mati juga menahan
    # heal/gloo/skill sesudah respawn. Meniru reset antar-ronde
    # CS (equip_bot + post_reset di patch_cs_bots.py).
    a.movw(16, 3)
    a.strx(16, 3, 0x298)                  # medkits=3
    a.strx(16, 3, 0x2a0)                  # glooLeft=3
    for off in (0x528, 0x530, 0x538,      # healTill
                0x558, 0x560, 0x568,      # nextWallAt
                0x570, 0x578, 0x580,      # glooCrouchUntil
                0x5a0, 0x5a8, 0x5b0,      # skillEnd
                0x5b8, 0x5c0, 0x5c8,      # skillCD
                0x5d0, 0x5d8, 0x5e0):     # skillLastTick
        a.strx(31, 3, off)
    a.strx(31, 3, 0x2e0)                  # state
    a.strx(31, 3, 0x320)                  # navPath len
    a.strx(31, 3, 0x330)                  # pathStep
    # kosongkan cache goal agar route sesudah respawn mulai lagi dari
    # titik patroli wilayahnya (zone 0x208, roam 0x2e8, nav 0x300)
    for off in (0x208, 0x210, 0x218, 0x220,
                0x2e8, 0x2f0, 0x2f8, 0x300, 0x308, 0x310):
        a.strx(31, 3, off)
    # NotifyRevive(ent, yawByte(face), pos) cmd 0x184
    a.ldrd(0, 3, 0x160)
    a.ldrd(1, 3, 0x168)
    a.ldrd(2, 3, 0x170)
    a.bl(F['yawByte'])
    a.movrw(1, 0)
    a.ldrw(0, SP, 0x4c)
    a.ldrx(3, SP, 0x68)   # bot
    # w0=ent dimuat sesudah pos (d0 tidak menimpa w0)
    a.ldrd(0, 3, 0x130)
    a.ldrd(1, 3, 0x138)
    a.ldrd(2, 3, 0x140)
    a.ldrw(0, SP, 0x4c)
    a.bl(F['notifyRevive'])
    a.strx(0, SP, 0x50)
    a.strx(1, SP, 0x58)
    a.strx(2, SP, 0x60)
    a.ldrx(0, SP, 0x70)
    a.movw(1, 0x184)
    a.ldrx(2, SP, 0x50)
    a.ldrx(3, SP, 0x58)
    a.ldrx(4, SP, 0x60)
    a.movx(5, 1)
    a.bl(F['sendVarAll'])
    # PRI cmd 0x384 + training GRI cmd 0x385
    for payload, cmd in ((F['priPayload'], 0x384),
                         (F['trainingGRIPayload'], 0x385)):
        a.ldrx(0, SP, 0x70)
        a.bl(payload)
        a.movr(4, 2)
        a.movr(3, 1)
        a.movr(2, 0)
        a.ldrx(0, SP, 0x70)
        a.movw(1, cmd)
        a.movx(5, 1)
        a.bl(F['sendVarAll'])
    a.label('respawn_out')
    a.unframe(0x90)
    a.b(0x52d414)

    # --- pri_faction: hook ldrb w7,[x6,#5] di brBotPRIEntity ---
    # x5=Match, x6=bot, hasil w7 (lalu sub w7,w7,#1 asli). Training:
    # w7 = faksi lawan manusia pertama (1/2) agar PRI bot 0/1 sah;
    # non-Training perilaku asli (team BR). Leaf, x16/x17 scratch.
    a.label('pri_faction')
    a.ldrb(16, 5, 0x410)
    a.tbz(16, 0, 'pri_faction_orig')
    a.ldrx(16, 5, 0x10)                   # sessions len
    a.cbz(16, 'pri_faction_fb')
    a.ldrx(16, 5, 0x8)                    # sessions ptr
    a.cbz(16, 'pri_faction_fb')
    a.ldrx(16, 16, 0)                     # session manusia pertama
    a.cbz(16, 'pri_faction_fb')
    a.ldrb(7, 16, 0x190)                  # PRI faksi manusia (0/1)
    a.tbz(7, 0, 'pri_faction_fb')          # manusia faksi 1 -> bot 2
    a.movw(7, 1)
    a.b(0x501f84)
    a.label('pri_faction_fb')
    a.movw(7, 2)
    a.b(0x501f84)
    a.label('pri_faction_orig')
    a.ldrb(7, 6, 0x5)
    a.b(0x501f84)


    # --- reseed_bots: hook entry reseedJoinBurst (0x51ec20) ---
    # Akar bot tidak tampil di waiting island/area awal semua mode:
    # PlayerJoin bot hanya dikirim SEKALI saat admit (admitFirst/
    # admitLater/takeover), tepat sesudah JoinMatchRes saat klien
    # masih memuat scene; burst yang hilang di fase itu tidak pernah
    # diulang. Mekanisme pemulihan bawaan reseedJoinBurst (dipicu
    # handleClientPos, maks 12 burst berjarak >=1 dtk) hanya
    # mengirim ulang join manusia + bot fallback, BUKAN bot BR/CS/
    # Training, dan untuk Training malah langsung return. PRI/GRI
    # memang di-stream berkala, tetapi tanpa PlayerJoin avatar bot
    # tidak pernah dibuat klien.
    # Wrapper ini: non-Training menjalankan reseed asli lalu, hanya
    # bila burst asli benar-benar terjadi (counter m+0x80 naik),
    # mengirim ulang join -> bindPRIs -> equip bot ke tiap sesi
    # terhubung. Training menjalankan throttle yang sama sendiri
    # (counter/waktu m+0x80/m+0x88 yang sama) lalu burst bot yang
    # sama. Gerbang mode di dalam sendBRBotJoinsTo/EquipsTo
    # (BR asli, Training gate_orr, CS gate cave CS) yang menentukan
    # mode mana yang benar-benar mengirim; sosial/Lone Wolf bot
    # slice kosong -> tidak ada kiriman. Berlaku BR/BR-Ranked
    # (game_mode 1), CS, Training, dan custom room ketiganya
    # (match_mode 3 tidak mengubah flag mode matchserver).
    # frame 0x80: lokal >=0x38 di atas spill argumen morestack
    # terbesar (time.Time.Sub 48 byte -> spill [sp+8,sp+0x38)).
    # [sp,0x68]=m [sp,0x60]=counter sebelum [sp,0x58]=i
    # [sp,0x50]=session [sp,0x48]=now.wall [sp,0x40]=now.ext
    a.label('reseed_bots')
    a.frame(0x80)
    a.strx(0, SP, 0x68)                   # m
    a.ldrx(16, 0, 0x80)                   # counter burst reseed
    a.strx(16, SP, 0x60)
    a.ldrb(16, 0, 0x410)                  # isTraining
    a.tbnz(16, 0, 'reseed_train')
    a.bl(F['reseedJoinBurstBody'])        # reseed asli (x0=m)
    a.ldrx(0, SP, 0x68)
    a.ldrx(16, 0, 0x80)
    a.ldrx(17, SP, 0x60)
    a.emit(0xEB11021F)                    # cmp x16,x17
    a.bcond(0, 'reseed_done')             # EQ: tidak ada burst
    a.b('reseed_send')
    a.label('reseed_train')
    a.ldrx(16, 0, 0x80)
    a.cmpi(16, 12)
    a.bcond(10, 'reseed_done')            # GE: cap 12 burst
    a.bl(F['timeNow'])                    # x0,x1,x2 = now
    a.strx(0, SP, 0x48)
    a.strx(1, SP, 0x40)
    a.ldrx(0, SP, 0x68)
    a.ldrx(16, 0, 0x80)
    a.cbz(16, 'reseed_train_burst')       # burst pertama
    a.ldp(3, 4, 0, 0x88)                  # last.wall,last.ext
    a.ldrx(5, 0, 0x98)                    # last.loc
    a.ldrx(0, SP, 0x48)
    a.ldrx(1, SP, 0x40)
    a.movr(2, 31)                         # now.loc tidak dipakai Sub
    a.bl(F['timeSub'])                    # x0 = now-last (ns)
    a.movx(16, 0xCA00)
    a.emit(0xF2A77350)                    # movk x16,#0x3b9a,lsl 16 (1e9)
    a.emit(0xEB10001F)                    # cmp x0,x16
    a.bcond(11, 'reseed_done')            # LT: <1 dtk, throttle
    a.label('reseed_train_burst')
    a.ldrx(0, SP, 0x68)
    a.ldrx(16, SP, 0x48)
    a.strx(16, 0, 0x88)                   # last.wall
    a.ldrx(16, SP, 0x40)
    a.strx(16, 0, 0x90)                   # last.ext (loc tetap: Sub abaikan)
    a.ldrx(16, 0, 0x80)
    a.addi(16, 16, 1)
    a.strx(16, 0, 0x80)                   # counter++
    a.label('reseed_send')
    a.ldrx(0, SP, 0x68)
    a.ldrx(16, 0, 0x580)                  # len brBots
    a.cbz(16, 'reseed_done')
    a.strx(31, SP, 0x58)                  # i = 0
    a.label('reseed_loop')
    a.ldrx(0, SP, 0x68)
    a.ldrx(1, SP, 0x58)
    a.ldrx(2, 0, 0x10)                    # len sessions
    a.emit(0xEB02003F)                    # cmp x1,x2
    a.bcond(10, 'reseed_done')            # GE
    a.ldrx(2, 0, 0x8)                     # sessions ptr
    a.addshift(2, 2, 1, 3)
    a.ldrx(2, 2, 0)                       # session
    a.strx(2, SP, 0x50)
    a.cbz(2, 'reseed_next')
    a.ldrx(16, 2, 0x28)                   # conn session
    a.cbz(16, 'reseed_next')
    a.movr(1, 2)
    a.bl(F['sendBRBotJoinsTo'])           # x0=m, x1=session
    a.ldrx(0, SP, 0x50)
    a.bl(F['bindPRIs'])                   # x0=session
    a.ldrx(0, SP, 0x68)
    a.ldrx(1, SP, 0x50)
    a.bl(F['sendBRBotEquipsTo'])
    a.label('reseed_next')
    a.ldrx(1, SP, 0x58)
    a.addi(1, 1, 1)
    a.strx(1, SP, 0x58)
    a.b('reseed_loop')
    a.label('reseed_done')
    a.unframe(0x80)
    a.ret()

    # --- konstanta double (selaras 8) ---
    while (a.pc - CAVE_VA) % 8:
        a.nop()
    def data_double(name, value):
        a.label(name)
        a.words.append(('data', struct.pack('<d', value)))
        a.words.append(('skip',))  # data 8 byte = 2 kata untuk pc label
    data_double('const_ground_y', GROUND_Y)
    data_double('const_face_x', FACE_TARGET[0])
    data_double('const_face_y', FACE_TARGET[1])
    data_double('const_face_z', FACE_TARGET[2])
    data_double('const_big', 1e18)
    data_double('const_net2', 81.0)       # 9 m dari titik aman
    data_double('const_dy', 2.5)
    data_double('const_far2', 36.0)       # 6 m
    data_double('const_q1', 0.25)
    data_double('const_q2', 0.5)
    data_double('const_q3', 0.75)
    data_double('const_one', 1.0)         # toleransi cache goal 1 m
    data_double('const_arrive2', 12.25)   # tiba bila jarak < 3,5 m
    # Tabel wilayah 20x2 byte (spawn,patroli); 40 byte = 10 kata.
    assert len(TERRITORY) == 20
    flat = [idx for pair in TERRITORY for idx in pair]
    assert len(set(flat)) == 40 and all(0 <= idx < 42 for idx in flat)
    a.label('territory_table')
    a.words.append(('data', bytes(flat)))
    a.words.extend([('skip',)] * 9)

    # resolve manual agar data 8-byte ikut
    out = bytearray()
    for w in a.words:
        if isinstance(w, tuple) and w[0] == 'skip':
            continue
        elif isinstance(w, tuple) and w[0] == 'data':
            out += w[1]
        elif isinstance(w, int):
            out += struct.pack('<I', w & 0xFFFFFFFF)
        else:
            kind, target, extra, pc = w
            addr = a.labels[target] if isinstance(target, str) else target
            off = addr - pc
            if kind in ('b', 'bl'):
                assert off % 4 == 0 and -(1 << 27) <= off < (1 << 27), (kind, hex(pc))
                base = 0x14000000 if kind == 'b' else 0x94000000
                word = base | ((off >> 2) & 0x3FFFFFF)
            elif kind == 'bcond':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20), (kind, hex(pc), hex(addr))
                word = 0x54000000 | (((off >> 2) & 0x7FFFF) << 5) | extra
            elif kind in ('tbz', 'tbnz'):
                rt, bit = extra
                assert bit < 32 and off % 4 == 0 and -(1 << 15) <= off < (1 << 15), (kind, hex(pc), hex(addr))
                base = 0x36000000 if kind == 'tbz' else 0x37000000
                word = base | (bit << 19) | (((off >> 2) & 0x3FFF) << 5) | rt
            elif kind == 'cbz':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20), (kind, hex(pc), hex(addr))
                word = 0xB4000000 | (((off >> 2) & 0x7FFFF) << 5) | extra
            elif kind == 'ldrdlit':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20), (kind, hex(pc), hex(addr))
                word = 0x5C000000 | (((off >> 2) & 0x7FFFF) << 5) | extra
            elif kind == 'adr':
                assert -(1 << 20) <= off < (1 << 20), (kind, hex(pc), hex(addr))
                word = (0x10000000 | ((off & 3) << 29)
                        | (((off >> 2) & 0x7FFFF) << 5) | extra)
            else:
                raise AssertionError(kind)
            out += struct.pack('<I', word)
    # pc label sesudah data tidak dipakai; periksa ukuran
    assert len(out) <= CAVE_SIZE, len(out)
    return bytes(out), a.labels


def branch_word(pc, target, link=False):
    off = target - pc
    assert off % 4 == 0 and -(1 << 27) <= off < (1 << 27)
    return (0x94000000 if link else 0x14000000) | ((off >> 2) & 0x3FFFFFF)


def cbz_word(pc, rt, target):
    off = target - pc
    assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
    return 0xB4000000 | (((off >> 2) & 0x7FFFF) << 5) | rt


def sites(labels):
    """VA -> (byte asli hex, kata baru)."""
    L = labels
    b = lambda va, name: branch_word(va, L[name])
    return {
        # difficulty clamp min 0 -> -1 (mov x3,xzr -> movn x3,#0)
        0x500d00: ('e3031faa', 0x92800003),
        0x51c100: ('02845039', b(0x51c100, 'gate_setup')),
        0x51c1ec: ('a93dff97', branch_word(0x51c1ec, L['spawn_wrap'], link=True)),
        0x4eb8b0: ('01845039', b(0x4eb8b0, 'gate_spawn')),
        0x4eb8d4: ('3ff000f1', b(0x4eb8d4, 'spawn_cap')),
        0x4eb8f4: ('028c5039', b(0x4eb8f4, 'spawn_team')),
        0x51d74c: ('01845039', b(0x51d74c, 'gate_run')),
        0x4f4b5c: ('06845039', b(0x4f4b5c, 'gate_step')),
        0x4f4cac: ('06a45039', b(0x4f4cac, 'phase_step')),
        0x4f9d74: ('06845039', b(0x4f9d74, 'gate_relay')),
        0x4f9e98: ('87a45039', b(0x4f9e98, 'phase_relay')),
        0x51b204: ('02845039', b(0x51b204, 'gate_admit_first')),
        0x51b220: ('02a45039', b(0x51b220, 'phase_admit_first')),
        0x51cb8c: ('02845039', b(0x51cb8c, 'gate_admit_later')),
        0x51cba8: ('02a45039', b(0x51cba8, 'phase_admit_later')),
        0x522494: ('02845039', b(0x522494, 'gate_takeover')),
        0x5224b0: ('02a45039', b(0x5224b0, 'phase_takeover')),
        0x4ec600: ('02845039', b(0x4ec600, 'gate_joins')),
        0x4ec810: ('03845039', b(0x4ec810, 'gate_equips')),
        # damage dua arah: session nil -> return 1
        0x52d018: ('a60300b4', cbz_word(0x52d018, 6, 0x52d038)),
        0x52d01c: ('870300b4', cbz_word(0x52d01c, 7, 0x52d038)),
        # respawn bot
        0x52d498: ('e7fbffb4', cbz_word(0x52d498, 7, L['respawn_bot'])),
        # weapon rack/shop: handleTrainingEnterShop menolak cmd 466
        # (interaksi entity/teleport door, di-route ke handler ini)
        # bila enter=1 -- persis interaksi ambil senjata -- sehingga
        # daftar shop (cmd 323/322) tidak pernah terkirim dan UI
        # pilih senjata tidak terbuka. tbz enter,0 -> b tak bersyarat
        # ke pengiriman daftar; cmd 334 enter=0 (keluar shop) tetap
        # ditolak guard sebelumnya, enter=1 tetap terkirim.
        0x52e350: ('80000036', branch_word(0x52e350, 0x52e360)),
        # portal arena Training: handleTrainingIntoPortal menolak
        # portal 1/1001/1006 ("social portal disabled", log saja) dan
        # portal tak dikenal ("unknown portal", log saja), dest zona 1
        # diblokir di handler dan teleportTraining -- pemain terjebak
        # di area sosial dan tidak bisa masuk arena pertempuran.
        # Perbaikan: semua ID portal masuk lookup; ID 2/3 dan portal
        # terdaftar di trainingPortals berperilaku asli; ID sosial/
        # tak dikenal jatuh ke tujuan portal 2 (battleZoneSpawns,
        # zona 2); blokir zona 1 dicabut.
        0x531ce0: ('a0000054', 0xD503201F),   # b.eq social -> nop
        0x531ce8: ('60000054', 0xD503201F),   # b.eq social -> nop
        0x531cf0: ('01050054', branch_word(0x531cf0, 0x531d90)),
        0x531e50: ('c1140054', branch_word(0x531e50, 0x531e08)),
        # Tujuan zona 1 (portal 1009 di map, sosial) TIDAK boleh lolos
        # apa adanya: pemain ter-teleport ke spawn sosial = tetap di
        # tempat, terlihat "tidak bisa masuk arena" (bukti perangkat
        # v2.9.0). Alihkan ke pembangun tujuan portal 2 (arena zona 2).
        0x531ee0: ('400b0054', 0x54000000 | (((0x531e08 - 0x531ee0) >> 2) & 0x7FFFF) << 5),
        0x532668: ('c00e0054', 0xD503201F),   # teleport zona 1 -> nop
        # penanda teman Training: PRI bot faksi lawan (lihat pri_faction)
        0x501f80: ('c7144039', b(0x501f80, 'pri_faction')),
        # reseed join bot semua mode (lihat reseed_bots di cave):
        # entry reseedJoinBurst ldr x16,[x28,#0x10] -> b cave
        0x51ec20: ('900b40f9', b(0x51ec20, 'reseed_bots')),
        0x4efd24: ('238041fd', b(0x4efd24, 'path_goal')),
        # nav entry (ldr x16,[x28,#0x10])
        0x4fceb0: ('900b40f9', b(0x4fceb0, 'nav_segment_blocked')),
        0x4fd300: ('900b40f9', b(0x4fd300, 'nav_walk_blocked')),
        0x4fc710: ('900b40f9', b(0x4fc710, 'nav_point_blocked')),
        0x4fd520: ('900b40f9', b(0x4fd520, 'nav_wall_between')),
        0x4fefb0: ('900b40f9', b(0x4fefb0, 'nav_cover')),
        0x4fc610: ('900b40f9', b(0x4fc610, 'nav_ground_y')),
        0x4fc690: ('900b40f9', b(0x4fc690, 'nav_ground_y_from')),
        0x4fd960: ('900b40f9', b(0x4fd960, 'nav_trace_walk')),
        0x4fde60: ('900b40f9', b(0x4fde60, 'nav_eject')),
        0x4f0180: ('900b40f9', b(0x4f0180, 'nav_roam')),
        0x4f04e0: ('900b40f9', b(0x4f04e0, 'nav_zone_goal')),
    }


def va2off(va):
    return va - 0x10000


def main(argv):
    if len(argv) != 3:
        print(__doc__)
        return 2
    data = bytearray(open(argv[1], 'rb').read())
    cave, labels = build_cave()
    site_map = sites(labels)

    # verifikasi phdr LOAD R E (indeks 3)
    p_type, p_flags = struct.unpack_from('<II', data, PHDR3_OFF)
    p_offset, p_vaddr, _p_paddr, p_filesz, p_memsz, p_align = \
        struct.unpack_from('<QQQQQQ', data, PHDR3_OFF + 8)
    if (p_type, p_flags, p_offset, p_vaddr, p_align) != (1, 5, 0, 0x10000, 0x10000):
        print('TOLAK: phdr LOAD R E tidak cocok', file=sys.stderr)
        return 1
    if p_filesz == NEW_FILESZ and p_memsz == NEW_FILESZ:
        already = True
    elif p_filesz == OLD_FILESZ and p_memsz == OLD_FILESZ:
        already = False
    else:
        print(f'TOLAK: filesz/memsz {p_filesz:#x}/{p_memsz:#x} tidak dikenal',
              file=sys.stderr)
        return 1

    # verifikasi cave region
    region = bytes(data[CAVE_OFF:CAVE_OFF + CAVE_SIZE])
    if already:
        if region[:len(cave)] != cave or any(region[len(cave):]):
            print('TOLAK: cave sudah terisi tetapi tidak sama', file=sys.stderr)
            return 1
    elif any(region):
        print('TOLAK: padding cave tidak nol', file=sys.stderr)
        return 1

    # verifikasi situs
    for va, (orig_hex, new_word) in site_map.items():
        cur = bytes(data[va2off(va):va2off(va) + 4])
        if already:
            if cur != struct.pack('<I', new_word):
                print(f'TOLAK: situs {va:#x} tidak sama dengan hasil patch',
                      file=sys.stderr)
                return 1
        elif cur.hex() != orig_hex:
            print(f'TOLAK: situs {va:#x} byte {cur.hex()} != asli {orig_hex}',
                  file=sys.stderr)
            return 1

    if already:
        open(argv[2], 'wb').write(data)
        print('sudah terpatch persis; output sama dengan input')
        return 0

    struct.pack_into('<Q', data, PHDR3_OFF + 32, NEW_FILESZ)
    struct.pack_into('<Q', data, PHDR3_OFF + 40, NEW_FILESZ)
    data[CAVE_OFF:CAVE_OFF + len(cave)] = cave
    for va, (_orig, new_word) in site_map.items():
        struct.pack_into('<I', data, va2off(va), new_word)
    open(argv[2], 'wb').write(data)
    print(f'OK: {len(site_map)} situs patch, cave {len(cave)} byte di VA {CAVE_VA:#x}')
    for name in ('gate_step', 'spawn_wrap', 'respawn_bot', 'path_goal'):
        print(f'  {name} = {labels[name]:#x}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))

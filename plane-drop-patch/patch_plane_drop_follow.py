#!/usr/bin/env python3
"""FF22LAN: turun mengikuti pemegang kendali (parachute leader follow).

Audit libmatchserver.so (Go arm64, simbol+DWARF utuh, FF22LAN 1.70.0):
- Tidak ada jump leader/follow/map marker di match server. Cmd klien
  148 MAPMARK_CHANGED, 395 TeamParachuteInfo, 396 TransferParachuteLeader,
  488 FollowParachuteLeader tidak ada di routeMatch -> handleUnknown
  (log + buang payload). Format payload-nya tidak terbukti, jadi tidak
  ditebak di sini; tangkap log handleUnknown dari perangkat untuk itu.
- 397 ParachuteBecomeFree ditangani handleBREject sebagai eject bila
  physx==3 (onboard). Jalur pesawat = airline acak dari data Bermuda
  (startBattleRoyaleLifecycle), payload airtransport dikirim saat launch;
  tidak ada input leader yang mengubah Start/End, dan token JWT hanya
  membawa team (kapten/pengundang hilang di matchmaker Node).
- Bot teammate memang ada: spawnBRBots mengisi tim Match.s sampai
  teamSize (groupMode 1/2/3 -> 2/3/4), sisanya tim sendiri mulai 15.
  Drop bot aslinya mandiri: jumpFrac+dropTarget hotspot per bot.

Akar "bot langsung turun dari langit" (audit relay, 18 Des 2026):
bot memang naik pesawat di server (prepareBRBotsForPlane physx=3,
pos=pesawat; stepBRBots cabang onboard pos mengikuti jalur pesawat,
eject physx=4 tepat di jumpFrac dengan ForceTeleportFull dari posisi
pesawat, parasut physx=2 pada <=72 m di atas permukaan mendarat,
mendarat physx=0). Tetapi relayBRBots (br_bots.go:2628) MELEWATI
bot physx==3: klien tidak pernah menerima bot selama di pesawat,
terakhir melihatnya di pulau tunggu, lalu pertama kali lagi saat
sudah skydive physx=4 di titik eject -- tampak jatuh dari langit,
bukan keluar dari pesawat. Manusia tidak begitu: payload gerakan
klien physx=3 diteruskan streamMovement apa adanya. Vel bot selama
onboard nol (prepare/step onboard menolkan vel penuh), jadi tanpa
isi kecepatan pesawat klien hanya menerima lompatan posisi relay.

Patch ini (cave VA 0x595000, file offset 0x585000, alokasi 0x800,
LOAD R E filesz/memsz -> 0x585800; sesudah cave training 0x590600,
CS 0x592600, behavior 0x594600):

0. Bot onboard disiarkan dari pesawat. NOP cabang skip physx==3 di
   relayBRBots 0x4fa0e4: bot physx=3 ikut payload gerakan yang sama
   (pos=pesawat, facing=arah pesawat) tiap relay ~42 ms, seperti
   manusia onboard; bot mati (life==2) dan bot di kendaraan tetap
   dilewati, throttle jarak jauh hanya untuk physx=0 sehingga bot
   udara selalu disiarkan. Transisi eject tetap ForceTeleportFull
   physx=4 dari posisi pesawat saat itu juga.
   Kecepatan onboard diisi kecepatan pesawat (end-start)/duration
   airline di hook bot di bawah (semua bot, solo juga) agar klien
   mengekstrapolasi bot sepanjang jalur pesawat di antara relay;
   selama fase muat-scene vel tetap nol dari prepare (pesawat diam
   di titik awal) dan pos= titik awal.

1. Bot teammate mengikuti pemegang kendali. Hook di stepBRBots
   0x4f5898 (ldr d9,[bot,#0x1b8] jumpFrac, cabang onboard physx==3):
   cari manusia pertama satu tim dengan bot (proksi leader/kendali,
   karena kapten tidak sampai ke match server). Bila manusia itu masih
   onboard (session physx +0x158 == 3), jumpFrac efektif = 2.0 (bot
   ditahan di pesawat, tidak turun sendiri). Bila manusia sudah turun
   (eject manual 397 maupun eject paksa akhir jalur), dropTarget bot
   diganti ke posisi manusia (playerPos +0x210/+0x220) + offset kecil
   per slot bot dan jumpFrac efektif = 0 (bot turun tick itu juga,
   menuju titik turun pemegang kendali). Hanya groupMode>0; bot tim
   lain/solo tidak berubah.

   Perbaikan mendarat jauh (997 m, 18 Des 2026): target snapshot saat
   eject saja tidak cukup -- leader meluncur (glide) ratusan meter
   sesudah eject sedangkan bot jatuh ke titik eject dengan kecepatan
   horizontal asli hanya 19,5 (skydive) / 11,5 (parasut) m/s dan
   vy -26,5/-8,5, jadi bot mendarat dekat titik eject, leader jauh.
   Hook kedua di stepBRBotDrop 0x4e9518 (ldr d2,[bot,#0x1c0]
   dropTarget.x; bot=x0, Match=[sp,#0x98], vy=[sp,#0x38],
   kecepatan horizontal=[sp,#0x40]) memperbarui dropTarget ke posisi
   leader TIAP tick selama bot turun, menaikkan kecepatan horizontal
   menjadi clamp(jarak ke target, asli, 80) m/s, dan meng-servo vy
   ke ketinggian leader selama leader masih di udara (physx 1/2/4/15):
   vy = clamp(-(8+0,8*(botY-leaderY)), vy asli, -3,5). Bot jadi
   mengejar glide leader dan menunggu di ketinggian leader, bukan
   mendarat duluan di titik eject. Leader sudah mendarat: vy asli,
   target+kecepatan horizontal tetap mengikuti posisi leader.
   Sekalian diperbaiki: cave lama menimpa d9 (jumpFrac) dengan
   pointer Match, sehingga bot musuh/solo (tanpa manusia setim)
   jumpFrac efektifnya ~0 dan eject di awal jalur pesawat, bukan
   tersebar di jumpFrac aslinya. Kini jalur tanpa-manusia-setim
   memuat ulang jumpFrac asli persis.
2. Manusia setim mengikuti pemegang kendali. Hook bl ejectBRPlayer di
   handleBREject 0x4e4864: sesudah ejector turun, bila ejector adalah
   manusia pertama timnya, semua manusia setim yang masih onboard
   di-eject server (jalur ForceTeleportFull yang sama dengan eject
   paksa akhir penerbangan). Anggota bukan-pertama yang eject hanya
   turun sendiri (semantik BecomeFree), tidak menyeret tim.

Semua situs diverifikasi byte aslinya; binary tidak cocok / cave
terisi asing / terpatch sebagian ditolak dan tidak ada yang ditulis.
Idempotent: menjalankan pada hasil sendiri menghasilkan byte identik.
Input tidak diubah. Belum uji perangkat.

Pemakaian: patch_plane_drop_follow.py <input.so> <output.so>
           patch_plane_drop_follow.py --emit-java
"""
import hashlib
import struct
import sys

CAVE_VA = 0x595000
CAVE_OFF = 0x585000
CAVE_SIZE = 0x800
NEW_FILESZ = 0x585800
FILESZ_OK = (0x580580, 0x582600, 0x583000, 0x584600, 0x585000, 0x585800,
             0x586000)  # + spawn-ground cave 0x585800
EJECT_PLAYER = 0x4E48C0
BOT_HOOK_VA = 0x4F5898
BOT_HOOK_ORIG = 0xFD40DC29      # ldr d9,[x1,#0x1b8]
BOT_RETURN_VA = 0x4F589C
LEADER_HOOK_VA = 0x4E4864
LEADER_HOOK_ORIG = 0x94000017   # bl ejectBRPlayer
RELAY_HOOK_VA = 0x4FA0E4
RELAY_HOOK_ORIG = 0x54000060    # b.eq skip-bot (physx==3 onboard)
DROP_HOOK_VA = 0x4E9518
DROP_HOOK_ORIG = 0xFD40E002     # ldr d2,[x0,#0x1c0] dropTarget.x
DROP_RETURN_VA = 0x4E951C
NOP = 0xD503201F
# Cave versi sebelumnya: boleh ditimpa agar binary yang sudah
# terpatch plane-drop lama bisa di-upgrade. Urutan: tanpa relay
# onboard; relay onboard + snapshot target saja (997 m).
LEGACY_CAVE_SHA256 = (
    "90008d90c9f54dcfa7ba70055f9417b44853e48b90dac5b8a988f4bd5f290d17",
    "3201c9bb9f18f895ba12438b7d2ed36986aa982cecf2c59b8309523ac1bb5fa3")

EQ, NE, GE, LT, HI, LS, GT = 0, 1, 10, 11, 8, 9, 12


class Asm:
    """Assembler AArch64 minimal untuk cave ini (subset terverifikasi)."""

    def __init__(self, base):
        self.base = base
        self.words = []
        self.labels = {}
        self.fixups = []

    @property
    def pc(self):
        return self.base + 4 * len(self.words)

    def label(self, name):
        self.labels[name] = self.pc

    def emit(self, word):
        self.words.append(word & 0xFFFFFFFF)

    def _branch(self, kind, target, cond=0, rt=0):
        self.fixups.append((len(self.words), kind, target, cond, rt))
        self.emit(0)

    def b(self, target):
        self._branch("b", target)

    def bl(self, target):
        self._branch("bl", target)

    def bcond(self, cond, target):
        self._branch("bcond", target, cond)

    def cbz(self, rt, target, is64=False):
        self._branch("cbz64" if is64 else "cbz", target, 0, rt)

    def cbnz(self, rt, target, is64=False):
        self._branch("cbnz64" if is64 else "cbnz", target, 0, rt)

    # ldr/str d,[rn,#off] skala 8; ldr/str x,[rn,#off] skala 8
    def ldrd(self, rt, rn, off):
        self.emit(0xFD400000 | ((off // 8) << 10) | (rn << 5) | rt)

    def strd(self, rt, rn, off):
        self.emit(0xFD000000 | ((off // 8) << 10) | (rn << 5) | rt)

    def ldrx(self, rt, rn, off):
        self.emit(0xF9400000 | ((off // 8) << 10) | (rn << 5) | rt)

    def strx(self, rt, rn, off):
        self.emit(0xF9000000 | ((off // 8) << 10) | (rn << 5) | rt)

    def ldrb(self, rt, rn, off):
        self.emit(0x39400000 | (off << 10) | (rn << 5) | rt)

    def ldp(self, rt, rt2, rn, off):
        self.emit(0xA9400000 | (((off // 8) & 0x7F) << 15) |
                  (rt2 << 10) | (rn << 5) | rt)

    def stp(self, rt, rt2, rn, off):
        self.emit(0xA9000000 | (((off // 8) & 0x7F) << 15) |
                  (rt2 << 10) | (rn << 5) | rt)

    def ldrx_reg(self, rt, rn, rm):
        # ldr rt,[rn,rm,lsl#3]
        self.emit(0xF8607800 | (rm << 16) | (rn << 5) | rt)

    def cmp_reg(self, rn, rm, is64=True):
        self.emit((0xEB00001F if is64 else 0x6B00001F) | (rm << 16) | (rn << 5))

    def cmp_imm(self, rn, imm, is64=True):
        self.emit((0xF100001F if is64 else 0x7100001F) | (imm << 10) | (rn << 5))

    def mov_imm(self, rd, imm):
        # orr rd,xzr,#imm (imm kecil, tanpa rotasi)
        assert 0 <= imm <= 0xFFFF and imm & (imm - 1) == 0 or imm == 0
        self.emit(0xB24003E0 | (imm << 10) | rd) if imm else \
            self.emit(0xAA1F03E0 | rd)

    def mov_reg(self, rd, rm):
        self.emit(0xAA0003E0 | (rm << 16) | rd)

    def add_imm(self, rd, rn, imm):
        self.emit(0x91000000 | (imm << 10) | (rn << 5) | rd)

    def sub_imm(self, rd, rn, imm):
        self.emit(0xD1000000 | (imm << 10) | (rn << 5) | rd)

    def and_imm(self, rd, rn, imm):
        # hanya imm=3 dipakai: N=0,immr=0,imms=1
        assert imm == 3
        self.emit(0x12000400 | (rn << 5) | rd)

    def lsr_imm(self, rd, rn, shift):
        # ubfm rd,rn,#shift,#31 (32-bit)
        self.emit(0x53000000 | (shift << 16) | (31 << 10) | (rn << 5) | rd)

    def scvtf_w(self, rd, rn):
        self.emit(0x9E620000 | (rn << 5) | rd)

    def fmov_imm(self, rd, value):
        # imm8 float AArch64 untuk 1.0/2.0/4.0/6.0
        table = {1.0: 0x70, 2.0: 0x00, 4.0: 0x10, 6.0: 0x18}
        self.emit(0x1E601000 | (table[value] << 13) | rd)

    def fdiv(self, rd, rn, rm):
        self.emit(0x1E601800 | (rm << 16) | (rn << 5) | rd)

    def fcmp_reg(self, rn, rm):
        self.emit(0x1E602000 | (rm << 16) | (rn << 5))

    def fmov_zero(self, rd):
        self.emit(0x9E670000 | (31 << 5) | rd)  # fmov dd,xzr

    def fmul(self, rd, rn, rm):
        self.emit(0x1E600800 | (rm << 16) | (rn << 5) | rd)

    def fadd(self, rd, rn, rm):
        self.emit(0x1E602800 | (rm << 16) | (rn << 5) | rd)

    def fsub(self, rd, rn, rm):
        self.emit(0x1E603800 | (rm << 16) | (rn << 5) | rd)

    def movz_w(self, rd, imm):
        self.emit(0x52800000 | (imm << 5) | rd)

    def fsqrt(self, rd, rn):
        self.emit(0x1E61C000 | (rn << 5) | rd)

    def fneg(self, rd, rn):
        self.emit(0x1E614000 | (rn << 5) | rd)

    def fmov_reg(self, rd, rn):
        self.emit(0x1E604000 | (rn << 5) | rd)

    def fconst(self, rd, value):
        # konstanta bulat kecil via movz+scvtf (w15 scratch)
        self.movz_w(15, value)
        self.scvtf_w(rd, 15)

    def ret(self):
        self.emit(0xD65F03C0)

    def finish(self):
        for idx, kind, target, cond, rt in self.fixups:
            if isinstance(target, str):
                target = self.labels[target]
            pc = self.base + 4 * idx
            delta = target - pc
            assert delta % 4 == 0, (kind, hex(pc), hex(target))
            if kind in ("b", "bl"):
                imm = delta // 4
                assert -(1 << 25) <= imm < (1 << 25)
                self.words[idx] = (0x14000000 if kind == "b" else 0x94000000) \
                    | (imm & 0x3FFFFFF)
            elif kind == "bcond":
                imm = delta // 4
                assert -(1 << 18) <= imm < (1 << 18)
                self.words[idx] = 0x54000000 | ((imm & 0x7FFFF) << 5) | cond
            else:
                imm = delta // 4
                assert -(1 << 18) <= imm < (1 << 18)
                base = {"cbz": 0x34000000, "cbnz": 0x35000000,
                        "cbz64": 0xB4000000, "cbnz64": 0xB5000000}[kind]
                self.words[idx] = base | ((imm & 0x7FFFF) << 5) | rt
        return b"".join(struct.pack("<I", w) for w in self.words)


SP = 31


def build_cave():
    a = Asm(CAVE_VA)
    labels = {}

    # ---- 1. bot teammate mengikuti pemegang kendali ----
    labels["bot_follow"] = a.pc
    a.ldrx(9, SP, 0x568)             # Match (slot frame stepBRBots)
    a.cbz(9, "bot_orig", is64=True)
    # vel bot = kecepatan pesawat (airline start +0x440, end +0x458,
    # duration +0x490) agar relay onboard mengikuti jalur pesawat;
    # duration tidak sah (<=1, cerminan guard server) -> vel.x=0 saja
    # (vel.y/z sudah dinolkan step onboard sebelum hook ini).
    a.ldrd(10, 9, 0x490)             # duration
    a.fmov_imm(11, 1.0)
    a.fcmp_reg(10, 11)
    a.bcond(HI, "bot_vel")
    a.fmov_zero(10)
    a.strd(10, 1, 0x148)             # vel.x = 0
    a.b("bot_vel_done")
    a.label("bot_vel")
    for start, end, vel in ((0x440, 0x458, 0x148),
                            (0x448, 0x460, 0x150),
                            (0x450, 0x468, 0x158)):
        a.ldrd(11, 9, start)
        a.ldrd(12, 9, end)
        a.fsub(11, 12, 11)
        a.fdiv(11, 11, 10)
        a.strd(11, 1, vel)
    a.label("bot_vel_done")
    a.ldrb(10, 9, 0x423)             # groupMode
    a.cbz(10, "bot_orig")
    a.ldrb(10, 1, 5)                 # bot.team
    a.ldp(11, 12, 9, 8)              # players ptr,len
    a.mov_reg(13, 31)                # i = 0 (mov x13,xzr)
    a.label("bot_loop")
    a.cmp_reg(13, 12)
    a.bcond(GE, "bot_orig")          # tanpa manusia setim: jumpFrac asli
    a.ldrx_reg(14, 11, 13)           # session
    a.cbz(14, "bot_next", is64=True)
    a.ldrb(15, 14, 0x191)            # session.team
    a.cmp_reg(15, 10, is64=False)
    a.bcond(NE, "bot_next")
    # manusia pertama satu tim = pemegang kendali (x14)
    a.ldrb(15, 14, 0x158)            # physx
    a.cmp_imm(15, 3, is64=False)
    a.bcond(EQ, "bot_hold")
    # sudah turun: target = posisi manusia + offset slot, turun sekarang
    a.ldrd(10, 14, 0x210)            # playerPos.x
    a.ldrd(11, 14, 0x220)            # playerPos.z
    a.ldrb(15, 1, 4)                 # bot.slot
    a.and_imm(15, 15, 3)
    a.scvtf_w(12, 15)
    a.fmov_imm(13, 4.0)
    a.fmul(12, 12, 13)
    a.fmov_imm(13, 6.0)
    a.fadd(10, 10, 12)
    a.fsub(10, 10, 13)               # x += (slot&3)*4-6
    a.ldrb(15, 1, 4)
    a.lsr_imm(15, 15, 2)
    a.and_imm(15, 15, 3)
    a.scvtf_w(12, 15)
    a.fmov_imm(13, 4.0)
    a.fmul(12, 12, 13)
    a.fmov_imm(13, 6.0)
    a.fadd(11, 11, 12)
    a.fsub(11, 11, 13)               # z += ((slot>>2)&3)*4-6
    a.strd(10, 1, 0x1C0)             # dropTarget.x
    a.strd(11, 1, 0x1D0)             # dropTarget.z (y tidak dipakai drop)
    a.fmov_zero(9)                   # jumpFrac efektif 0
    a.b("bot_done")
    a.label("bot_hold")
    a.fmov_imm(9, 2.0)               # ditahan di pesawat
    a.label("bot_done")
    a.b(BOT_RETURN_VA)
    a.label("bot_orig")
    a.ldrd(9, 1, 0x1B8)              # jumpFrac asli (musuh/solo tersebar)
    a.b(BOT_RETURN_VA)
    a.label("bot_next")
    a.add_imm(13, 13, 1)
    a.b("bot_loop")

    # ---- 1b. selama turun: target+kecepatan mengikuti leader ----
    # Hook stepBRBotDrop 0x4e9518: bot=x0, Match=[sp,#0x98],
    # vy=[sp,#0x38], kecepatan horizontal=[sp,#0x40]; d0/d1 sudah
    # disimpan ke stack, x9-x15/d10-d14 bebas.
    labels["drop_follow"] = a.pc
    a.ldrx(9, SP, 0x98)              # Match
    a.cbz(9, "drop_done", is64=True)
    a.ldrb(10, 9, 0x423)             # groupMode
    a.cbz(10, "drop_done")
    a.ldrb(10, 0, 5)                 # bot.team
    a.ldp(11, 12, 9, 8)              # players ptr,len
    a.mov_reg(13, 31)
    a.label("drop_loop")
    a.cmp_reg(13, 12)
    a.bcond(GE, "drop_done")         # tanpa manusia setim: target asli
    a.ldrx_reg(14, 11, 13)           # session
    a.cbz(14, "drop_next", is64=True)
    a.ldrb(15, 14, 0x191)            # session.team
    a.cmp_reg(15, 10, is64=False)
    a.bcond(NE, "drop_next")
    # manusia pertama satu tim = pemegang kendali (x14)
    a.ldrb(15, 14, 0x158)            # physx
    a.cmp_imm(15, 3, is64=False)
    a.bcond(EQ, "drop_done")         # leader masih di pesawat: jangan kejar
    # dropTarget = posisi leader sekarang + offset slot (tiap tick)
    a.ldrd(10, 14, 0x210)            # playerPos.x
    a.ldrd(11, 14, 0x220)            # playerPos.z
    a.ldrb(15, 0, 4)                 # bot.slot
    a.and_imm(15, 15, 3)
    a.scvtf_w(12, 15)
    a.fmov_imm(13, 4.0)
    a.fmul(12, 12, 13)
    a.fmov_imm(13, 6.0)
    a.fadd(10, 10, 12)
    a.fsub(10, 10, 13)               # x += (slot&3)*4-6
    a.ldrb(15, 0, 4)
    a.lsr_imm(15, 15, 2)
    a.and_imm(15, 15, 3)
    a.scvtf_w(12, 15)
    a.fmov_imm(13, 4.0)
    a.fmul(12, 12, 13)
    a.fmov_imm(13, 6.0)
    a.fadd(11, 11, 12)
    a.fsub(11, 11, 13)               # z += ((slot>>2)&3)*4-6
    a.strd(10, 0, 0x1C0)             # dropTarget.x
    a.strd(11, 0, 0x1D0)             # dropTarget.z
    # jarak horizontal bot -> target
    a.ldrd(12, 0, 0x130)             # bot pos.x
    a.fsub(12, 10, 12)
    a.ldrd(13, 0, 0x140)             # bot pos.z
    a.fsub(13, 11, 13)
    a.fmul(12, 12, 12)
    a.fmul(13, 13, 13)
    a.fadd(12, 12, 13)
    a.fsqrt(12, 12)                  # dist
    # kecepatan horizontal = clamp(dist, asli, 80)
    a.fconst(14, 80)
    a.fcmp_reg(12, 14)
    a.bcond(LS, "drop_hspeed")
    a.fmov_reg(12, 14)
    a.label("drop_hspeed")
    a.ldrd(14, SP, 0x40)             # kecepatan horizontal asli
    a.fcmp_reg(12, 14)
    a.bcond(LS, "drop_vy_check")
    a.strd(12, SP, 0x40)
    # servo vy hanya selama leader di udara (physx 1/2/4/15)
    a.label("drop_vy_check")
    a.ldrb(15, 14, 0x158)            # physx leader (x14 utuh: d14 beda)
    a.cmp_imm(15, 4, is64=False)
    a.bcond(EQ, "drop_vy")
    a.cmp_imm(15, 2, is64=False)
    a.bcond(EQ, "drop_vy")
    a.cmp_imm(15, 1, is64=False)
    a.bcond(EQ, "drop_vy")
    a.cmp_imm(15, 15, is64=False)
    a.bcond(NE, "drop_done")         # leader di tanah: vy asli
    a.label("drop_vy")
    a.ldrd(10, 0, 0x138)             # bot pos.y
    a.ldrd(11, 14, 0x218)            # leader playerPos.y
    a.fsub(10, 10, 11)               # dy = botY - leaderY
    a.fconst(11, 4)
    a.fmul(10, 10, 11)
    a.fconst(11, 5)
    a.fdiv(10, 10, 11)               # 0,8*dy
    a.fconst(11, 8)
    a.fadd(10, 10, 11)
    a.fneg(10, 10)                   # vy kandidat = -(8+0,8*dy)
    a.ldrd(11, SP, 0x38)             # vy asli (batas tercepat)
    a.fcmp_reg(10, 11)
    a.bcond(GT, "drop_vy_cap")
    a.fmov_reg(10, 11)
    a.label("drop_vy_cap")           # batas terlambat -3,5
    a.fconst(11, 7)
    a.fconst(12, 2)
    a.fdiv(11, 11, 12)
    a.fneg(11, 11)
    a.fcmp_reg(10, 11)
    a.bcond(LS, "drop_vy_store")
    a.fmov_reg(10, 11)
    a.label("drop_vy_store")
    a.strd(10, SP, 0x38)
    a.label("drop_done")
    a.ldrd(2, 0, 0x1C0)              # instruksi asli hook
    a.b(DROP_RETURN_VA)
    a.label("drop_next")
    a.add_imm(13, 13, 1)
    a.b("drop_loop")

    while (a.pc - CAVE_VA) % 16:
        a.emit(0xD503201F)           # nop

    # ---- 2. manusia setim mengikuti pemegang kendali ----
    labels["leader_eject"] = a.pc
    a.sub_imm(SP, SP, 0xF0)  # frame morestack-aman, lokal +0x48
    a.stp(29, 30, SP, 0xE0)
    a.add_imm(29, SP, 0xE0)
    a.stp(0, 1, SP, 0x48)            # Match, ejector
    a.stp(2, 3, SP, 0x58)            # time.Time wall/ext
    a.stp(4, 5, SP, 0x68)            # time loc, reason ptr
    a.strx(6, SP, 0x78)              # reason len
    a.bl(EJECT_PLAYER)
    a.ldrx(0, SP, 0x48)
    a.ldrx(1, SP, 0x50)
    a.ldrb(9, 0, 0x423)              # groupMode
    a.cbz(9, "lead_done")
    a.ldrb(10, 1, 0x191)             # team ejector
    a.ldp(11, 12, 0, 8)              # players ptr,len
    a.mov_reg(13, 31)
    a.label("lead_find")
    a.cmp_reg(13, 12)
    a.bcond(GE, "lead_done")
    a.ldrx_reg(14, 11, 13)
    a.cbz(14, "lead_find_next", is64=True)
    a.ldrb(15, 14, 0x191)
    a.cmp_reg(15, 10, is64=False)
    a.bcond(NE, "lead_find_next")
    a.cmp_reg(14, 1)                 # manusia pertama tim == ejector?
    a.bcond(NE, "lead_done")         # bukan: anggota bebas, tidak menyeret
    a.b("lead_loop_init")
    a.label("lead_find_next")
    a.add_imm(13, 13, 1)
    a.b("lead_find")
    a.label("lead_loop_init")
    a.mov_reg(13, 31)
    a.label("lead_loop")
    a.cmp_reg(13, 12)
    a.bcond(GE, "lead_done")
    a.ldrx_reg(14, 11, 13)
    a.cbz(14, "lead_next", is64=True)
    a.cmp_reg(14, 1)
    a.bcond(EQ, "lead_next")
    a.ldrb(15, 14, 0x191)
    a.cmp_reg(15, 10, is64=False)
    a.bcond(NE, "lead_next")
    a.ldrb(15, 14, 0x158)            # physx masih onboard?
    a.cmp_imm(15, 3, is64=False)
    a.bcond(NE, "lead_next")
    # eject manusia setim ini dengan argumen waktu/alasan yang sama
    a.strx(10, SP, 0x80)
    a.stp(11, 12, SP, 0x88)
    a.stp(13, 14, SP, 0x98)
    a.ldrx(0, SP, 0x48)
    a.mov_reg(1, 14)
    a.ldp(2, 3, SP, 0x58)
    a.ldp(4, 5, SP, 0x68)
    a.ldrx(6, SP, 0x78)
    a.bl(EJECT_PLAYER)
    a.ldrx(10, SP, 0x80)
    a.ldp(11, 12, SP, 0x88)
    a.ldp(13, 14, SP, 0x98)
    a.ldrx(1, SP, 0x50)
    a.label("lead_next")
    a.add_imm(13, 13, 1)
    a.b("lead_loop")
    a.label("lead_done")
    a.ldp(29, 30, SP, 0xE0)
    a.add_imm(SP, SP, 0xF0)
    a.ret()

    data = a.finish()
    assert len(data) <= CAVE_SIZE, len(data)
    return data, labels


def branch_word(from_va, to_va, link=False):
    delta = to_va - from_va
    assert delta % 4 == 0
    return (0x94000000 if link else 0x14000000) | ((delta // 4) & 0x3FFFFFF)


def patch(data):
    if len(data) < CAVE_OFF + CAVE_SIZE:
        raise SystemExit("berkas terlalu kecil, bukan libmatchserver.so ini")
    out = bytearray(data)
    cave, labels = build_cave()

    def word_at(va):
        return struct.unpack_from("<I", out, va - 0x10000)[0]

    hooks = [
        (BOT_HOOK_VA, BOT_HOOK_ORIG,
         branch_word(BOT_HOOK_VA, labels["bot_follow"]), "bot follow hook"),
        (LEADER_HOOK_VA, LEADER_HOOK_ORIG,
         branch_word(LEADER_HOOK_VA, labels["leader_eject"], link=True),
         "leader eject hook"),
        (RELAY_HOOK_VA, RELAY_HOOK_ORIG, NOP,
         "relay onboard hook (NOP skip physx==3)"),
        (DROP_HOOK_VA, DROP_HOOK_ORIG,
         branch_word(DROP_HOOK_VA, labels["drop_follow"]),
         "drop follow hook"),
    ]
    for va, orig, new, what in hooks:
        cur = word_at(va)
        # leader hook versi lama menunjuk cave lama; terima branch lama
        # apa adanya bila cave-nya memang cave lama (di-upgrade di bawah).
        legacy_leader = (
            va == LEADER_HOOK_VA and
            hashlib.sha256(bytes(out[CAVE_OFF:CAVE_OFF + CAVE_SIZE]))
            .hexdigest() in LEGACY_CAVE_SHA256 and
            cur & 0xFC000000 == 0x94000000)
        if cur not in (orig, new) and not legacy_leader:
            raise SystemExit("%s @%#x tidak cocok: %#010x" % (what, va, cur))
        struct.pack_into("<I", out, va - 0x10000, new)

    filesz = struct.unpack_from("<Q", out, 0x108)[0]
    memsz = struct.unpack_from("<Q", out, 0x110)[0]
    if filesz not in FILESZ_OK or memsz not in FILESZ_OK:
        raise SystemExit("phdr LOAD R E tidak cocok: filesz=%#x memsz=%#x"
                         % (filesz, memsz))
    # jangan kecilkan LOAD bila cave sesudahnya (spawn-ground) sudah ada
    struct.pack_into("<Q", out, 0x108, max(filesz, NEW_FILESZ))
    struct.pack_into("<Q", out, 0x110, max(memsz, NEW_FILESZ))

    region = bytes(out[CAVE_OFF:CAVE_OFF + CAVE_SIZE])
    padded = cave + bytes(CAVE_SIZE - len(cave))
    if (region != padded and any(region) and
            hashlib.sha256(region).hexdigest() not in LEGACY_CAVE_SHA256):
        raise SystemExit("cave plane-drop terisi asing (terpatch sebagian?)")
    out[CAVE_OFF:CAVE_OFF + CAVE_SIZE] = padded
    return bytes(out), labels


def emit_java():
    cave, labels = build_cave()
    entries = [
        (LEADER_HOOK_VA - 0x10000, LEADER_HOOK_ORIG,
         branch_word(LEADER_HOOK_VA, labels["leader_eject"], link=True),
         "plane-drop leader eject hook"),
        (BOT_HOOK_VA - 0x10000, BOT_HOOK_ORIG,
         branch_word(BOT_HOOK_VA, labels["bot_follow"]),
         "plane-drop bot follow hook"),
        (RELAY_HOOK_VA - 0x10000, RELAY_HOOK_ORIG, NOP,
         "plane-drop relay onboard (NOP skip physx==3)"),
        (DROP_HOOK_VA - 0x10000, DROP_HOOK_ORIG,
         branch_word(DROP_HOOK_VA, labels["drop_follow"]),
         "plane-drop drop follow hook"),
    ]
    for off, orig, new, what in entries:
        print('            new BytePatch(%#xL, "%s", "%s", "%s"),'
              % (off, struct.pack("<I", orig).hex(),
                 struct.pack("<I", new).hex(), what))
    padded = cave + bytes(CAVE_SIZE - len(cave))
    for i in range(0, CAVE_SIZE, 512):
        chunk = padded[i:i + 512]
        if not any(chunk):
            continue
        # potong nol ekor per 16 byte agar entri ringkas
        end = len(chunk)
        while end > 16 and not any(chunk[end - 16:end]):
            end -= 16
        chunk = chunk[:end]
        print('            new BytePatch(%#xL, "%s", "%s", '
              '"plane-drop cave @%#x"),'
              % (CAVE_OFF + i, bytes(len(chunk)).hex(), chunk.hex(),
                 CAVE_OFF + i))


def main(argv):
    if len(argv) == 2 and argv[1] == "--emit-java":
        emit_java()
        return 0
    if len(argv) != 3:
        raise SystemExit(__doc__.splitlines()[-3])
    with open(argv[1], "rb") as f:
        data = f.read()
    out, labels = patch(data)
    with open(argv[2], "wb") as f:
        f.write(out)
    print("plane-drop follow: cave %#x..%#x bot=%#x leader=%#x -> %s"
          % (CAVE_VA, CAVE_VA + CAVE_SIZE, labels["bot_follow"],
             labels["leader_eject"], argv[2]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

#!/usr/bin/env python3
"""FF22LAN: perilaku bot BR — mobil, gaya campuran, LOS, jump shot, emote.

Patch libmatchserver.so (Go arm64, simbol utuh). Semua situs diverifikasi
byte aslinya; binary tidak cocok / terpatch sebagian ditolak. Idempotent:
menjalankan pada hasil sendiri menghasilkan byte identik. Hasil versi
lama (emote saja, style lama, camp 20, dan cave sebelum jump rush CS)
diterima dan ditingkatkan.

Isi:
- Kendaraan lebih sering dipakai (ambang/radius/jarak masuk/HP).
- Tabel style campuran per bot (idx%8): rush/flank/camp/rifler/clutch
  dengan oneTap 2/8 (asli 3/8) dan freestyle 4/8 (asli 2/8); jitter
  reaksi spawn diperlebar 0,85+0,05*(idx%7) -> 0,72+0,11*(idx%7).
- LOS pemilihan target: penalti terhalang 35 -> 1000 (target jelas
  selalu menang atas target terhalang), aware dekat 13,5 -> 28 dan
  jongkok 6,5 -> 12, bonus penyerang terakhir 22 -> 8, style5 12 -> 6.
- Jump shot: wrapper cave membungkus 4 situs bl stepBRBotLocomotion.
  Offset Y parabola 0,9-1,3 m selama 0,55-0,75 dtk ditambahkan SESUDAH
  locomotion dan dikurangi lagi SEBELUM locomotion berikutnya (trace
  tanah hanya menerima permukaan -0,82..+0,64 m dari pos.y, jadi offset
  tidak boleh terbawa masuk locomotion). vel.y = turunan parabola,
  physx tetap 0. Trigger: sedang menembak target, bukan jongkok/
  kendaraan; peluang per tick 3% rusher/freestyle, 1% lain (per burst
  ~0,6-1,1 dtk setara kira-kira 30-49% / 11-20%), cooldown 2,4-4,0 dtk.
  Khusus CS (MATCH_CS_BOT + mode host 15 + flag training/social/BR/
  LoneWolf mati): bot yang sedang lari rush (moveFlag=2, curSpeed>1)
  juga bisa loncat tanpa menembak, peluang 2% rusher/freestyle,
  1% lain per tick, cooldown sama — seperti player asli yang loncat
  sambil rush. BR/training tidak berubah.
  State per bot dikemas di jumpFrac (hanya dipakai drop pesawat; CS
  meresetnya tiap ronde, prepare plane menimpanya). Abort aman bila
  physx/kendaraan berubah atau pos.y berpindah eksternal (respawn/
  teleport terdeteksi dari baseY tersimpan, toleransi 0,35 m).
- Emote waiting room via cave (cmd 369).

Komposisi: cave perilaku VA 0x594600 (file offset 0x584600, alokasi
0x800, LOAD R E filesz/memsz 0x585000), sesudah cave training
0x590600-0x592600 dan cave CS 0x592600-0x594600. Terapkan sesudah
patch training/CS bila dipakai; dari binary asli juga bisa.

Env runtime: MATCH_BOT=1 wajib; MATCH_BR_BOTS=<n> opsional (0..60);
MATCH_BR_BOT_DIFFICULTY=0/1/2 pilihan UI. Tidak ada env perilaku.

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
RAND_INTN = 0x1B2A10
LOCOMOTION = 0x4F3520
CFG_CS_BOT = 0x1195FB8            # csBot (byte), sama seperti patch CS
EMOTE_HOOK_VA = 0x4F5DD4          # orr x4,xzr,#1 (awal fake-fire waiting)
EMOTE_HOOK_ORIG = 0xB24003E4
EMOTE_RETURN_VA = 0x4F5E28        # sesudah cabang fake-fire
# Situs bl stepBRBotLocomotion di stepBRBots (waiting/rescue/reset/combat).
LOCO_HOOKS = [
    (0x4F5D14, 0x97FFF603),
    (0x4F6474, 0x97FFF42B),
    (0x4F77C8, 0x97FFEF56),
    (0x4F7E88, 0x97FFEDA6),
]
# ID emote item terbukti dari server Node (level.js/LuckyWheel.js).
EMOTE_IDS = (909000002, 909000014, 909000063, 909000085, 909000094)
JUMP_MAGIC = 0x4A55


def ldr_off(word, off):
    """Ganti offset imm12 ldr d,[x27,#off] (skala 8)."""
    return (word & ~(0xFFF << 10)) | ((off // 8) << 10)


# (VA, kata asli, kata baru, keterangan, kata lama yang juga diterima)
WORD_PATCHES = [
    # --- kendaraan: ambang jarak tujuan 95/75 -> 42 (pool 0x5c78a8) ---
    (0x4F6BE4, 0xFD44B362, ldr_off(0xFD44B362, 0x8A8), "veh zone goal 95->42", ()),
    (0x4F74D0, 0xFD449362, ldr_off(0xFD449362, 0x8A8), "veh nav goal 75->42", ()),
    # --- kendaraan: radius cari 65->130 (pool 0x5c7990), 55->100 (0x5c7978) ---
    (0x4F6C10, 0xFD448360, ldr_off(0xFD448360, 0x990), "veh search r 65->130", ()),
    (0x4F74FC, 0xFD446B60, ldr_off(0xFD446B60, 0x978), "veh search r 55->100", ()),
    # --- kendaraan: jarak masuk 3.3 -> 4.5 (fmov d2,#4.5) ---
    (0x4F6C9C, 0xFD43D362, 0x1E625002, "veh enter dist 3.3->4.5", ()),
    (0x4F7594, 0xFD43D362, 0x1E625002, "veh enter dist 3.3->4.5", ()),
    # --- kendaraan: hapus pengecualian idx%3==2 (cmp x6,#2 -> #3) ---
    (0x4F74A0, 0xF10008DF, 0xF1000CDF, "veh idx%3 exclusion off", ()),
    # --- kendaraan: larangan zoneStage>=3 -> >=6 (stage maks 4 dari 5 stage) ---
    (0x4F6B50, 0xF1000CDF, 0xF10018DF, "veh zone stage block 3->6", ()),
    (0x4F742C, 0xF1000CDF, 0xF10018DF, "veh zone stage block 3->6", ()),
    # --- kendaraan: syarat HP kendaraan >120 -> >40 (cmp w7,#0x78->#0x28) ---
    (0x4F0C40, 0x7101E0FF, 0x7100A0FF, "veh hp>120 -> hp>40", ()),
    # --- gaya: jarak tempur Rusher 15->11, lain 24->16,
    #     Anchor/camp 32 -> 26 (fmov d1,#26; versi lama 20 diterima) ---
    (0x4EAF48, 0x1E65D001, 0x1E64D001, "desired range rusher 15->11", ()),
    (0x4EAF68, 0x1E671001, 0x1E661001, "desired range other 24->16", ()),
    (0x4EAF60, 0xFD444361, 0x1E675001, "desired range camp 32->26",
     (0x1E669001,)),
    # --- gaya: speed approach/flank 5.5 -> 6.0 (fmov d2,#6) ---
    (0x4EB4A0, 0x1E62D002, 0x1E631002, "combat approach speed 5.5->6", ()),
    (0x4EB1DC, 0x1E62D002, 0x1E631002, "flank steer speed 5.5->6", ()),
    # --- variasi skill: jitter reaksi spawn 0.85+0.05*(idx%7)
    #     -> 0.72+0.11*(idx%7) (pool 0x5c7620 / 0x5c7508) ---
    (0x4EC0F0, 0xFD432F62, ldr_off(0xFD432F62, 0x620), "jitter base 0.85->0.72", ()),
    (0x4EC0F8, 0xFD427763, ldr_off(0xFD427763, 0x508), "jitter step 0.05->0.11", ()),
    # --- LOS pemilihan target (findBRBotTarget.func1) ---
    (0x53F600, 0xFD444B67, 0xFD450F67,
     "LOS blocked penalty 35->1000 (ldr d7 pool 0x5c7a18)", ()),
    (0x53F3F4, 0x1E657002, 0x1E679002, "aware radius 13.5->28", ()),
    (0x53F3EC, 0x1E635002, 0x1E651002, "aware radius crouch 6.5->12", ()),
    (0x53F56C, 0x1E66D009, 0x1E641009, "last attacker bonus 22->8", ()),
    (0x53F584, 0x1E651009, 0x1E631009, "style5 bonus 12->6", ()),
]

# Tabel main.brBotStyles VA 0xd040e0, 8 entri x 16 byte
# (role i64, oneTap u8, freestyle u8, padding). Dipilih idx%8 saat spawn;
# arch squad competitive dapat menimpa role, oneTap/freestyle tetap.
# Baru: rush 2/8, flank 2/8, camp 2/8, rifler 1/8, clutch 1/8;
# oneTap 2/8 (asli 3/8), freestyle 4/8 (asli 2/8).
# (asli, versi lama, baru) per slot:
STYLE_ENTRIES = [
    ((0, 0, 0), (0, 0, 0), (0, 0, 0)),   # rush pemula
    ((1, 0, 0), (2, 0, 0), (1, 0, 0)),   # rifler pemula/normal
    ((2, 0, 1), (2, 0, 1), (2, 0, 1)),   # flank normal freestyle
    ((3, 1, 0), (3, 1, 0), (4, 0, 0)),   # camp normal
    ((4, 0, 0), (0, 0, 0), (0, 0, 1)),   # rush pintar freestyle
    ((5, 1, 0), (5, 1, 0), (2, 1, 0)),   # flank pintar oneTap
    ((4, 1, 0), (4, 1, 0), (3, 0, 1)),   # camp pintar freestyle
    ((0, 0, 1), (0, 0, 1), (5, 1, 1)),   # clutch brutal oneTap+freestyle
]
STYLE_VA = 0xD040E0

EQ, NE, HS, LO, MI, PL, HI, LS, GE, LT, GT, LE = \
    0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13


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
        assert name not in self.labels, name
        self.labels[name] = self.pc

    def emit(self, w):
        self.words.append(w & 0xFFFFFFFF)

    def fix(self, kind, target, extra=0):
        self.words.append((kind, target, extra, self.pc))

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
    def stpd(self, r1, r2, rn, off):
        self.emit(0x6D000000 | ((off // 8) << 15) | (r2 << 10) | (rn << 5) | r1)
    def ldpd(self, r1, r2, rn, off):
        self.emit(0x6D400000 | ((off // 8) << 15) | (r2 << 10) | (rn << 5) | r1)
    def addi(self, rd, rn, imm): self.emit(0x91000000 | (imm << 10) | (rn << 5) | rd)
    def subi(self, rd, rn, imm): self.emit(0xD1000000 | (imm << 10) | (rn << 5) | rd)
    def movw(self, rd, imm): self.emit(0x52800000 | (imm << 5) | rd)
    def movx(self, rd, imm): self.emit(0xD2800000 | (imm << 5) | rd)
    def movr(self, rd, rn): self.emit(0xAA0003E0 | (rn << 16) | rd)
    def cmpi(self, rn, imm): self.emit(0xF100001F | (imm << 10) | (rn << 5))
    def cmpiw(self, rn, imm): self.emit(0x7100001F | (imm << 10) | (rn << 5))
    def cmpr(self, rn, rm): self.emit(0xEB00001F | (rm << 16) | (rn << 5))
    def mulx(self, rd, rn, rm): self.emit(0x9B007C00 | (rm << 16) | (rn << 5) | rd)
    def udivx(self, rd, rn, rm): self.emit(0x9AC00800 | (rm << 16) | (rn << 5) | rd)
    def msubx(self, rd, rn, rm, ra):
        self.emit(0x9B008000 | (rm << 16) | (ra << 10) | (rn << 5) | rd)
    def andreg(self, rd, rn, rm): self.emit(0x8A000000 | (rm << 16) | (rn << 5) | rd)
    def orrreg(self, rd, rn, rm): self.emit(0xAA000000 | (rm << 16) | (rn << 5) | rd)
    def lslx(self, rd, rn, sh):
        self.emit(0xD3400000 | ((64 - sh) << 16) | ((63 - sh) << 10) | (rn << 5) | rd)
    def ubfx(self, rd, rn, lsb, width):
        self.emit(0xD3400000 | (lsb << 16) | ((lsb + width - 1) << 10)
                  | (rn << 5) | rd)
    def sbfx(self, rd, rn, lsb, width):
        self.emit(0x93400000 | (lsb << 16) | ((lsb + width - 1) << 10)
                  | (rn << 5) | rd)
    def fadd(self, rd, rn, rm): self.emit(0x1E602800 | (rm << 16) | (rn << 5) | rd)
    def fsub(self, rd, rn, rm): self.emit(0x1E603800 | (rm << 16) | (rn << 5) | rd)
    def fmul(self, rd, rn, rm): self.emit(0x1E600800 | (rm << 16) | (rn << 5) | rd)
    def fdiv(self, rd, rn, rm): self.emit(0x1E601800 | (rm << 16) | (rn << 5) | rd)
    def fabs(self, rd, rn): self.emit(0x1E60C000 | (rn << 5) | rd)
    def fcmp(self, rn, rm): self.emit(0x1E602000 | (rm << 16) | (rn << 5))
    def scvtf(self, rd, rn): self.emit(0x9E620000 | (rn << 5) | rd)
    def fcvtzs(self, rd, rn): self.emit(0x9E780000 | (rn << 5) | rd)
    def adrp(self, rd, addr):
        imm = ((addr & ~0xFFF) - (self.pc & ~0xFFF)) >> 12
        self.emit(0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd)

    def b(self, t): self.fix('b', t)
    def bl(self, t): self.fix('bl', t)
    def bcond(self, cond, t): self.fix('bcond', t, cond)
    def cbz(self, rt, t): self.fix('cbz', t, rt)
    def cbnz(self, rt, t): self.fix('cbnz', t, rt)
    def ldrdlit(self, rt, t): self.fix('ldrdlit', t, rt)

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
            elif kind in ('cbz', 'cbnz'):
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
                base = 0xB4000000 if kind == 'cbz' else 0xB5000000
                word = base | (((off >> 2) & 0x7FFFF) << 5) | extra
            elif kind == 'addlabel':
                word = 0x91000000 | ((addr & 0xFFF) << 10) | (extra << 5) | extra
            elif kind == 'ldrdlit':
                assert off % 4 == 0 and -(1 << 20) <= off < (1 << 20)
                word = 0x5C000000 | (((off >> 2) & 0x7FFFF) << 5) | extra
            else:
                raise AssertionError(kind)
            out += struct.pack('<I', word)
        return bytes(out)


def build_cave(legacy=False, cs_jump=True, emote_mod_fix=True):
    """Cave emote waiting room + wrapper jump shot.

    Emote: masuk via b dari 0x4f5dd4 (cabang waitingEmoteAt, peluang 1/3
    tiap timer 4,5-10,5 dtk). Konteks stepBRBots: bot=[sp,#0x490],
    m=[sp,#0x568]. Payload cmd 369 sama persis handleEmote manusia:
    [ent u32][emoteID u32][EffIdx u8=0][IsLooping u8=0], kirim ke semua
    session manusia via sendVarAll(m, 369, payload, 10, 10, 1).
    Fake-fire asli dilewati (lompat ke 0x4f5e28). Frame emote/jump
    diperbesar (morestack arg-area aman, v2.6.0); cave lama dikenali
    terpisah lewat build_cave(legacy=True) agar bisa ditingkatkan.

    Jump: wrapper menggantikan 4 situs bl stepBRBotLocomotion
    (x0=m, x1=bot, d0/d1=arah XZ, d2=speed, w2=moveFlag, w3, d3=dt,
    w4). State dikemas di bot.jumpFrac (+0x1b8):
      magic16<<48 | cooldown12<<36 | dur10<<26 | elapsed10<<16 | baseYq16
    baseYq = round(baseY*20) bertanda. offset(t)=amp*4*u*(1-u),
    u=elapsed/dur, amp=0,9+(dur-550)*0,002 (0,9-1,3 m, dur 550-750 ms).
    """
    cs_jump = cs_jump and not legacy   # cave legacy harus persis lama
    emote_mod_fix = emote_mod_fix and not legacy
    a = Asm(CAVE_VA)
    SP = 31

    # ---------- emote ----------
    # frame 0x80, payload sp+0x48, m sp+0x58 (legacy: 0x40/0x10/0x20)
    EMOTE_FRAME = 0x40 if legacy else 0x80
    PAYLOAD = 0x10 if legacy else 0x48
    M_SLOT = 0x20 if legacy else 0x58
    a.label('emote')
    a.ldrx(8, SP, 0x490)          # bot
    a.ldrx(9, SP, 0x568)          # m
    a.frame(EMOTE_FRAME)
    a.strx(9, SP, M_SLOT)         # simpan m
    a.ldrw(10, 8, 0)              # ent
    a.strw(10, SP, PAYLOAD)       # payload[0:4]
    a.ldrx(10, 8, 0x10)           # idx
    a.movx(11, len(EMOTE_IDS))
    if emote_mod_fix:
        # Encoding lama salah: 0x9ac00c00/0x9b000000 adalah
        # sdiv/madd, bukan udiv/msub, jadi indeks tabel emote
        # lama = idx+5*(idx/5), membaca di luar tabel ID.
        a.udivx(12, 10, 11)
        a.msubx(10, 12, 11, 10)   # idx % 5
    else:
        a.emit(0x9AC00C00 | (11 << 16) | (10 << 5) | 12)
        a.emit(0x9B000000 | (12 << 16) | (10 << 10) | (11 << 5) | 10)
    a.adrp(12, CAVE_VA)           # tabel di halaman cave yang sama
    # add x12,x12,#(emote_ids & 0xfff) — offset tetap layout lama
    a.fix('addlabel', 'emote_ids', 12)
    if emote_mod_fix:
        # Encoding lama 0xb8604000 bukan ldr register-offset
        # berskala; yang benar 0xb8607800 (lsl #2).
        a.emit(0xB8607800 | (10 << 16) | (12 << 5) | 10)
    else:
        a.emit(0xB8604000 | (10 << 16) | (12 << 5) | 10)
    a.strw(10, SP, PAYLOAD + 4)   # payload[4:8] emoteID
    a.strh(31, SP, PAYLOAD + 8)   # payload[8:10] EffIdx=0 IsLooping=0
    a.ldrx(0, SP, M_SLOT)         # m
    a.movw(1, 369)                # CmdEmote
    a.addi(2, SP, PAYLOAD)        # payload
    a.movx(3, 10)
    a.movx(4, 10)
    a.movx(5, 1)
    a.bl(SEND_VAR_ALL)
    a.unframe(EMOTE_FRAME)
    a.b(EMOTE_RETURN_VA)
    a.label('emote_ids')
    a.words.append(('data', b''.join(struct.pack('<I', e) for e in EMOTE_IDS)))
    for _ in range(4):
        a.words.append(('skip',))
    a.emit(0x00000000)              # padding nol (tak pernah dieksekusi)

    # ---------- jump shot wrapper ----------
    # Slot frame 0xf0 (legacy 0xa0): semua slot +0x50 dari legacy --
    # 0x50 bot, 0x58 m, 0x60 x2, 0x68 x3, 0x70 x4, 0x78 dtMs,
    # 0x80 elapsed, 0x88 dur, 0x90 cooldown, 0x98 baseYq,
    # stpd/ldpd d0/d1 0xa0, d2/d3 0xb0, 0xc0 p, 0xe0 x29/x30.
    SLOT = 0x00 if legacy else 0x50
    JUMP_FRAME = 0xA0 if legacy else 0xF0
    BOT, M, A2, A3, A4 = SLOT + 0x00, SLOT + 0x08, SLOT + 0x10, SLOT + 0x18, SLOT + 0x20
    DTMS, ELAP, DUR, COOL, BASEQ, P = (SLOT + 0x28, SLOT + 0x30, SLOT + 0x38,
                                       SLOT + 0x40, SLOT + 0x48, SLOT + 0x70)
    D01, D23 = SLOT + 0x50, SLOT + 0x60

    def store_state():
        # x16 = magic<<48 | cool<<36 | dur<<26 | elap<<16 | (baseYq & 0xffff)
        a.emit(0xD2C00000 | (JUMP_MAGIC << 5) | 16)      # mov x16,#magic,lsl48
        a.ldrx(17, SP, COOL)
        a.lslx(17, 17, 36)
        a.orrreg(16, 16, 17)
        a.ldrx(17, SP, DUR)
        a.lslx(17, 17, 26)
        a.orrreg(16, 16, 17)
        a.ldrx(17, SP, ELAP)
        a.lslx(17, 17, 16)
        a.orrreg(16, 16, 17)
        a.ldrx(17, SP, BASEQ)
        a.movx(9, 0xFFFF)
        a.andreg(17, 17, 9)
        a.orrreg(16, 16, 17)
        a.ldrx(17, SP, BOT)
        a.strx(16, 17, 0x1B8)                            # jumpFrac

    def calc_offset():
        # keluar d6=offset, d7=vel.y dari slot ELAP/DUR; rusak d0-d5
        a.ldrx(16, SP, ELAP)
        a.scvtf(0, 16)                                   # elapsed
        a.ldrx(16, SP, DUR)
        a.scvtf(1, 16)                                   # dur
        a.fdiv(2, 0, 1)                                  # u
        a.subi(16, 16, 550)
        a.scvtf(3, 16)
        a.ldrdlit(4, 'const_0002')
        a.fmul(3, 3, 4)
        a.ldrdlit(4, 'const_09')
        a.fadd(3, 3, 4)                                  # amp
        a.ldrdlit(4, 'const_1')
        a.fsub(5, 4, 2)                                  # 1-u
        a.fmul(6, 2, 5)
        a.ldrdlit(4, 'const_4')
        a.fmul(6, 6, 4)
        a.fmul(6, 6, 3)                                  # offset
        a.fadd(5, 2, 2)
        a.ldrdlit(4, 'const_1')
        a.fsub(5, 4, 5)                                  # 1-2u
        a.fmul(7, 3, 5)
        a.ldrdlit(4, 'const_4000')
        a.fmul(7, 7, 4)
        a.fdiv(7, 7, 1)                                  # vel.y

    def save_baseq():
        # baseYq = trunc(pos.y*20); rusak x16/x17,d0/d1
        a.ldrx(16, SP, BOT)
        a.ldrd(0, 16, 0x138)
        a.ldrdlit(1, 'const_20')
        a.fmul(0, 0, 1)
        a.fcvtzs(16, 0)
        a.strx(16, SP, BASEQ)

    def apply_offset():
        # pos.y += d6; vel.y = d7
        a.ldrx(16, SP, BOT)
        a.ldrd(0, 16, 0x138)
        a.fadd(0, 0, 6)
        a.strd(0, 16, 0x138)
        a.strd(7, 16, 0x150)

    a.label('jump_wrap')
    a.frame(JUMP_FRAME)
    a.strx(1, SP, BOT)
    a.strx(0, SP, M)
    a.strx(2, SP, A2)
    a.strx(3, SP, A3)
    a.strx(4, SP, A4)
    a.stpd(0, 1, SP, D01)
    a.stpd(2, 3, SP, D23)
    a.ldrdlit(4, 'const_1000')
    a.fmul(4, 3, 4)
    a.fcvtzs(16, 4)                                      # dtMs
    a.cmpi(16, 1)
    a.bcond(GE, 'jw_dt_lo')
    a.movx(16, 1)
    a.label('jw_dt_lo')
    a.cmpi(16, 200)
    a.bcond(LE, 'jw_dt_ok')
    a.movx(16, 200)
    a.label('jw_dt_ok')
    a.strx(16, SP, DTMS)
    # muat/decode state
    a.ldrx(17, SP, BOT)
    a.ldrx(16, 17, 0x1B8)
    a.ubfx(17, 16, 48, 16)
    a.movx(9, JUMP_MAGIC)
    a.cmpr(17, 9)
    a.bcond(NE, 'jw_init')
    a.ubfx(17, 16, 36, 12)
    a.strx(17, SP, COOL)
    a.ubfx(17, 16, 26, 10)
    a.strx(17, SP, DUR)
    a.ubfx(17, 16, 16, 10)
    a.strx(17, SP, ELAP)
    a.sbfx(17, 16, 0, 16)
    a.strx(17, SP, BASEQ)
    a.b('jw_pre')
    a.label('jw_init')
    # cooldown awal 800+(idx*173)%2000 agar bot tidak sinkron
    a.ldrx(17, SP, BOT)
    a.ldrx(16, 17, 0x10)                                 # idx
    a.movx(17, 173)
    a.mulx(16, 16, 17)
    a.movx(17, 2000)
    a.udivx(9, 16, 17)
    a.msubx(16, 9, 17, 16)
    a.addi(16, 16, 800)
    a.strx(16, SP, COOL)
    a.movx(16, 550)
    a.strx(16, SP, DUR)
    a.strx(16, SP, ELAP)                                 # elapsed=dur: nonaktif
    a.strx(31, SP, BASEQ)
    # --- sebelum locomotion: kurangi offset lama ---
    a.label('jw_pre')
    a.ldrx(16, SP, ELAP)
    a.ldrx(17, SP, DUR)
    a.cmpr(16, 17)
    a.bcond(GE, 'jw_call')                               # tidak aktif
    a.cbz(16, 'jw_call')
    a.ldrx(17, SP, BOT)
    a.ldrb(16, 17, 0x1A8)                                # physx
    a.cbnz(16, 'jw_abort')
    a.ldrh(16, 17, 0x1F4)                                # vehicleID
    a.cbnz(16, 'jw_abort')
    calc_offset()                                        # d6=offset lama
    a.ldrx(17, SP, BOT)
    a.ldrd(0, 17, 0x138)                                 # pos.y
    a.ldrx(16, SP, BASEQ)
    a.scvtf(1, 16)
    a.ldrdlit(2, 'const_005')
    a.fmul(1, 1, 2)                                      # baseY
    a.fsub(3, 0, 6)
    a.fsub(3, 3, 1)
    a.fabs(3, 3)
    a.ldrdlit(2, 'const_035')
    a.fcmp(3, 2)
    a.bcond(HI, 'jw_abort')                              # teleport/respawn
    a.fsub(0, 0, 6)
    a.strd(0, 17, 0x138)                                 # pos.y kembali ke tanah
    a.b('jw_call')
    a.label('jw_abort')
    a.ldrx(16, SP, DUR)
    a.strx(16, SP, ELAP)
    a.movx(16, 1200)
    a.strx(16, SP, COOL)
    # --- panggil locomotion asli ---
    a.label('jw_call')
    store_state()
    a.ldrx(0, SP, M)
    a.ldrx(1, SP, BOT)
    a.ldrx(2, SP, A2)
    a.ldrx(3, SP, A3)
    a.ldrx(4, SP, A4)
    a.ldpd(0, 1, SP, D01)
    a.ldpd(2, 3, SP, D23)
    a.bl(LOCOMOTION)
    # --- sesudah locomotion ---
    a.ldrx(17, SP, BOT)
    a.ldrb(16, 17, 0x1A8)
    a.cbnz(16, 'jw_clear')
    a.ldrh(16, 17, 0x1F4)
    a.cbnz(16, 'jw_clear')
    a.ldrx(16, SP, ELAP)
    a.ldrx(17, SP, DUR)
    a.cmpr(16, 17)
    a.bcond(GE, 'jw_idle')
    a.cbz(16, 'jw_idle')
    # aktif: majukan fase
    a.ldrx(17, SP, DTMS)
    a.emit(0x8B000000 | (17 << 16) | (16 << 5) | 16)     # add x16,x16,x17
    a.strx(16, SP, ELAP)
    a.ldrx(17, SP, DUR)
    a.cmpr(16, 17)
    a.bcond(LT, 'jw_apply')
    # selesai: pos.y sudah di tanah, vel dari locomotion; set cooldown
    a.strx(17, SP, ELAP)
    a.ldrx(17, SP, BOT)
    a.ldrx(16, 17, 0x10)                                 # idx
    a.movx(17, 271)
    a.mulx(16, 16, 17)
    a.ldrx(17, SP, DUR)
    a.emit(0x8B000000 | (17 << 16) | (16 << 5) | 16)
    a.movx(17, 1600)
    a.udivx(9, 16, 17)
    a.msubx(16, 9, 17, 16)
    a.addi(16, 16, 2400)                                 # cooldown 2,4-4,0 dtk
    a.strx(16, SP, COOL)
    a.b('jw_ret')
    a.label('jw_apply')
    save_baseq()
    calc_offset()
    apply_offset()
    a.b('jw_ret')
    a.label('jw_clear')
    a.ldrx(16, SP, DUR)
    a.strx(16, SP, ELAP)
    a.movx(16, 1200)
    a.strx(16, SP, COOL)
    a.b('jw_ret')
    # --- nonaktif: cooldown + trigger ---
    a.label('jw_idle')
    a.ldrx(16, SP, COOL)
    a.ldrx(17, SP, DTMS)
    a.emit(0xCB000000 | (17 << 16) | (16 << 5) | 16)     # sub x16,x16,x17
    a.cmpi(16, 0)
    a.bcond(GT, 'jw_cooling')
    a.strx(31, SP, COOL)
    a.ldrx(17, SP, BOT)
    a.ldrb(16, 17, 0x4E8)                                # firing
    a.cbz(16, 'jw_cs_rush' if cs_jump else 'jw_ret')
    a.ldrw(16, 17, 0x418)                                # targetEnt
    a.cbz(16, 'jw_ret')
    a.ldrb(16, 17, 0x1A9)                                # moveFlag
    a.cmpiw(16, 1)
    a.bcond(EQ, 'jw_ret')                                # jongkok: jangan
    a.label('jw_pchance')
    a.movx(16, 10)                                       # peluang 1%/tick
    a.ldrx(9, 17, 0x2C0)                                 # arch
    a.cbz(9, 'jw_p30')
    a.ldrb(9, 17, 0x2C9)                                 # freestyle
    a.cbz(9, 'jw_roll')
    a.label('jw_p30')
    a.movx(16, 30)                                       # rusher/freestyle 3%
    a.label('jw_roll')
    a.strx(16, SP, P)
    a.movx(0, 1000)
    a.bl(RAND_INTN)
    a.ldrx(17, SP, P)
    a.cmpr(0, 17)
    a.bcond(GE, 'jw_ret')                                # gagal: coba tick lain
    a.movx(0, 201)
    a.bl(RAND_INTN)
    a.addi(16, 0, 550)                                   # dur 550-750 ms
    a.strx(16, SP, DUR)
    a.ldrx(16, SP, DTMS)
    a.strx(16, SP, ELAP)
    save_baseq()
    calc_offset()
    apply_offset()
    a.b('jw_ret')
    if cs_jump:
        # --- CS rush: loncat sambil lari tanpa menembak ---
        # Hanya match CS (predikat sama patch CS), moveFlag=2 (lari),
        # curSpeed>1. Peluang 2% rusher/freestyle, 1% lain per tick.
        a.label('jw_cs_rush')
        a.ldrx(17, SP, BOT)
        a.ldrb(16, 17, 0x1A9)                            # moveFlag
        a.cmpiw(16, 2)
        a.bcond(NE, 'jw_ret')                            # bukan lari
        a.ldrd(0, 17, 0x1B0)                             # curSpeed
        a.ldrdlit(1, 'const_1')
        a.fcmp(0, 1)
        a.bcond(LS, 'jw_ret')                            # kecepatan <=1
        a.adrp(16, CFG_CS_BOT)
        a.ldrb(16, 16, CFG_CS_BOT & 0xFFF)
        a.cbz(16, 'jw_ret')                              # MATCH_CS_BOT mati
        a.ldrx(17, SP, M)
        for off in (0x410, 0x420, 0x421, 0x422):
            a.ldrb(16, 17, off)
            a.cbnz(16, 'jw_ret')                         # training/social/BR/LW
        a.ldrx(16, 17, 0)                                # host session
        a.cbz(16, 'jw_ret')
        a.ldrw(16, 16, 0xF4)                             # host game_mode
        a.cmpiw(16, 15)
        a.bcond(NE, 'jw_ret')
        a.movx(16, 10)                                   # peluang 1%/tick
        a.ldrx(17, SP, BOT)
        a.ldrx(9, 17, 0x2C0)                             # arch
        a.cbz(9, 'jw_cs_p20')
        a.ldrb(9, 17, 0x2C9)                             # freestyle
        a.cbz(9, 'jw_cs_roll')
        a.label('jw_cs_p20')
        a.movx(16, 20)                                   # rusher/freestyle 2%
        a.label('jw_cs_roll')
        a.strx(16, SP, P)
        a.movx(0, 1000)
        a.bl(RAND_INTN)
        a.ldrx(17, SP, P)
        a.cmpr(0, 17)
        a.bcond(GE, 'jw_ret')
        a.movx(0, 201)
        a.bl(RAND_INTN)
        a.addi(16, 0, 550)                               # dur 550-750 ms
        a.strx(16, SP, DUR)
        a.ldrx(16, SP, DTMS)
        a.strx(16, SP, ELAP)
        save_baseq()
        calc_offset()
        apply_offset()
        a.b('jw_ret')
    a.label('jw_cooling')
    a.strx(16, SP, COOL)
    a.label('jw_ret')
    store_state()
    a.unframe(JUMP_FRAME)
    a.emit(0xD65F03C0)                                   # ret

    # ---------- konstanta double ----------
    while (a.pc - CAVE_VA) % 8:
        a.nop() if hasattr(a, 'nop') else a.emit(0xD503201F)
    for name, value in (('const_09', 0.9), ('const_0002', 0.002),
                        ('const_1', 1.0), ('const_4', 4.0),
                        ('const_4000', 4000.0), ('const_20', 20.0),
                        ('const_005', 0.05), ('const_035', 0.35),
                        ('const_1000', 1000.0)):
        a.label(name)
        a.words.append(('data', struct.pack('<d', value)))
        a.words.append(('skip',))

    code = a.resolve()
    return code, a.labels


def branch_word(from_va, to_va, link=False):
    off = to_va - from_va
    assert off % 4 == 0 and -(1 << 27) <= off < (1 << 27)
    return (0x94000000 if link else 0x14000000) | ((off >> 2) & 0x3FFFFFF)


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

    cave, labels = build_cave()
    assert len(cave) <= CAVE_SIZE, len(cave)
    region = bytes(out[CAVE_OFF:CAVE_OFF + CAVE_SIZE])
    if region[:len(cave)] == cave and not any(region[len(cave):]):
        pass  # sudah hasil baru (idempotent)
    elif not any(region):
        pass  # cave kosong: binary asli/training/CS
    else:
        # Cave lama dikenali TERPISAH: hasil penuh sebelum jump rush
        # CS, hasil penuh frame emote/jump lama, atau emote+ID saja
        # di awal sisanya nol. Semuanya ditingkatkan ke cave baru;
        # selain itu ditolak.
        prev_cave, _prev_labels = build_cave(cs_jump=False,
                                             emote_mod_fix=False)
        prev_full = (region[:len(prev_cave)] == prev_cave
                     and not any(region[len(prev_cave):]))
        legacy_cave, legacy_labels = build_cave(legacy=True)
        old_len = legacy_labels['jump_wrap'] - CAVE_VA
        legacy_full = (region[:len(legacy_cave)] == legacy_cave
                       and not any(region[len(legacy_cave):]))
        legacy_emote = (region[:old_len] == legacy_cave[:old_len]
                        and not any(region[old_len:]))
        if not (prev_full or legacy_full or legacy_emote):
            raise SystemExit('cave perilaku tidak cocok (terpatch sebagian?)')

    sites = list(WORD_PATCHES)
    sites.append((EMOTE_HOOK_VA, EMOTE_HOOK_ORIG,
                  branch_word(EMOTE_HOOK_VA, CAVE_VA), 'emote hook -> cave', ()))
    for va, orig in LOCO_HOOKS:
        sites.append((va, orig,
                      branch_word(va, labels['jump_wrap'], link=True),
                      'locomotion -> jump wrapper', ()))
    for va, orig, new, desc, legacy in sites:
        cur = getw(va)
        if cur == new:
            continue
        if cur != orig and cur not in legacy:
            raise SystemExit('situs %#x (%s) tidak cocok: %#010x, '
                             'diharapkan %#010x/%#010x'
                             % (va, desc, cur, orig, new))
        setw(va, new)

    for i, (orig, old, new) in enumerate(STYLE_ENTRIES):
        va = STYLE_VA + i * 16
        off = va - 0x10000
        role, = struct.unpack_from('<q', out, off)
        cur = (role, out[off + 8], out[off + 9])
        if any(out[off + 10:off + 16]):
            raise SystemExit('style slot %d padding tidak nol' % i)
        if cur == new:
            continue
        if cur != orig and cur != old:
            raise SystemExit('style slot %d tidak cocok: %r, diharapkan '
                             '%r/%r/%r' % (i, cur, orig, old, new))
        struct.pack_into('<q', out, off, new[0])
        out[off + 8] = new[1]
        out[off + 9] = new[2]

    out[CAVE_OFF:CAVE_OFF + CAVE_SIZE] = cave + bytes(CAVE_SIZE - len(cave))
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
    sys.exit(main(sys.argv))

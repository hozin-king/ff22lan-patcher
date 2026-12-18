#!/usr/bin/env python3
"""FF22LAN BR/ranked bot difficulty patch for libmatchserver.so (arm64, Go).

Root cause (disassembly-verified, see README.md): MATCH_BR_BOT_DIFFICULTY
is parsed by loadConfig (clampIntEnv default=1, min=0, max=2 -> cfg+0x70)
but ServerBootstrap never sets it, so bots run at difficulty 1. The ONLY
consumer of cfg+0x70 in the whole binary is stepBRBots+0x3bcc (0x4f871c),
where it selects the base hit chance 0.22/0.34/0.48 and the headshot
denominator (6, or 10 at difficulty 2). Ranked (match+0xf8==2) with >=3
alive bumps difficulty +1 (cap 2) for that shot.

Balance note (18 Dec 2026): in the shipped final build the two sites
0x4f871c (force difficulty) and 0x4f8768 (diff-2 hit chance) are
REVERTED so the in-app UI difficulty selector keeps working. Preset
"pintar" therefore must NOT rely on them: its humanised balance lives in
independent sites (reaction, armor cap, oneTap multiplier, damage roll,
headshot denominator, aim step, shot interval, burst, burst pause,
reload) that apply at ANY UI difficulty. The two difficulty sites are
still patched here for standalone use (pintar hit base 0.42, not the old
0.625) and may be reverted by the integrator without losing balance.

Presets:
  pintar  humanised smart: reaction jitter*260+Intn(200) ms (jitter
          0.72-1.38 with behavior patch => ~187-558 ms; was 136-226),
          hit base diff2 0.42, armor hit cap 0.57->0.52, oneTap hit
          x0.86->x0.78, damage roll 12-19 -> 10-15, headshot denom
          6/10 -> 10/14 (oneTap halves to 5/7), aim step 0.25->0.1875,
          shot interval 190->230 ms, burst 3-6 -> 2-4, burst pause
          480+Intn(620) -> 650+Intn(750) (oneTap 490+Intn(350) ->
          650+Intn(500)), reload 2.0->2.4 s, heal <=65% HP, gloo
          cooldown 8-12 s, strafe flip 1.4-2.3 s, view 72/80.
  brutal  unchanged menace: hit 0.75, reaction ~82-122 ms, shot
          interval 120 ms, burst 6-11, headshot 1/5 at diff2, aim
          step 0.5, view 80/96 cap 110, loot 130/64, reload 1.0 s,
          gloo 4-6 s, strafe 0.8-1.3 s. Sites only pintar softens
          return to ORIGINAL values under brutal.

Every site defines BOTH presets, so pintar<->brutal switching is clean
and idempotent. Current bytes must be original, either preset, or a
listed legacy value (old pintar reaction/hit); anything else refuses
the whole patch and nothing is written. Rodata float constants are
shared/deduplicated, so no rodata byte is touched: sites become
fmov-immediate or ldr of another pre-existing constant in page 0x5c7000.
VA == file offset + 0x10000 (verified per site).

Usage:
  patch_ranked_bot.py <preset:pintar|brutal> <libmatchserver.so> [output.so]
Default output: <input>.<preset>.so (input is never modified).
"""
import hashlib
import sys

# va, original_hex, pintar_hex, brutal_hex, description, legacy_hexes
PATCHES = [
    (0x4f871c, "60db47f9", "e0037fb2", "e0037fb2",
     "force difficulty=2 (was ldr cfg MATCH_BR_BOT_DIFFICULTY)", ()),
    (0x4f8768, "60df42fd", "60cb42fd", "00106d1e",
     "hit chance base diff2 0.48 -> 0.42/0.75", ("00906c1e",)),
    (0x4f6348, "61e344fd", "61eb44fd", "61b744fd",
     "reaction scale 230 -> 260/96 ms", ("61d744fd",)),
    (0x4f6334, "401580d2", "001980d2", "000580d2",
     "reaction rand Intn(170) -> 200/40", ("400b80d2",)),
    (0x4f87f8, "61f342fd", "61e342fd", "61f342fd",
     "armor hit cap 0.57 -> 0.52 (brutal: asli)", ()),
    (0x4f88e8, "613343fd", "611743fd", "613343fd",
     "oneTap hit mult 0.86 -> 0.78 (brutal: asli)", ()),
    (0x4f890c, "e0037db2", "e0077fb2", "e0037db2",
     "damage roll Intn(8) -> Intn(6) (brutal: asli)", ()),
    (0x4f8924, "02300091", "02280091", "02300091",
     "damage roll base 12 -> 10 (brutal: asli)", ()),
    (0x4f8954, "e2077fb2", "420180d2", "e2077fb2",
     "headshot denom base 6 -> 10 (brutal: asli)", ()),
    (0x4f8958, "430180d2", "c30180d2", "a30080d2",
     "headshot denom diff2 10 -> 14/5", ()),
    (0x4f8628, "04106a1e", "0410691e", "04106c1e",
     "aim turn step 0.25 -> 0.1875/0.5 (fire)", ()),
    (0x4f83dc, "04106a1e", "0410691e", "04106c1e",
     "aim turn step 0.25 -> 0.1875/0.5 (acquire)", ()),
    (0x4f6f58, "04106a1e", "0410691e", "04106c1e",
     "aim turn step 0.25 -> 0.1875/0.5 (combat)", ()),
    (0x4f6efc, "04106a1e", "0410691e", "04106c1e",
     "aim turn step 0.25 -> 0.1875/0.5 (combat2)", ()),
    (0x4f818c, "037085d2", "03b090d2", "03c081d2",
     "shot interval 190ms lo -> 230/120ms lo", ()),
    (0x4f8190, "636aa1f2", "a3b6a1f2", "e3e4a0f2",
     "shot interval hi", ()),
    (0x4eab7c, "e0037eb2", "e00740b2", "e0077fb2",
     "burst rand Intn(4) -> Intn(3)/Intn(6)", ()),
    (0x4eab84, "010c0091", "01080091", "01180091",
     "burst base 3 -> 2/6", ()),
    (0x4f82ec, "804d80d2", "c05d80d2", "804d80d2",
     "burst pause rand Intn(620) -> Intn(750) (brutal: asli)", ()),
    (0x4f82f4, "01800791", "01280a91", "01800791",
     "burst pause base 480 -> 650 ms (brutal: asli)", ()),
    (0x4f8300, "c02b80d2", "803e80d2", "c02b80d2",
     "oneTap pause rand Intn(350) -> Intn(500) (brutal: asli)", ()),
    (0x4f8308, "01a80791", "01280a91", "01a80791",
     "oneTap pause base 490 -> 650 ms (brutal: asli)", ()),
    (0x4f8354, "038092d2", "030083d2", "034099d2",
     "reload 2.0s lo -> 2.4/1.0s lo", ()),
    (0x4f8358, "a3e6aef2", "a3e1b1f2", "4373a7f2",
     "reload hi", ()),
    (0x4e976c, "e80680d2", "280880d2", "680980d2",
     "medkit threshold hp 55% -> 65/75%", ()),
    (0x4f2c70, "20ee82d2", "20f481d2", "20fa80d2",
     "gloo cooldown rand Intn(6001) -> 4001/2001", ()),
    (0x4f2c78, "01dc85d2", "01e883d2", "01f481d2",
     "gloo cooldown base 12000 -> 8000/4000 ms", ()),
    (0x4eb3b0, "80a280d2", "807080d2", "803e80d2",
     "strafe flip rand Intn(1300) -> 900/500", ()),
    (0x4eb3b8, "01b01d91", "01e01591", "01800c91",
     "strafe flip base 1900 -> 1400/800 ms", ()),
    (0x4eb31c, "406a80d2", "406a80d2", "003280d2",
     "freestyle strafe rand Intn(850) -> 850/400", ()),
    (0x4eb324, "01181591", "01181591", "01f00a91",
     "freestyle strafe base 1350 -> 1350/700 ms", ()),
    (0x53f3c8, "617344fd", "618f44fd", "619f44fd",
     "view range 60 -> 72/80", ()),
    (0x53f3bc, "618f44fd", "619f44fd", "61b744fd",
     "view range flagged 72 -> 80/96", ()),
    (0x53f350, "63a344fd", "63a344fd", "63c344fd",
     "target dist cap 85 -> 85/110", ()),
    (0x4ea47c, "01b0661e", "0150671e", "0190671e",
     "wantsFight style4 dist 21 -> 26/28", ()),
    (0x4ea4b8, "0110671e", "01d0671e", "01f0671e",
     "wantsFight style5 dist 24 -> 30/31", ()),
    (0x4e9ed0, "60c344fd", "60c344fd", "60cb44fd",
     "loot radius unarmed 110 -> 110/130", ()),
    (0x4e9edc, "606344fd", "606344fd", "607f44fd",
     "loot radius armed 48 -> 48/64", ()),
]

VA_TO_OFF = -0x10000


def main(argv):
    if len(argv) not in (3, 4) or argv[1] not in ("pintar", "brutal"):
        print(__doc__)
        return 2
    preset, src = argv[1], argv[2]
    dst = argv[3] if len(argv) == 4 else f"{src}.{preset}.so"
    idx = 2 if preset == "pintar" else 3
    with open(src, "rb") as f:
        data = bytearray(f.read())
    if len(data) < 0x53F700:
        print("REFUSE: binary terlalu kecil, bukan libmatchserver.so dikenal")
        return 1
    print(f"preset {preset}  input {src} sha256={hashlib.sha256(data).hexdigest()}")
    applied = already = 0
    for row in PATCHES:
        va, orig = row[0], bytes.fromhex(row[1])
        target = bytes.fromhex(row[idx])
        known = {orig, bytes.fromhex(row[2]), bytes.fromhex(row[3])}
        known |= {bytes.fromhex(h) for h in row[5]}
        off = va + VA_TO_OFF
        cur = bytes(data[off:off + 4])
        if cur == target:
            already += 1
            print(f"  {va:#x} already {preset}: {row[4]}")
            continue
        if cur not in known:
            print(f"REFUSE {va:#x}: expected one of "
                  f"{sorted(k.hex() for k in known)}, found {cur.hex()} ({row[4]})")
            return 1
        data[off:off + 4] = target
        applied += 1
        print(f"  {va:#x} {cur.hex()} -> {target.hex()}  {row[4]}")
    with open(dst, "wb") as f:
        f.write(data)
    print(f"output {dst} sha256={hashlib.sha256(data).hexdigest()} "
          f"applied={applied} already={already}")
    print("REMINDER: env MATCH_BOT=1 still required. Sites 0x4f871c/"
          "0x4f8768 may be reverted by the integrator for the UI "
          "difficulty selector; pintar balance does not rely on them.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

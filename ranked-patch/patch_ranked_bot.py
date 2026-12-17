#!/usr/bin/env python3
"""FF22LAN BR/ranked bot difficulty patch for libmatchserver.so (arm64, Go).

Root cause (disassembly-verified, see README.md): MATCH_BR_BOT_DIFFICULTY
is parsed by loadConfig (clampIntEnv default=1, min=0, max=2 -> cfg+0x70)
but ServerBootstrap never sets it, so bots run at difficulty 1. The ONLY
consumer of cfg+0x70 in the whole binary is stepBRBots+0x3bcc (0x4f871c),
where it selects the base hit chance 0.22/0.34/0.48 and the headshot
denominator (6, or 10 at difficulty 2). Ranked (match+0xf8==2) with >=3
alive bumps difficulty +1 (cap 2) for that shot.

Env-only fix (no patch): run the match server with
MATCH_BR_BOT_DIFFICULTY=2 (plus MATCH_BOT=1; MATCH_BR_BOTS=<n> overrides
the 42-bot target, clamp 0..60). This script is for going beyond that:
it forces difficulty 2 in code and retunes reaction/accuracy/strafe/
gloo/heal/view-range constants at their instruction sites. Rodata float
constants are shared/deduplicated across the binary, so NO rodata byte
is touched: sites are rewritten to fmov-immediate or to an ldr of a
different pre-existing constant in the same rodata page (0x5c7000).

Presets:
  pintar  fair-but-smart: hit 0.625, reaction ~136-226ms, strafe flip
          1.4-2.3s, gloo cooldown 8-12s, heal at <=65% HP, view 72/80.
  brutal  pintar plus: hit 0.75, reaction ~82-122ms, shot interval
          190->120ms, burst 6-11 (was 3-6), headshot 1/5 (was 1/10),
          aim turn step 0.25->0.5, view 80/96 cap 110, loot radius
          130/64, reload 2.0->1.0s, gloo 4-6s, strafe 0.8-1.3s.

Every site is verified: current bytes must be the original OR the other
preset's bytes (preset switching works); already-target bytes are
idempotent. Anything else refuses the whole patch, nothing is written.
VA == file offset + 0x10000 in this ELF (verified per site).

Usage:
  patch_ranked_bot.py <preset:pintar|brutal> <libmatchserver.so> [output.so]
Default output: <input>.<preset>.so (input is never modified).
"""
import hashlib
import sys

# va, original_hex, pintar_hex|None, brutal_hex, description
PATCHES = [
    (0x4f871c, "60db47f9", "e0037fb2", "e0037fb2", "force difficulty=2 (was ldr cfg MATCH_BR_BOT_DIFFICULTY)"),
    (0x4f8768, "60df42fd", "00906c1e", "00106d1e", "hit chance base diff2 0.48 -> 0.625/0.75"),
    (0x4f6348, "61e344fd", "61d744fd", "61b744fd", "reaction scale 230 -> 160/96 ms"),
    (0x4f6334, "401580d2", "400b80d2", "000580d2", "reaction rand Intn(170) -> 90/40"),
    (0x4e976c, "e80680d2", "280880d2", "680980d2", "medkit threshold hp 55% -> 65/75%"),
    (0x4f2c70, "20ee82d2", "20f481d2", "20fa80d2", "gloo cooldown rand Intn(6001) -> 4001/2001"),
    (0x4f2c78, "01dc85d2", "01e883d2", "01f481d2", "gloo cooldown base 12000 -> 8000/4000 ms"),
    (0x4eb3b0, "80a280d2", "807080d2", "803e80d2", "strafe flip rand Intn(1300) -> 900/500"),
    (0x4eb3b8, "01b01d91", "01e01591", "01800c91", "strafe flip base 1900 -> 1400/800 ms"),
    (0x53f3c8, "617344fd", "618f44fd", "619f44fd", "view range 60 -> 72/80"),
    (0x53f3bc, "618f44fd", "619f44fd", "61b744fd", "view range flagged 72 -> 80/96"),
    (0x4ea47c, "01b0661e", "0150671e", "0190671e", "wantsFight style4 dist 21 -> 26/28"),
    (0x4ea4b8, "0110671e", "01d0671e", "01f0671e", "wantsFight style5 dist 24 -> 30/31"),
    (0x53f350, "63a344fd", None, "63c344fd", "target dist cap 85 -> 110"),
    (0x4eb31c, "406a80d2", None, "003280d2", "jumper strafe rand Intn(850) -> 400"),
    (0x4eb324, "01181591", None, "01f00a91", "jumper strafe base 1350 -> 700 ms"),
    (0x4f818c, "037085d2", None, "03c081d2", "shot interval 190ms lo -> 120ms lo"),
    (0x4f8190, "636aa1f2", None, "e3e4a0f2", "shot interval hi"),
    (0x4eab7c, "e0037eb2", None, "e0077fb2", "burst rand Intn(4) -> Intn(6)"),
    (0x4eab84, "010c0091", None, "01180091", "burst base 3 -> 6"),
    (0x4f8958, "430180d2", None, "a30080d2", "headshot denom diff2 10 -> 5"),
    (0x4f8628, "04106a1e", None, "04106c1e", "aim turn step 0.25 -> 0.5 (fire)"),
    (0x4f83dc, "04106a1e", None, "04106c1e", "aim turn step 0.25 -> 0.5 (acquire)"),
    (0x4f6f58, "04106a1e", None, "04106c1e", "aim turn step 0.25 -> 0.5 (combat)"),
    (0x4f6efc, "04106a1e", None, "04106c1e", "aim turn step 0.25 -> 0.5 (combat2)"),
    (0x4e9ed0, "60c344fd", None, "60cb44fd", "loot radius unarmed 110 -> 130"),
    (0x4e9edc, "606344fd", None, "607f44fd", "loot radius armed 48 -> 64"),
    (0x4f8354, "038092d2", None, "034099d2", "reload 2.0s lo -> 1.0s lo"),
    (0x4f8358, "a3e6aef2", None, "4373a7f2", "reload hi"),
]

VA_TO_OFF = -0x10000


def main(argv):
    if len(argv) not in (3, 4) or argv[1] not in ("pintar", "brutal"):
        print(__doc__)
        return 2
    preset, src = argv[1], argv[2]
    dst = argv[3] if len(argv) == 4 else f"{src}.{preset}.so"
    idx = 2 if preset == "pintar" else 3
    data = bytearray(open(src, "rb").read())
    print(f"preset {preset}  input {src} sha256={hashlib.sha256(data).hexdigest()}")
    applied = already = 0
    for row in PATCHES:
        va, orig = row[0], bytes.fromhex(row[1])
        target_hex = row[idx]
        if target_hex is None:
            continue
        target = bytes.fromhex(target_hex)
        known = {orig} | {bytes.fromhex(h) for h in row[2:4] if h}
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
    print("REMINDER: env MATCH_BOT=1 still required; MATCH_BR_BOT_DIFFICULTY "
          "is overridden by this patch (forced 2).")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

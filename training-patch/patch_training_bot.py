#!/usr/bin/env python3
"""FF22LAN training dummy-bot patch for libmatchserver.so (arm64, Go).

Root cause (disassembly-verified, see README.md): the only non-BR bot is the
CS fallback bot (spawnFallbackBot), gated by env MATCH_CS_BOT (cfg+0x78),
NOT by MATCH_BOT (which only sets the BR bot target). Training
(map_id=7, game_mode=23, Match+0x410) is explicitly excluded at every gate,
so MATCH_BOT=1 alone can never spawn a bot in training.

This patch removes ONLY the training exclusions, reusing the existing CS
fallback-bot path. It is INSEPARABLE from env MATCH_CS_BOT=1: without it,
enterPrepare's unbalanced-team path falls into enterCancel in training.

Patches (VA == file offset + 0x10000 in this ELF; verified per-site):
 1. setupMatch+0x360        0x51c280 tbnz training,skip -> nop
    (reserve the bot slot via allocSlot, prevents ent collision when a
     second human joins; admitLater already retireBot()s for non-BR)
 2. advancePhase+0x180      0x5202d0 tbnz training,phase4 -> tbnz training,enterPrepare-call
    (skips sendCSShop/giveLoadout; social branch untouched)
 3. enterPrepare+0x54       0x51f714 tbnz training,phase3 -> nop
    (training then follows CS prepare logic; with MATCH_CS_BOT=1 and
     unbalanced teams spawnFallbackBot runs, then startBuyPhase sets
     started=1/phase=3/deadline=cfg.buyDur -- identical state to the
     normal training branch, which sets started=1/phase=3/same deadline)
 4. trainingAllowDamage+0x7c 0x52d01c cbz victimSession,return0 -> cbz victimSession,return1
    (function is already training-gated at entry and attacker must still
     be a real session; only non-session victims -- the bot -- become
     damageable in training)

Every site is verified against the exact original bytes; the script
refuses to patch anything else. Usage:
  patch_training_bot.py <libmatchserver.so> [output.so]
Default output: <input>.training-bot.so (input is never modified).
"""
import hashlib
import struct
import sys

# va, original_bytes, patched_bytes, description
PATCHES = [
    (0x51C280, bytes.fromhex("42010037"), bytes.fromhex("1f2003d5"),
     "setupMatch: NOP training skip of allocSlot"),
    (0x5202D0, bytes.fromhex("64000037"), bytes.fromhex("24040037"),
     "advancePhase phase2: training -> enterPrepare (was phase4 divert)"),
    (0x51F714, bytes.fromhex("64040037"), bytes.fromhex("1f2003d5"),
     "enterPrepare: NOP training divert to phase3"),
    (0x52D01C, bytes.fromhex("870300b4"), bytes.fromhex("e70000b4"),
     "trainingAllowDamage: non-session victim (bot) damageable"),
]
VA_TO_OFF = -0x10000  # .text VA 0x11000 at file offset 0x1000


def main(argv):
    if len(argv) not in (2, 3):
        print(__doc__)
        return 2
    src = argv[1]
    dst = argv[2] if len(argv) == 3 else src + ".training-bot.so"
    data = bytearray(open(src, "rb").read())
    print(f"input  {src} sha256={hashlib.sha256(data).hexdigest()}")
    for va, orig, new, desc in PATCHES:
        off = va + VA_TO_OFF
        cur = bytes(data[off:off + 4])
        if cur == new:
            print(f"  {va:#x} already patched: {desc}")
            continue
        if cur != orig:
            print(f"REFUSE {va:#x}: expected {orig.hex()}, found {cur.hex()} ({desc})")
            return 1
        data[off:off + 4] = new
        print(f"  {va:#x} {orig.hex()} -> {new.hex()}  {desc}")
    with open(dst, "wb") as f:
        f.write(data)
    print(f"output {dst} sha256={hashlib.sha256(data).hexdigest()}")
    print("REMINDER: run the match server with MATCH_CS_BOT=1 (in addition to MATCH_BOT=1).")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

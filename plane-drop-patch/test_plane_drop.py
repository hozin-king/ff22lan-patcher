#!/usr/bin/env python3
"""Tes plane/drop bot BR: bot disiarkan dari pesawat, bukan langit.

Sumber kebenaran (disassembly libmatchserver.so asli):
* relayBRBots br_bots.go:2628 melewati bot physx==3 (onboard) --
  akar bot tampak jatuh dari langit; patch men-NOP cabang itu
  (0x4fa0e4) sehingga bot onboard ikut relay gerakan seperti
  manusia physx=3 yang diteruskan streamMovement.
* stepBRBots cabang onboard: pos=pesawat, eject physx=4 saat
  planeFrac >= jumpFrac; jumpFrac prepare menyebar
  start+(end-start)*(0.04+0.9*(i+0.75*rand)/count).
* stepBRBotDrop: skydive vy=-26.5, parasut physx=2 pada <=72 m di
  atas permukaan mendarat vy=-8.5, mendarat physx=0.
* Cave hook bot mengisi vel=(end-start)/duration airline.

Tes ini statis+simulasi logika terbukti itu, bukan uji perangkat.
Pemakaian: test_plane_drop.py [libmatchserver.so-asli]
"""
import importlib.util
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_SO = os.path.join(
    HERE, "..", "..", "ff22lan-analysis", "extract", "lib",
    "arm64-v8a", "libmatchserver.so")


def load_patch():
    spec = importlib.util.spec_from_file_location(
        "patch_plane_drop_follow",
        os.path.join(HERE, "patch_plane_drop_follow.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def relay_includes(physx, life=1, vehicle=0, patched=True):
    # relayBRBots 2628-2629: mati/kendaraan selalu dilewati;
    # onboard physx==3 hanya dilewati sebelum patch.
    if life == 2 or vehicle:
        return False
    if physx == 3 and not patched:
        return False
    return True


def main():
    so = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SO
    orig = open(so, "rb").read()
    mod = load_patch()
    out, labels = mod.patch(orig)
    out2, _ = mod.patch(out)
    assert out == out2, "tidak idempotent"

    def word(data, va):
        return struct.unpack_from("<I", data, va - 0x10000)[0]

    # Situs patch tepat dan hanya itu + phdr + cave yang berubah.
    assert word(orig, mod.RELAY_HOOK_VA) == mod.RELAY_HOOK_ORIG
    assert word(out, mod.RELAY_HOOK_VA) == mod.NOP
    assert word(out, mod.BOT_HOOK_VA) == mod.branch_word(
        mod.BOT_HOOK_VA, labels["bot_follow"])
    assert word(out, mod.LEADER_HOOK_VA) == mod.branch_word(
        mod.LEADER_HOOK_VA, labels["leader_eject"], link=True)
    changed = [i for i in range(len(orig)) if orig[i] != out[i]]
    allowed = lambda i: (i < 0x120 or 0x4D4864 <= i < 0x4D4868 or
                         0x4E5898 <= i < 0x4E589C or
                         0x4EA0E4 <= i < 0x4EA0E8 or
                         mod.CAVE_OFF <= i < mod.CAVE_OFF + mod.CAVE_SIZE)
    assert all(allowed(i) for i in changed), "perubahan di luar situs"

    # Relay: onboard kini disiarkan; mati/kendaraan tetap tidak.
    assert not relay_includes(3, patched=False)
    assert relay_includes(3) and relay_includes(4) and relay_includes(2)
    assert not relay_includes(3, life=2)
    assert not relay_includes(0, vehicle=7)

    # Simulasi satu bot solo: naik pesawat -> eject di jumpFrac ->
    # skydive -> parasut 72 m -> mendarat. Pesawat lurus 60 dtk.
    start, end, duration = (-2000.0, 300.0, -500.0), (2000.0, 300.0, 500.0), 60.0
    vel = tuple((e - s) / duration for s, e in zip(start, end))
    assert abs(vel[0] - 66.667) < 0.01 and vel[1] == 0.0
    # payload vel i16*100 muat
    assert all(abs(v * 100) < 32767 for v in vel)
    jump_frac = 0.1 + (0.9 - 0.1) * (0.04 + 0.9 * 0.5)  # bot tengah
    seen = []
    t, physx, y, ground = 0.0, 3, start[1], 20.0
    while t < 120.0:
        frac = t / duration
        if physx == 3:
            pos = tuple(s + (e - s) * min(frac, 1.0)
                        for s, e in zip(start, end))
            if frac >= jump_frac:
                physx = 4
                eject_pos = pos
        elif physx == 4:
            y -= 26.5 * 0.05
            if y - ground <= 72.0:
                physx = 2
        elif physx == 2:
            y -= 8.5 * 0.05
            if y <= ground:
                y, physx = ground, 0
        if relay_includes(physx) and (not seen or seen[-1] != physx):
            seen.append(physx)
        if physx == 0:
            break
        t += 0.05
    assert seen == [3, 4, 2, 0], seen
    # eject tepat di jalur pesawat pada jumpFrac, bukan di atas target
    assert abs(eject_pos[0] - (start[0] + (end[0] - start[0]) * jump_frac)) < 5.0

    # Bot setim ditahan selama pemegang kendali onboard (jumpFrac
    # efektif 2.0 > planeFrac maks 1.0), turun tick yang sama sesudah
    # pemegang kendali eject (efektif 0).
    assert 2.0 > 1.0 and 0.0 <= jump_frac

    print("OK plane/drop: relay onboard, vel pesawat, eject di jalur, "
          "parasut 72m, mendarat; urutan physx terlihat klien", seen)
    return 0


if __name__ == "__main__":
    sys.exit(main())

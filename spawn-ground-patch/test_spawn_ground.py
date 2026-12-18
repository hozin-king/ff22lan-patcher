#!/usr/bin/env python3
"""Tes numerik + byte patch spawn-ground.

Membaca data tertanam libmatchserver.so asli (worldBermudaRaw,
bermudaGroundCM, worldBermudaCollidersRaw, csArenas,
battleZoneSpawns), mereplikasi groundY heightmap + surfaceY lantai
polos server (ramp tidak direplikasi persis: angka yang melibatkan
ramp adalah pendekatan), lalu mensimulasikan Y sebelum/sesudah
patch untuk container, poi_loot, kendaraan, dan contoh drop item
CS/Training/Lone Wolf. Terakhir memeriksa patch byte: hasil dari
binary asli, idempotensi, dan penolakan flip 1 byte di situs/cave/
PHDR (semua di memori, tanpa menulis berkas).

Pemakaian: test_spawn_ground.py [libmatchserver.so asli]
"""
import gzip
import importlib.util
import json
import math
import os
import struct
import sys
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_SO = os.path.expanduser(
    '~/workspace/ff22lan-analysis/extract/lib/arm64-v8a/libmatchserver.so')


def load_patch_module():
    spec = importlib.util.spec_from_file_location(
        'patch_spawn_ground', os.path.join(HERE, 'patch_spawn_ground.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main():
    so_path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SO
    data = open(so_path, 'rb').read()

    def off(va):
        return va - 0x10000

    def slice_bytes(va):
        ptr, length, _cap = struct.unpack_from('<QQQ', data, off(va))
        return data[off(ptr):off(ptr) + length]

    world = json.loads(slice_bytes(0x1180D20))
    coll = json.loads(slice_bytes(0x1180BC0))
    raw = gzip.decompress(slice_bytes(0x1180D40))
    nx, nz = 1076, 1041
    vals = struct.unpack('<%dh' % (len(raw) // 2), raw)
    grid = [[(-32.0 if v == -32768 else v / 100.0)
             for v in vals[r * nx:(r + 1) * nx]] for r in range(nz)]

    def ground(x, z):
        fx, fz = (x + 600) / 2, (z + 1000) / 2
        ix, iz = math.floor(fx), math.floor(fz)
        if ix < 0 or iz < 0 or ix >= nx or iz >= nz:
            return -32.0
        if ix >= nx - 1 or iz >= nz - 1:
            return grid[iz][ix]
        tx, tz = fx - ix, fz - iz
        return (grid[iz][ix] * (1 - tx) + grid[iz][ix + 1] * tx) * (1 - tz) \
            + (grid[iz + 1][ix] * (1 - tx)
               + grid[iz + 1][ix + 1] * tx) * tz

    floors = coll['bermuda_floors']
    index = defaultdict(list)
    for i, f in enumerate(floors):
        cx, cz, _ymin, _ymax, _ux, _uz, hu, hv, _fl = f
        r = math.hypot(hu, hv) + 1
        for gx in range(int((cx - r) // 16), int((cx + r) // 16) + 1):
            for gz in range(int((cz - r) // 16), int((cz + r) // 16) + 1):
                index[(gx, gz)].append(i)

    def surface(x, z, from_y):
        g = ground(x, z)
        best = g
        base = from_y if from_y > g - 0.25 else g
        for i in index.get((int(x // 16), int(z // 16)), []):
            cx, cz, ymin, ymax, ux, uz, hu, hv, _fl = floors[i]
            dx, dz = x - cx, z - cz
            if abs(ux * dx + uz * dz) > hu + 0.08:
                continue
            if abs(-uz * dx + ux * dz) > hv + 0.08:
                continue
            if ymax < g - 0.15 or ymin > base + 1.45 or ymax > base + 1.05:
                continue
            if ymax > best:
                best = ymax
        return best

    def lift_buried(x, y, z):
        """Aturan patch poi/container: hanya angkat yang terkubur."""
        s = surface(x, z, y)
        return s + 0.08 if y < s - 0.15 else y

    # --- container: seed lama vs sesudah patch ---
    cont = [tuple(c['pos']) for c in world['bermuda']['containers']]
    before, after = [], []
    for i, (x, y, z) in enumerate(cont):
        ly = coll['loot_y'][i]
        if ly > -500:
            yy = ly
        else:
            s = surface(x, z, y)
            yy = s + 0.1 if (y < s - 0.5 or y > s + 1.35) else y
        if yy <= -0.65:
            continue
        before.append((x, yy, z))
        after.append((x, lift_buried(x, yy, z), z))

    def buried(pts):
        return sum(1 for x, y, z in pts if y < surface(x, z, y) - 0.15)

    print('container ter-seed %d: terkubur>0,15m sebelum=%d sesudah=%d'
          % (len(before), buried(before), buried(after)))
    assert len(before) == 1374
    assert buried(before) == 24 and buried(after) == 0
    changed = [i for i in range(len(before)) if before[i][1] != after[i][1]]
    assert len(changed) == 24, changed

    # --- poi_loot ---
    poi = [tuple(p) for p in coll['poi_loot']]
    poi_after = [(x, lift_buried(x, y, z), z) for x, y, z in poi]
    poi_changed = [i for i in range(len(poi)) if poi[i][1] != poi_after[i][1]]
    print('poi_loot %d: terkubur sebelum=%d sesudah=%d, diubah indeks %s'
          % (len(poi), buried(poi), buried(poi_after), poi_changed))
    assert buried(poi) == 3 and buried(poi_after) == 0
    assert poi_changed == [73, 137, 146], poi_changed
    for i in poi_changed:
        assert abs(poi_after[i][1] - surface(*poi[i][:1], poi[i][2],
                                             poi[i][1]) - 0.08) < 1e-9

    # --- kendaraan: surfaceY menggantikan groundY, logika lama sama ---
    veh = [tuple(p) for p in world['bermuda']['vehicle_spawns']]

    def vehicle_final(use_surface):
        out = []
        for x, y, z in veh:
            g = surface(x, z, y) if use_surface else ground(x, z)
            if g < -0.5:
                continue
            yy = y
            if yy < g + 0.15:
                yy = g + 0.5
            if yy < 0.65:
                yy = 0.65
            out.append((x, yy, z))
        return out

    v_before, v_after = vehicle_final(False), vehicle_final(True)
    rescued = [p for p in v_after if p not in v_before]
    print('kendaraan ter-seed sebelum=%d sesudah=%d, diselamatkan=%s '
          '(atap/jembatan tidak diturunkan, Y lama tidak berubah)'
          % (len(v_before), len(v_after), rescued))
    assert len(v_before) == 62 and len(v_after) == 63
    assert all(p in v_after for p in v_before)
    # Titik di dermaga/platform: heightmap -9,07 (air) membuat seed
    # lama melewatkannya, lantai collider 0,04 membuktikan daratan.
    assert rescued == [(1288.83, 0.83, -83.54)], rescued
    assert ground(1288.83, -83.54) < -0.5
    assert abs(surface(1288.83, -83.54, 0.83) - 0.04) < 1e-9

    # --- contoh drop item mode non-BR (snap_bounded) ---
    def snap_bounded(y, g):
        d = y - g
        if 0.55 < d < 1.6 or -1.6 < d < -0.35:
            return g + 0.08
        return y

    # CS: arena factory spawnA/B, titik tengah arena.
    ptr, length, _ = struct.unpack_from('<QQQ', data, off(0x1180C20))
    assert length == 12
    ax, ay, az, bx, by, bz = struct.unpack_from(
        '<6d', data, off(ptr) + 24)
    mid_y = (ay + by) / 2
    assert snap_bounded(mid_y + 1.0, mid_y) == mid_y + 0.08  # lompat
    assert snap_bounded(mid_y, mid_y) == mid_y               # berdiri
    assert snap_bounded(mid_y + 3.0, mid_y) == mid_y + 3.0   # platform

    # Training: titik respawn terdekat dari (40, 20) adalah Y 8,61.
    ptr, length, _ = struct.unpack_from('<QQQ', data, off(0x1180CE0))
    assert length == 42
    pts = [struct.unpack_from('<3d', data, off(ptr) + i * 24)
           for i in range(length)]
    nearest = min(pts, key=lambda p: (p[0] - 40) ** 2 + (p[2] - 20) ** 2)
    assert nearest[1] == 8.61, nearest
    assert snap_bounded(9.61, nearest[1]) == 8.69
    assert snap_bounded(12.83, nearest[1]) == 12.83  # lantai atas utuh

    # Lone Wolf Y spawn 6,0.
    assert snap_bounded(7.0, 6.0) == 6.08
    assert snap_bounded(6.0, 6.0) == 6.0
    print('drop CS/Training/Lone Wolf: lompat ter-snap, berdiri & '
          'platform tidak berubah')

    # --- patch byte di memori ---
    mod = load_patch_module()
    patched, labels = mod.patch(data)
    again, _ = mod.patch(patched)
    assert again == patched, 'tidak idempotent'
    diff = [i for i in range(len(data)) if data[i] != patched[i]]
    allowed = set()
    for va, _orig, _label, _link, _what in mod.HOOKS:
        allowed.update(range(va - 0x10000, va - 0x10000 + 4))
    allowed.update(range(mod.CAVE_OFF, mod.CAVE_OFF + mod.CAVE_SIZE))
    allowed.update(range(0x108, 0x118))
    assert set(diff) <= allowed, [hex(i) for i in set(diff) - allowed][:5]
    for name, flip_off in [('situs', mod.HOOKS[0][0] - 0x10000),
                           ('cave', mod.CAVE_OFF + 0x100),
                           ('phdr', 0x108)]:
        bad = bytearray(patched)
        bad[flip_off] ^= 1
        try:
            mod.patch(bytes(bad))
        except SystemExit:
            pass
        else:
            raise AssertionError('flip %s tidak ditolak' % name)
    print('patch byte: %d situs, cave %#x, diff hanya situs+cave+PHDR, '
          'idempotent, flip situs/cave/PHDR ditolak'
          % (len(mod.HOOKS), labels['drop_entry']))
    print('LOLOS semua tes spawn-ground')
    return 0


if __name__ == '__main__':
    sys.exit(main())

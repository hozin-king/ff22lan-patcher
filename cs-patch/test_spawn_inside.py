#!/usr/bin/env python3
"""Tes spawn CS di dalam kotak merah untuk semua 12 arena.

Sumber kebenaran:
* Tabel arena dibaca dari libmatchserver.so (slice csArena di
  VA 0x1180c20, elemen 0x48 byte: nama, mapID u16, spawnA, spawnB)
  dan dicocokkan dengan contra_squad_fences_positions.txt -- jadi
  spawnA/spawnB terbukti titik fence klien, bukan titik berdiri.
* Offset spawn dibaca dari konstanta double di cave hasil
  build_cave() patch_cs_bots.py (kedua varian), bukan disalin.

Yang dibuktikan untuk tiap arena x kedua tim:
* manusia: tepat const_back meter di belakang titik fence
  (berlawanan arah hadap ke fence lawan), Y == Y fence persis.
* bot ordinal 0..3: belakang fence 0,8/1,1 m, lateral
  +-0,45/+-1,35 m, Y arena (interpolasi terclamp) == Y fence
  sendiri persis (tetap di lantai, tidak teleport ke atas).
* semua titik spawn berjarak <= 1,75 m dari titik fence sendiri
  (jauh di dalam kotak; offset lama 3,0/2,6 m gagal tes ini),
  tetapi >= 0,8 m di belakang bidang fence (lepas collider pagar),
  dan jauh lebih dekat ke fence sendiri daripada fence lawan.

Pemakaian: test_spawn_inside.py [libmatchserver.so]
Default .so: libmatchserver-cs.so di direktori ini (tabel arena
tidak diubah patch). Exit 0 = lolos.
"""
import importlib.util
import math
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FENCES_TXT = os.path.join(
    HERE, '..', 'training-patch', 'work2', 'assembly', 'protocol',
    'contra_squad_fences_positions.txt')
ARENA_SLICE_VA = 0x1180C20


def load_patch():
    spec = importlib.util.spec_from_file_location(
        'patch_cs_bots', os.path.join(HERE, 'patch_cs_bots.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def read_arenas(path):
    data = open(path, 'rb').read()
    e_phoff, = struct.unpack_from('<Q', data, 0x20)
    e_phentsize, e_phnum = struct.unpack_from('<HH', data, 0x36)
    segs = []
    for i in range(e_phnum):
        off = e_phoff + i * e_phentsize
        typ, _flags = struct.unpack_from('<II', data, off)
        po, pv, _pp, pf, _pm, _pa = struct.unpack_from(
            '<QQQQQQ', data, off + 8)
        if typ == 1:
            segs.append((pv, po, pf))

    def va2off(va):
        for pv, po, pf in segs:
            if pv <= va < pv + pf:
                return po + (va - pv)
        raise ValueError(hex(va))

    ptr, length = struct.unpack_from('<QQ', data, va2off(ARENA_SLICE_VA))
    arenas = []
    for i in range(length):
        off = va2off(ptr + i * 0x48)
        name_ptr, name_len = struct.unpack_from('<QQ', data, off)
        name = data[va2off(name_ptr):va2off(name_ptr) + name_len].decode()
        map_id, = struct.unpack_from('<H', data, off + 16)
        a = struct.unpack_from('<ddd', data, off + 24)
        b = struct.unpack_from('<ddd', data, off + 48)
        arenas.append((name, map_id, a, b))
    return arenas


def cave_consts(mod, has_training):
    cave, labels = mod.build_cave(has_training)
    out = {}
    for name in ('const_back', 'const_back_neg', 'const_fwd',
                 'const_lat_step', 'const_lat_mid'):
        off = labels[name] - mod.CAVE_VA
        out[name], = struct.unpack_from('<d', cave, off)
    return out


def arena_y(a, b, x, z):
    """Sama persis dengan arena_y di cave (proyeksi XZ, t clamp 0..1)."""
    dx, dz = b[0] - a[0], b[2] - a[2]
    den = dx * dx + dz * dz
    t = 0.0 if den == 0 else ((x - a[0]) * dx + (z - a[2]) * dz) / den
    t = min(1.0, max(0.0, t))
    return a[1] + t * (b[1] - a[1])


def main():
    so = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        HERE, 'libmatchserver-cs.so')
    mod = load_patch()
    arenas = read_arenas(so)
    assert len(arenas) == 12, len(arenas)

    # spawnA/spawnB == titik fence klien (24 titik, semua cocok).
    fence_pts = set()
    for line in open(FENCES_TXT):
        coord = line.split('(')[0].split(None, 1)[1].strip()
        fence_pts.add(tuple(float(v) for v in coord.split(',')))
    assert len(fence_pts) == 24, len(fence_pts)
    for name, _mid, a, b in arenas:
        assert a in fence_pts and b in fence_pts, name

    consts = {v: cave_consts(mod, v) for v in (False, True)}
    assert consts[False] == consts[True], consts
    c = consts[False]
    # Pagar regresi: offset lama yang keluar kotak tidak boleh balik.
    assert c['const_back'] == 1.1 and c['const_back_neg'] == -1.1
    assert c['const_fwd'] == -0.8

    worst = 0.0
    for name, _mid, a, b in arenas:
        for base, target in ((a, b), (b, a)):
            dx, dz = target[0] - base[0], target[2] - base[2]
            dist = math.hypot(dx, dz)
            assert dist > 50, (name, dist)  # jarak antar-fence arena
            fx, fz = dx / dist, dz / dist   # faceToward (XZ satuan)

            def check(pos, want_back, want_lat, label):
                nonlocal worst
                rx, rz = pos[0] - base[0], pos[2] - base[2]
                back = -(rx * fx + rz * fz)       # + = belakang fence
                lat = rx * -fz + rz * fx          # lateral place_bot
                assert abs(back - want_back) < 1e-9, (name, label, back)
                assert abs(lat - want_lat) < 1e-9, (name, label, lat)
                # Di dalam kotak: dekat titik fence, tapi lepas bidang
                # fence/collider-nya; Y persis lantai fence sendiri.
                assert 0.8 - 1e-9 <= back <= 1.1 + 1e-9, (name, label, back)
                assert abs(lat) <= 1.35 + 1e-9, (name, label, lat)
                d_own = math.hypot(rx, rz)
                worst = max(worst, d_own)
                assert d_own <= 1.75, (name, label, d_own)
                assert abs(pos[1] - base[1]) < 1e-9, (name, label, pos[1], base[1])
                d_foe = math.hypot(pos[0] - target[0], pos[2] - target[2])
                assert d_own + 50 < d_foe, (name, label, d_own, d_foe)

            # Manusia: spawn_for_back, Y fence dipertahankan.
            check((base[0] - fx * c['const_back'], base[1],
                   base[2] - fz * c['const_back']),
                  c['const_back'], 0.0, 'manusia')
            # Bot ordinal 0..3: place_bot + arena_y.
            for ordinal in range(4):
                lat = ordinal * c['const_lat_step'] - c['const_lat_mid']
                fwd = c['const_fwd'] if ordinal in (1, 2) \
                    else c['const_back_neg']
                x = base[0] - fz * lat + fx * fwd
                z = base[2] + fx * lat + fz * fwd
                y = arena_y(a, b, x, z)
                check((x, y, z), -fwd, lat, 'bot%d' % ordinal)
        print('%-15s A=%s B=%s OK' % (name, a, b))

    print('LOLOS: 12 arena x 2 tim x (1 manusia + 4 bot); '
          'jarak terjauh dari titik fence %.3f m (lama 3,000 m); '
          'belakang fence 0,8-1,1 m; Y == Y fence persis' % worst)
    return 0


if __name__ == '__main__':
    sys.exit(main())

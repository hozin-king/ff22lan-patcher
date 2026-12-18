#!/usr/bin/env python3
"""Tests for patch_bot_skin. Run from ff22lan-patcher/:
   python3 bot-skin-patch/test_bot_skin.py
"""
import hashlib
import importlib.util
import json
import pathlib
import re
import struct
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location(
    'pbs', ROOT / 'bot-skin-patch' / 'patch_bot_skin.py')
pbs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pbs)

final = (ROOT / 'integration-work' / 'final.so').read_bytes()
original = pathlib.Path(
    '/home/hatch/workspace/ff22lan-analysis/extract/lib/arm64-v8a/'
    'libmatchserver.so').read_bytes()

patched, msg = pbs.apply(final)
print(msg, hashlib.sha256(patched).hexdigest())
again, msg2 = pbs.apply(patched)
assert again == patched and 'idempotent' in msg2

# Diff confined to declared sites; portal/plane/spawn caves untouched.
allowed = set()
for offset, orig, pat, _ in pbs.sites():
    allowed.update(range(offset, offset + len(orig)))
diff = {i for i in range(len(final)) if final[i] != patched[i]}
assert diff <= allowed, sorted(diff - allowed)[:10]
for cave in (0x580600, 0x582600, 0x584600, 0x585000, 0x585800):
    assert final[cave:cave + 0x800] == patched[cave:cave + 0x800], hex(cave)
print('diff bytes', len(diff), 'confined to sites; earlier caves untouched')

# One flipped byte anywhere in a site (pre or post) is rejected.
for offset, orig, pat, desc in pbs.sites():
    for base in (final, patched):
        bad = bytearray(base)
        bad[offset] ^= 0xFF
        try:
            pbs.apply(bytes(bad))
        except SystemExit:
            pass
        else:
            raise AssertionError('flip accepted: ' + desc)
print('flip-1-byte rejected at every site, pre and post')

# Cosmetics table in patched binary.
for i, (avatar, skill, clothes) in enumerate(pbs.COSMETICS):
    o = pbs.off(pbs.COSMETICS_VA + i * 40)
    av, col, ptr, ln, cap, sk = struct.unpack('<iiQQQi', patched[o:o + 36])
    assert (av, col, sk) == (avatar, 5, skill)
    assert ln == cap == pbs.CLOTHES_LEN[i] and ptr == pbs.CLOTHES_VA[i]
    got = struct.unpack('<%di' % ln, patched[pbs.off(ptr):pbs.off(ptr) + 4 * ln])
    assert list(got) == clothes
print('8 cosmetics sets: avatar/skill/clothes lengths preserved')

# Template + cave arrays. Regression (device crash 18 Dec 2026,
# PlayerJoin U32List fault addr 0x5960dc = Shows array VA): the static
# template must NOT carry absolute slice pointers -- template+136/+200
# have no R_AARCH64_RELATIVE relocation, so the loader never rebases
# them. Emotes/Shows stay nil in the template; the spawn_fill cave
# routine installs ADR (runtime-rebased) slice headers after
# spawnBRBots copies the template to sp+0x1b0.
t = pbs.off(0x5C8CF8)
assert patched[t + 136:t + 160] == bytes(24), 'template emotes not nil'
assert patched[t + 200:t + 224] == bytes(24), 'template shows not nil'
assert struct.unpack('<ii', patched[t + 188:t + 196]) == (60, 19)
for label, vals in (('emotes', pbs.EMOTES), ('shows', pbs.SHOWS)):
    va = pbs.LABELS[label]
    got = struct.unpack('<%di' % len(vals),
                        patched[pbs.off(va):pbs.off(va) + 4 * len(vals)])
    assert list(got) == vals, label
# No absolute cave VA anywhere in the patched template.
for i in range(0, 280 - 7, 8):
    q = struct.unpack_from('<Q', patched, t + i)[0]
    assert not (pbs.CAVE_VA <= q < pbs.CAVE_VA + pbs.CAVE_SIZE), hex(i)
# Relocation proof on the pre-stage binary: cosmetics clothes pointer
# slot is relocated, template emotes/shows slots are not.
dyn_off = None
for i in range(10):
    typ, _f, o, _va, _pa, fsz, _msz, _al = struct.unpack_from(
        '<IIQQQQQQ', final, 0x40 + i * 56)
    if typ == 2:
        dyn_off, dyn_sz = o, fsz
tags = {}
for j in range(dyn_sz // 16):
    tag, val = struct.unpack_from('<qQ', final, dyn_off + j * 16)
    tags[tag] = val
    if tag == 0:
        break
reloc_offs = set()
for k in range(tags[8] // 24):
    r_off, r_info, _add = struct.unpack_from(
        '<QQq', final, tags[7] - 0x10000 + k * 24)
    assert (r_info & 0xFFFFFFFF) == 1027  # R_AARCH64_RELATIVE
    reloc_offs.add(r_off)
assert 0x118D358 in reloc_offs, 'cosmetics clothes ptr relocated'
assert 0x5C8CF8 + 136 not in reloc_offs, 'template emotes unrelocated'
assert 0x5C8CF8 + 200 not in reloc_offs, 'template shows unrelocated'
print('relocations:', len(reloc_offs),
      'template slice slots unrelocated (crash root cause)')
# Hook at 0x4ebf74 branches to spawn_fill; routine ADR targets are the
# emotes/shows arrays, displaced ldr runs, resume branch to 0x4ebf78.
def word_at(data, va):
    return struct.unpack_from('<I', data, va - 0x10000)[0]
def branch_target(data, va):
    w = word_at(data, va)
    assert w & 0x7C000000 == 0x14000000, (hex(va), hex(w))
    d = w & 0x3FFFFFF
    return va + (d - (1 << 26) if d & (1 << 25) else d) * 4
def adr_target(data, va):
    w = word_at(data, va)
    assert w & 0x9F000000 == 0x10000000, (hex(va), hex(w))
    imm = ((w >> 5) & 0x7FFFF) << 2 | (w >> 29) & 3
    if imm & (1 << 20):
        imm -= 1 << 21
    return va + imm
fill = pbs.LABELS['spawn_fill']
assert branch_target(patched, 0x4EBF74) == fill
assert adr_target(patched, fill + 4) == pbs.LABELS['emotes']
assert adr_target(patched, fill + 20) == pbs.LABELS['shows']
assert word_at(patched, fill + 36) == 0xF940C3E3  # ldr x3,[sp,#0x180]
assert branch_target(patched, fill + 40) == 0x4EBF78
print('template nil slices; spawn_fill ADR emotes/shows + resume ok')

# Every cosmetic id exists in server items.json.
with zipfile.ZipFile(ROOT / 'server-full' / 'ff22server-full.zip') as z:
    name = [n for n in z.namelist() if n.endswith('config/items.json')][0]
    items = {i['id'] for i in json.loads(z.read(name))['items']}
ids = set(pbs.EMOTES) | set(pbs.SHOWS)
ids |= {pbs.HEAD_BASE + k for k in range(8)}
ids |= {pbs.BANNER_BASE + k for k in range(8)}
for avatar, skill, clothes in pbs.COSMETICS:
    ids.add(avatar)
    ids.update(clothes)
missing = sorted(i for i in ids if i not in items)
assert not missing, missing
print(len(ids), 'cosmetic ids all present in items.json')

# Java entries: three copies byte-identical; applying all entries to the
# ORIGINAL binary yields the same bytes at every bot-skin site.
java_paths = [ROOT / 'integration-work' / 'MatchServerPatches.java',
              ROOT / 'app-src/src/id/hozinking/ff22lanpatcher/core/MatchServerPatches.java',
              ROOT / 'ff22lan-patcher-repo/app-src/src/id/hozinking/ff22lanpatcher/core/MatchServerPatches.java']
texts = [p.read_bytes() for p in java_paths]
assert texts[0] == texts[1] == texts[2]
entries = re.findall(r'new BytePatch\(0x([0-9a-f]+)L, "([0-9a-f]+)", "([0-9a-f]+)"',
                     texts[0].decode())
buf = bytearray(original)
for off_hex, orig_hex, pat_hex in entries:
    o = int(off_hex, 16)
    orig_b, pat_b = bytes.fromhex(orig_hex), bytes.fromhex(pat_hex)
    cur = bytes(buf[o:o + len(orig_b)])
    assert cur in (orig_b, pat_b), hex(o)
    buf[o:o + len(pat_b)] = pat_b
for offset, orig, pat, desc in pbs.sites():
    if desc == 'LOAD filesz/memsz':
        continue
    assert bytes(buf[offset:offset + len(pat)]) == pat, desc
print(len(entries), 'Java entries apply to original; bot-skin sites match')
print('ALL BOT-SKIN TESTS PASS')

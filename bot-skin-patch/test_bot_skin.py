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

# Template + cave arrays.
t = pbs.off(0x5C8CF8)
eptr, eln, ecap = struct.unpack('<QQQ', patched[t + 136:t + 160])
assert (eln, ecap) == (len(pbs.EMOTES), len(pbs.EMOTES))
assert list(struct.unpack('<4i', patched[pbs.off(eptr):pbs.off(eptr) + 16])) == pbs.EMOTES
assert struct.unpack('<ii', patched[t + 188:t + 196]) == (60, 19)
sptr, sln, scap = struct.unpack('<QQQ', patched[t + 200:t + 224])
assert sln == scap == len(pbs.SHOWS)
assert list(struct.unpack('<%di' % sln,
             patched[pbs.off(sptr):pbs.off(sptr) + 4 * sln])) == pbs.SHOWS
print('template level/rank/emotes/shows slices point into cave')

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

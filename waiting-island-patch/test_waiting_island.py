#!/usr/bin/env python3
"""Tests for patch_waiting_island. Run from ff22lan-patcher/:
   python3 waiting-island-patch/test_waiting_island.py
"""
import hashlib
import importlib.util
import pathlib
import re
import struct

ROOT = pathlib.Path(__file__).resolve().parent.parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


pbs = load('pbs', ROOT / 'bot-skin-patch' / 'patch_bot_skin.py')
pwi = load('pwi', ROOT / 'waiting-island-patch' / 'patch_waiting_island.py')

final = (ROOT / 'integration-work' / 'final.so').read_bytes()
original = pathlib.Path(
    '/home/hatch/workspace/ff22lan-analysis/extract/lib/arm64-v8a/'
    'libmatchserver.so').read_bytes()

post_skin, _ = pbs.apply(final)
patched, msg = pwi.apply(post_skin)
print(msg, hashlib.sha256(patched).hexdigest())
again, msg2 = pwi.apply(patched)
assert again == patched and 'idempotent' in msg2

# Diff confined to declared sites; every earlier cave untouched
# (training/CS/behavior/plane/spawn/bot-skin = portal/CS/training safe).
allowed = set()
for offset, orig, pat, _ in pwi.sites():
    allowed.update(range(offset, offset + len(orig)))
diff = {i for i in range(len(post_skin)) if post_skin[i] != patched[i]}
assert diff <= allowed, sorted(diff - allowed)[:10]
for cave in (0x580600, 0x582600, 0x584600, 0x585000, 0x585800, 0x586000):
    assert post_skin[cave:cave + 0x800] == patched[cave:cave + 0x800], hex(cave)
print('diff bytes', len(diff), 'confined to sites; earlier caves untouched')

# One flipped byte anywhere in a site (pre or post) is rejected.
for offset, orig, pat, desc in pwi.sites():
    for base in (post_skin, patched):
        bad = bytearray(base)
        bad[offset] ^= 0xFF
        try:
            pwi.apply(bytes(bad))
        except SystemExit:
            pass
        else:
            raise AssertionError('flip accepted: ' + desc)
print('flip-1-byte rejected at every site, pre and post')


def word_at(data, va):
    return struct.unpack_from('<I', data, va - 0x10000)[0]


def branch_target(data, va):
    word = word_at(data, va)
    assert word & 0x7C000000 == 0x14000000, (hex(va), hex(word))
    delta = word & 0x3FFFFFF
    if delta & (1 << 25):
        delta -= 1 << 26
    return va + delta * 4


# Hooks land on the cave labels; cave branches resume at the exact
# displaced-instruction successors / epilogues.
assert branch_target(patched, 0x51156C) == pwi.LABELS['hello_guard']
assert branch_target(patched, 0x51AD8C) == pwi.LABELS['join_first']
assert branch_target(patched, 0x51C2FC) == pwi.LABELS['join_later']
assert branch_target(patched, 0x4E84A0) == pwi.LABELS['timer_log']
cave_words = [struct.unpack_from('<I', patched, pwi.CAVE_OFF + i)[0]
              for i in range(0, 0x800, 4)]
targets = set()
for i, word in enumerate(cave_words):
    if word & 0x7C000000 == 0x14000000:
        delta = word & 0x3FFFFFF
        if delta & (1 << 25):
            delta -= 1 << 26
        targets.add(pwi.CAVE_VA + i * 4 + delta * 4)
for resume in (0x511614, 0x5117CC, 0x51AD90, 0x51C300, 0x4E84A4):
    assert resume in targets, hex(resume)
# GRI gate is a NOP; PHDR covers the new cave exactly.
assert word_at(patched, 0x51E2D8) == pwi.NOP
assert patched[0x108:0x112] == pwi.PHDR_PATCHED
# Log strings are present in the cave.
for needle in (b'waiting-island HELLO cmd=5 guard',
               b'waiting-island join kind=first',
               b'waiting-island join kind=later',
               b'waiting-island countdown sec=',
               b' alive=', b' brPhase='):
    assert needle in patched[pwi.CAVE_OFF:pwi.CAVE_OFF + 0x800], needle
print('hooks/resumes/GRI-NOP/PHDR/log strings verified')

# Java entries: three copies byte-identical; applying all entries to
# the ORIGINAL binary yields the waiting-island sites (incl. PHDR).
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
for offset, orig, pat, desc in pwi.sites():
    assert bytes(buf[offset:offset + len(pat)]) == pat, desc
assert hashlib.sha256(bytes(buf)).hexdigest() == \
    hashlib.sha256(patched).hexdigest(), 'Java chain != script chain'
print(len(entries), 'Java entries apply to original; full chain hash matches')
print('ALL WAITING-ISLAND TESTS PASS')

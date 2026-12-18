import hashlib, os, zipfile, sys
SRC = os.path.expanduser('~/workspace/ff22lan-analysis/server-unpacked')
OVERLAY = os.path.expanduser('~/workspace/ff22lan-patcher/server-patch/src')
OUT = sys.argv[1]
# overlay dst mapping from index.txt
overlay = {}
for line in []:
    line=line.strip()
    if not line or line.startswith('#'): continue
    src, rest = line.split('=',1)
    dst = rest.split('|')[0]
    overlay[dst] = os.path.join(OVERLAY, src)
files = {}
for root, dirs, names in os.walk(SRC):
    dirs.sort()
    for n in sorted(names):
        p = os.path.join(root,n)
        rel = os.path.relpath(p, SRC)
        files[rel] = p
for root, dirs, names in os.walk(OVERLAY):
    for n in names:
        p=os.path.join(root,n); rel=os.path.relpath(p,OVERLAY)
        overlay['src/'+rel]=p
added = 0
for dst, p in overlay.items():
    if dst not in files: added += 1
    files[dst] = p
manifest = []
entries = []
for rel in sorted(files):
    data = open(files[rel],'rb').read()
    manifest.append(f"{rel}|{len(data)}|{hashlib.sha256(data).hexdigest()}")
    entries.append((rel, data))
man = ("# ff22server-full v2 count=%d\n" % len(entries) + "\n".join(manifest) + "\n").encode()
with zipfile.ZipFile(OUT,'w',zipfile.ZIP_DEFLATED,compresslevel=9) as z:
    zi = zipfile.ZipInfo('.ff22server-full-manifest.txt', (2026,12,18,0,0,0))
    zi.compress_type = zipfile.ZIP_DEFLATED
    z.writestr(zi, man)
    for rel, data in entries:
        zi = zipfile.ZipInfo(rel, (2026,12,18,0,0,0))
        zi.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(zi, data)
print(f"files={len(entries)} overlay={len(overlay)} overlay_new={added} zip={os.path.getsize(OUT)}")

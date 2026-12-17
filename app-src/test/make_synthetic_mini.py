#!/usr/bin/env python3
"""Buat APK mini sintetis untuk uji patcher.

Memakai AndroidManifest.xml + classes.dex asli dari mini.apk yang sudah
ada (package com.smokeydev.ff22lan), lalu menambah entri uji:
classes3.dex lama, tanda tangan META-INF lama, .so STORED, berkas
STORED biasa, dan berkas DEFLATED. APK game besar tidak disentuh.
"""
import sys
import zipfile

src_path, dst_path = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(src_path) as src:
    manifest = src.read("AndroidManifest.xml")
    classes = src.read("classes.dex")

with zipfile.ZipFile(dst_path, "w") as dst:
    dst.writestr("AndroidManifest.xml", manifest, zipfile.ZIP_STORED)
    dst.writestr("classes.dex", classes, zipfile.ZIP_STORED)
    dst.writestr("classes3.dex", b"OLD-CLASSES3-" * 100, zipfile.ZIP_STORED)
    dst.writestr("META-INF/MANIFEST.MF", b"Manifest-Version: 1.0\r\n\r\n", zipfile.ZIP_DEFLATED)
    dst.writestr("META-INF/CERT.SF", b"Signature-Version: 1.0\r\n\r\n", zipfile.ZIP_DEFLATED)
    dst.writestr("META-INF/CERT.RSA", b"\x30\x82fake-rsa-block", zipfile.ZIP_STORED)
    dst.writestr("META-INF/services/com.example.Service", b"com.example.Impl\n", zipfile.ZIP_DEFLATED)
    dst.writestr("lib/arm64-v8a/libtest.so", b"\x7fELF" + bytes(range(256)) * 40, zipfile.ZIP_STORED)
    # libmatchserver.so uji: nol semua kecuali byte asli di offset patch training.
    match = bytearray(0x52D020 + 16)
    match[0:4] = b"\x7fELF"
    for offset, original in [
        (0x51C280, bytes.fromhex("42010037")),
        (0x5202D0, bytes.fromhex("64000037")),
        (0x51F714, bytes.fromhex("64040037")),
        (0x52D01C, bytes.fromhex("870300b4")),
    ]:
        match[offset:offset + 4] = original
    dst.writestr("lib/arm64-v8a/libmatchserver.so", bytes(match), zipfile.ZIP_STORED)
    dst.writestr("res/raw/stored.bin", b"STORED-DATA" * 37, zipfile.ZIP_STORED)
    dst.writestr("assets/deflated.txt", b"halo dunia\n" * 500, zipfile.ZIP_DEFLATED)
    dst.writestr("assets/ff22patch/README.txt", b"OVERLAY LAMA\n", zipfile.ZIP_DEFLATED)
print("synthetic mini written:", dst_path)

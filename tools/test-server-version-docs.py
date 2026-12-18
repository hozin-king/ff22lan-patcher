#!/usr/bin/env python3
"""Fail if the documented full-server release tag drifts from patcher code."""
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
readme = (ROOT / "README.md").read_text(encoding="utf-8")
server_readme = (ROOT / "server-full" / "README.md").read_text(encoding="utf-8")
java = (ROOT / "app-src" / "src" / "id" / "hozinking" / "ff22lanpatcher" / "core" / "ServerPackage.java").read_text(encoding="utf-8")

match = re.search(
    r"public\s+static\s+final\s+String\s+DOWNLOAD_URL\s*=\s*(.*?);",
    java,
    flags=re.DOTALL,
)
if match is None:
    sys.exit("FAIL: ServerPackage.DOWNLOAD_URL was not found")

url = "".join(re.findall(r'"([^"\\]*(?:\\.[^"\\]*)*)"', match.group(1)))
release_prefix = "/releases/download/"
if release_prefix not in url:
    sys.exit(f"FAIL: unexpected full-server URL: {url}")
tag = url.split(release_prefix, 1)[1].split("/", 1)[0]
if not tag:
    sys.exit(f"FAIL: full-server release tag is empty in URL: {url}")

expected_download = f"https://github.com/hozin-king/ff22lan-patcher/releases/download/{tag}/ff22server-full.zip"
errors = []
if f"tag `{tag}`" not in readme:
    errors.append(f"README.md must document the full-server release tag `{tag}`")
if f"tag `{tag}`" not in server_readme:
    errors.append(f"server-full/README.md must document the full-server release tag `{tag}`")
if expected_download not in server_readme:
    errors.append(f"server-full/README.md must link the configured URL {expected_download}")

if errors:
    for error in errors:
        print(f"FAIL: {error}")
    sys.exit(1)

print(f"PASS: README and server-full documentation match ServerPackage tag {tag}")

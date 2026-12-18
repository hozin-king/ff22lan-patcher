#!/usr/bin/env python3
"""Fail if the documented full-server release tag drifts from patcher code."""
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]

java = (ROOT / "app-src" / "src" / "id" / "hozinking" / "ff22lanpatcher" / "core" / "ServerPackage.java").read_text(encoding="utf-8")
match = re.search(
    r"public\s+static\s+final\s+String\s+DOWNLOAD_URL\s*=\s*(.*?);",
    java,
    flags=re.DOTALL,
)
if match is None:
    sys.exit("FAIL: ServerPackage.DOWNLOAD_URL was not found")
url = "".join(re.findall(r'"([^"\\]*(?:\\.[^"\\]*)*)"', match.group(1)))
url_match = re.fullmatch(
    r"https://github\.com/hozin-king/ff22lan-patcher/releases/download/(server-v\d+)/ff22server-full\.zip",
    url,
)
if url_match is None:
    sys.exit(f"FAIL: unexpected full-server URL: {url}")
tag = url_match.group(1)

# Every place that names the full-server release must name the same tag;
# a stale tag left next to the current one is still drift.
documented = {
    "README.md": ROOT / "README.md",
    "server-full/README.md": ROOT / "server-full" / "README.md",
    "app-src/build.sh": ROOT / "app-src" / "build.sh",
    ".github/workflows/build.yml": ROOT / ".github" / "workflows" / "build.yml",
}
errors = []
for name, path in documented.items():
    tags = set(re.findall(r"\bserver-v\d+\b", path.read_text(encoding="utf-8")))
    if tags != {tag}:
        found = ", ".join(sorted(tags)) or "none"
        errors.append(
            f"{name} must reference only the full-server release tag `{tag}` (found: {found})"
        )

server_readme = documented["server-full/README.md"].read_text(encoding="utf-8")
if url not in server_readme:
    errors.append(f"server-full/README.md must link the configured URL {url}")

if errors:
    for error in errors:
        print(f"FAIL: {error}")
    sys.exit(1)
print(f"PASS: documentation, build script, and release workflow match ServerPackage tag {tag}")

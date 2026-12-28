#!/usr/bin/env python3
"""Update Casks/macremote.rb version and sha256 from dist/release-manifest.json."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CASK = REPO_ROOT / "Casks" / "macremote.rb"
DEFAULT_MANIFEST = REPO_ROOT / "dist" / "release-manifest.json"


def update_cask_text(text: str, *, version: str, sha256: str) -> str:
    updated = re.sub(r'version\s+"[^"]+"', f'version "{version}"', text, count=1)
    updated = re.sub(
        r'sha256\s+(?::no_check|"[0-9a-f]{64}")', f'sha256 "{sha256}"', updated, count=1
    )
    return updated


def main() -> int:
    parser = argparse.ArgumentParser(description="Stamp version and sha256 into Casks/macremote.rb")
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--cask", type=Path, default=DEFAULT_CASK)
    parser.add_argument("--check", action="store_true", help="Exit non-zero if cask is out of sync")
    args = parser.parse_args()

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    version = str(manifest["version"]).strip()
    sha256 = str(manifest["dmg"]["sha256"]).strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", sha256):
        print(f"ERROR: invalid dmg sha256: {sha256!r}", file=sys.stderr)
        return 1

    current = args.cask.read_text(encoding="utf-8")
    updated = update_cask_text(current, version=version, sha256=sha256)
    if args.check:
        if current != updated:
            print(f"Cask {args.cask} does not match {version} ({sha256[:12]}...)", file=sys.stderr)
            return 1
        print(f"[OK]   {args.cask} matches {version}")
        return 0

    args.cask.write_text(updated, encoding="utf-8")
    print(f"[OK]   Updated {args.cask} to v{version} ({sha256[:12]}...)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

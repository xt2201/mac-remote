"""Tests for Slice 4: standalone .app/.dmg release packaging scripts."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_dist_dir_is_gitignored():
    gitignore = (REPO_ROOT / ".gitignore").read_text(encoding="utf-8")
    assert "dist/" in gitignore.splitlines()


def test_build_release_script_pins_python_sha256_and_passes_bash_n():
    script = REPO_ROOT / "scripts" / "build_release.sh"
    assert script.is_file()
    res = subprocess.run(["bash", "-n", str(script)], capture_output=True, text=True, check=False)
    assert res.returncode == 0, res.stderr

    text = script.read_text(encoding="utf-8")
    m = re.search(r'PBS_SHA256="([0-9a-f]{64})"', text)
    assert m is not None, "python-build-standalone SHA-256 must be pinned"
    assert "release-manifest.json" in text
    assert "SHA256SUMS.txt" in text
    assert "macremote-payload-" in text
    assert "MacRemote-" in text and ".dmg" in text
    assert "--exclude '.env'" in text


def test_smoke_test_bundle_script_passes_bash_n_and_uses_clean_path():
    script = REPO_ROOT / "scripts" / "smoke_test_bundle.sh"
    assert script.is_file()
    res = subprocess.run(["bash", "-n", str(script)], capture_output=True, text=True, check=False)
    assert res.returncode == 0, res.stderr

    text = script.read_text(encoding="utf-8")
    assert "PATH=/usr/bin:/bin" in text
    assert "--self-test-bootstrap" in text
    assert "MACREMOTE_DRY_RUN=1" in text

"""Tests for Slice 1: smart incremental dev deploy and keychain helper."""

from __future__ import annotations

import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_native_shell_version_is_positive_int():
    ver_file = REPO_ROOT / "NATIVE_SHELL_VERSION"
    assert ver_file.is_file()
    raw = ver_file.read_text(encoding="utf-8").strip()
    assert raw.isdigit() and int(raw) >= 1


def test_deploy_script_supports_incremental_skip_and_force_flag():
    deploy_sh = REPO_ROOT / "scripts" / "deploy.sh"
    res = subprocess.run(
        ["bash", "-n", str(deploy_sh)], capture_output=True, text=True, check=False
    )
    assert res.returncode == 0, res.stderr

    text = deploy_sh.read_text(encoding="utf-8")
    assert "--force-rebuild-app" in text
    assert "FORCE_REBUILD_APP" in text
    assert ".native_sha256" in text
    assert "NATIVE_SHELL_VERSION" in text
    assert "[SKIP] Native Swift binaries unchanged" in text
    # Verify VERSION is not hashed inside compute_native_hash
    fn_block = text.split("compute_native_hash() {", 1)[1].split("}", 1)[0]
    assert 'VERSION"' not in fn_block or "NATIVE_SHELL_VERSION" in fn_block
    assert "$RUNTIME_DIR/VERSION" not in fn_block


def test_fix_codesign_keychain_script_syntax_and_check_mode():
    script = REPO_ROOT / "scripts" / "fix_codesign_keychain.sh"
    assert script.is_file()
    res = subprocess.run(["bash", "-n", str(script)], capture_output=True, text=True, check=False)
    assert res.returncode == 0, res.stderr

    text = script.read_text(encoding="utf-8")
    assert "set-key-partition-list" in text
    assert "--check" in text

    # Usage error on unknown flag (never modifies keychain)
    bad = subprocess.run(
        ["bash", str(script), "--bogus"], capture_output=True, text=True, check=False
    )
    assert bad.returncode != 0

"""Tests for Slice 6: release workflow, 1-line installer, Homebrew cask, and cask updater."""

from __future__ import annotations

import subprocess
from pathlib import Path

import yaml

from scripts.update_cask import update_cask_text

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_install_script_syntax_and_safety():
    script = REPO_ROOT / "install.sh"
    assert script.is_file()
    res = subprocess.run(["bash", "-n", str(script)], capture_output=True, text=True, check=False)
    assert res.returncode == 0, res.stderr

    text = script.read_text(encoding="utf-8")
    assert "shasum -a 256" in text
    assert "com.apple.quarantine" in text
    assert "arm64" in text
    assert "tailscale funnel" not in text.lower()
    # Must verify checksum before attaching DMG
    assert text.index("shasum -a 256") < text.index("hdiutil attach")


def test_homebrew_cask_and_updater():
    cask_path = REPO_ROOT / "Casks" / "macremote.rb"
    assert cask_path.is_file()
    text = cask_path.read_text(encoding="utf-8")
    assert 'cask "macremote"' in text
    assert 'app "MacRemote.app"' in text
    assert "depends_on arch: :arm64" in text
    assert 'depends_on macos: ">= :sonoma"' in text

    updated = update_cask_text(text, version="1.2.3", sha256="a" * 64)
    assert 'version "1.2.3"' in updated
    assert f'sha256 "{"a" * 64}"' in updated


def test_release_workflow_yaml_valid():
    wf_path = REPO_ROOT / ".github" / "workflows" / "release.yml"
    assert wf_path.is_file()
    data = yaml.safe_load(wf_path.read_text(encoding="utf-8"))
    # PyYAML parses bare 'on:' as boolean True
    triggers = data.get("on", data.get(True, {}))
    assert "push" in triggers and "v*" in triggers["push"]["tags"]
    assert "workflow_dispatch" in triggers
    assert data["permissions"]["contents"] == "write"
    steps = data["jobs"]["release"]["steps"]
    run_cmds = "\n".join(str(s.get("run", "")) for s in steps)
    assert "./scripts/build_release.sh" in run_cmds
    assert "./scripts/smoke_test_bundle.sh" in run_cmds
    assert "gh release create" in run_cmds

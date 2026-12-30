"""Tests for Slice 2: modular Swift app structure, EN/VI l10n, and bootstrap self-test."""

from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
APP_SRC_DIR = REPO_ROOT / "macos" / "MacRemoteApp"


def test_modular_swift_files_exist_and_legacy_launcher_removed():
    expected = {
        "L10n.swift",
        "RuntimeBootstrap.swift",
        "SystemIntegration.swift",
        "PairingWindow.swift",
        "OnboardingWindow.swift",
        "AppDelegate.swift",
        "main.swift",
    }
    actual = {p.name for p in APP_SRC_DIR.glob("*.swift")}
    assert expected.issubset(actual)
    assert not (REPO_ROOT / "daemon" / "launcher.swift").exists()


def test_onboarding_wizard_covers_all_four_steps():
    win_src = (APP_SRC_DIR / "OnboardingWindow.swift").read_text(encoding="utf-8")
    view_src = (APP_SRC_DIR / "OnboardingView.swift").read_text(encoding="utf-8")
    dash_src = (APP_SRC_DIR / "DashboardView.swift").read_text(encoding="utf-8")
    combined = win_src + "\n" + view_src
    assert "class OnboardingWindowController" in win_src
    assert "resumeStepKey" in win_src
    assert "requestAccessibility" in combined
    assert "requestScreenRecording" in combined
    assert "enableServe" in combined
    assert "toggleLaunchAtLogin" in combined
    assert "PairingCardView" in view_src
    assert "makeQRImage" in dash_src
    assert "submitPin" in dash_src


def test_swift_sources_never_invoke_tailscale_funnel():
    for swift_file in APP_SRC_DIR.glob("*.swift"):
        content = swift_file.read_text(encoding="utf-8").lower()
        assert "tailscale funnel" not in content
        assert '"funnel"' not in content


def test_swift_sources_use_l10n_and_loopback_default():
    l10n = (APP_SRC_DIR / "L10n.swift").read_text(encoding="utf-8")
    assert "MACREMOTE_LANG" in l10n
    assert "Locale.preferredLanguages" in l10n
    bootstrap = (APP_SRC_DIR / "RuntimeBootstrap.swift").read_text(encoding="utf-8")
    assert "HOST=127.0.0.1" in bootstrap
    assert "0o600" in bootstrap
    assert "0.0.0.0" not in bootstrap


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS Swift binary required")
def test_compiled_binary_version_and_bootstrap_self_test(tmp_path: Path):
    bin_path = REPO_ROOT / "build" / "MacRemote-check"
    swift_files = sorted(str(p) for p in APP_SRC_DIR.glob("*.swift"))
    arch = subprocess.check_output(["uname", "-m"], text=True).strip()
    bin_path.parent.mkdir(parents=True, exist_ok=True)
    if not bin_path.exists():
        subprocess.run(
            [
                "swiftc",
                "-O",
                "-target",
                f"{arch}-apple-macosx14.0",
                *swift_files,
                "-o",
                str(bin_path),
            ],
            check=True,
        )

    env_en = {**os.environ, "MACREMOTE_HOME": str(tmp_path / "rt"), "MACREMOTE_LANG": "en"}
    ver = subprocess.run(
        [str(bin_path), "--version"], env=env_en, capture_output=True, text=True, check=True
    )
    assert "lang en" in ver.stdout
    assert "shell " in ver.stdout

    env_vi = {**os.environ, "MACREMOTE_HOME": str(tmp_path / "rt"), "MACREMOTE_LANG": "vi"}
    ver_vi = subprocess.run(
        [str(bin_path), "--version"], env=env_vi, capture_output=True, text=True, check=True
    )
    assert "lang vi" in ver_vi.stdout

    boot = subprocess.run(
        [str(bin_path), "--self-test-bootstrap"],
        env=env_en,
        capture_output=True,
        text=True,
        check=True,
    )
    data = json.loads(boot.stdout)
    assert data["ok"] is True
    assert data["host"] == "127.0.0.1"
    assert isinstance(data["port"], int) and 8765 <= data["port"] <= 8799

    env_file = tmp_path / "rt" / "daemon" / ".env"
    assert env_file.is_file()
    mode = stat.S_IMODE(env_file.stat().st_mode)
    assert mode == 0o600
    content = env_file.read_text(encoding="utf-8")
    assert "HOST=127.0.0.1" in content
    token_line = next(line for line in content.splitlines() if line.startswith("MAC_REMOTE_TOKEN="))
    token_val = token_line.split("=", 1)[1]
    assert len(token_val) == 48
    # Ensure token was never leaked to stdout/stderr
    assert token_val not in boot.stdout
    assert token_val not in boot.stderr

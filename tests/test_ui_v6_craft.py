"""Tests for MacRemote UI/UX v6 — Obsidian & Luminous Glass Craft (React/TS)."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_concave_notch_sheet_replaces_legacy_wave() -> None:
    sheet_tsx = (ROOT / "frontend" / "src" / "components" / "ui" / "Sheet.tsx").read_text(
        encoding="utf-8"
    )
    glass_css = (ROOT / "frontend" / "src" / "styles" / "glass.css").read_text(encoding="utf-8")
    mac_tsx = (ROOT / "frontend" / "src" / "components" / "sheets" / "MacSheet.tsx").read_text(
        encoding="utf-8"
    )
    assert "ui-sheet-wave" not in sheet_tsx
    assert "ui-sheet-wave" not in glass_css
    assert 'className="ui-sheet-cap"' in sheet_tsx
    assert 'className="ui-sheet-rim"' in sheet_tsx
    assert 'className="ui-sheet-surface"' in sheet_tsx
    assert "has-luminous-wash" in sheet_tsx
    assert "luminousWash" in mac_tsx
    assert "mask-image:" in glass_css


def test_vernier_rulers_and_telemetry_sparkline_replace_static_bars() -> None:
    mac_tsx = (ROOT / "frontend" / "src" / "components" / "sheets" / "MacSheet.tsx").read_text(
        encoding="utf-8"
    )
    ruler_tsx = (ROOT / "frontend" / "src" / "components" / "ui" / "TickRuler.tsx").read_text(
        encoding="utf-8"
    )
    glass_css = (ROOT / "frontend" / "src" / "styles" / "glass.css").read_text(encoding="utf-8")
    assert "ui-stat-bars" not in mac_tsx
    assert 'id="mac-telemetry-wave"' in mac_tsx
    assert 'id="stat-battery-ruler"' in mac_tsx
    assert 'id="stat-latency-ruler"' in mac_tsx
    assert "ui-stat-ruler" in ruler_tsx
    assert "ui-stat-needle" in ruler_tsx
    assert ".ui-telemetry-wave" in glass_css


def test_sheet_rows_use_icon_medallions() -> None:
    for rel in (
        "frontend/src/components/sheets/MacSheet.tsx",
        "frontend/src/components/sheets/DisplaySheet.tsx",
    ):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert "ui-row-icon" in src, f"{rel} must include .ui-row-icon medallions"
        if rel.endswith("MacSheet.tsx"):
            assert "ui-row-trail" in src, f"{rel} nav rows must include .ui-row-trail"


def test_tactile_trackpad_and_orbital_cta_present() -> None:
    stage_tsx = (ROOT / "frontend" / "src" / "components" / "stage" / "ScreenStage.tsx").read_text(
        encoding="utf-8"
    )
    glass_css = (ROOT / "frontend" / "src" / "styles" / "glass.css").read_text(encoding="utf-8")
    assert "cta-ring mid" in stage_tsx
    assert "#trackpad::before" in glass_css
    assert "var(--trackpad-dot)" in glass_css


def test_phase1_flex_and_landscape_guards() -> None:
    glass_css = (ROOT / "frontend" / "src" / "styles" / "glass.css").read_text(encoding="utf-8")
    for sel in (
        ".kb-mode-chip {",
        ".kb-input-pill {",
        ".kb-input-action {",
        ".shortcut-item {",
        ".kv-item {",
    ):
        assert sel in glass_css, f"Missing base CSS rule {sel} in glass.css"
    assert ".app-shell:not(.is-duo-wide)" not in glass_css
    assert "(orientation: landscape) and (max-width: 899px)" in glass_css


def test_phase2_to_4_craft_contracts() -> None:
    sheet_tsx = (ROOT / "frontend" / "src" / "components" / "ui" / "Sheet.tsx").read_text(
        encoding="utf-8"
    )
    unlock_tsx = (
        ROOT / "frontend" / "src" / "components" / "sheets" / "UnlockModal.tsx"
    ).read_text(encoding="utf-8")
    index_html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert "onPointerDown" in sheet_tsx
    assert "is-dragging" in sheet_tsx
    assert "unlock-error" in unlock_tsx
    assert "ui-spinner" in unlock_tsx
    assert "maximum-scale=1.0" in index_html
    assert "user-scalable=no" in index_html


def test_iphone_ux_7_fixes_contracts() -> None:
    glass_css = (ROOT / "frontend" / "src" / "styles" / "glass.css").read_text(encoding="utf-8")
    kb_tsx = (
        ROOT / "frontend" / "src" / "components" / "keyboard" / "KeyboardDrawer.tsx"
    ).read_text(encoding="utf-8")
    stage_tsx = (ROOT / "frontend" / "src" / "components" / "stage" / "ScreenStage.tsx").read_text(
        encoding="utf-8"
    )
    display_tsx = (
        ROOT / "frontend" / "src" / "components" / "sheets" / "DisplaySheet.tsx"
    ).read_text(encoding="utf-8")
    stream_ts = (ROOT / "frontend" / "src" / "services" / "StreamController.ts").read_text(
        encoding="utf-8"
    )

    # HUD optical height 32px with 44px button hit-area
    assert ".hud-pill-face {" in glass_css
    assert "height: 32px;" in glass_css
    assert "hud-pill-btn" in stage_tsx
    # Keyboard drawer height synced & mini-trackpad shown when iOS kb is hidden
    assert "--kb-drawer-height" in kb_tsx
    assert "--kb-drawer-height" in glass_css
    assert "kb-ios-active" in kb_tsx
    assert "kb-ios-active" in glass_css
    # Toggle icon on Soạn/Trực tiếp chip
    assert "ArrowLeftRight" in kb_tsx
    # High-latency / relay alert card extracted into shared LatencyAlertCard
    alert_tsx = (
        ROOT / "frontend" / "src" / "components" / "ui" / "LatencyAlertCard.tsx"
    ).read_text(encoding="utf-8")
    assert "LatencyAlertCard" in display_tsx
    assert "relay-latency-alert-" in alert_tsx
    assert "btn-switch-low-quality-" in alert_tsx
    # Minimum optical cursor size on screen
    assert "minScreenPx" in stream_ts


def test_v1_release_contracts() -> None:
    version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
    assert re.match(r"^1\.\d+\.\d+$", version), f"Unexpected v1.x VERSION: {version}"
    shell_ver = int((ROOT / "NATIVE_SHELL_VERSION").read_text(encoding="utf-8").strip())
    assert shell_ver >= 2
    for rel in (
        "macos/MacRemoteApp/AppState.swift",
        "macos/MacRemoteApp/MenuBarPopoverView.swift",
        "macos/MacRemoteApp/CompanionWindowController.swift",
        "macos/MacRemoteApp/DashboardView.swift",
        "macos/MacRemoteApp/ShortcutsStudioView.swift",
        "macos/MacRemoteApp/DevicesSecurityView.swift",
        "macos/MacRemoteApp/MacSettingsView.swift",
        "frontend/src/components/sheets/OnboardingOverlay.tsx",
        "frontend/src/i18n/index.ts",
        "frontend/src/i18n/vi.ts",
        "frontend/src/i18n/en.ts",
    ):
        assert (ROOT / rel).is_file(), f"Missing v1.0.0 file: {rel}"


def test_local_cursor_not_hardcoded_hidden() -> None:
    stage_tsx = (ROOT / "frontend" / "src" / "components" / "stage" / "ScreenStage.tsx").read_text(
        encoding="utf-8"
    )
    stream_ts = (ROOT / "frontend" / "src" / "services" / "StreamController.ts").read_text(
        encoding="utf-8"
    )
    helper_swift = (ROOT / "daemon" / "capture_helper.swift").read_text(encoding="utf-8")

    assert (
        '"pointer-events-none absolute top-0 left-0 z-[4] hidden origin-top-left will-change-transform"'
        not in stage_tsx
    )
    assert 'this.dom.cursor?.classList.add("hidden")' not in stream_ts
    assert (
        "try await stream.updateConfiguration(scCfg)\n                encoder.requestKeyframe()"
        in helper_swift
    )

"""Regression tests for Redesign Phase 0 quick fixes (Section 1.1 + system theme default)."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GLASS_CSS = ROOT / "frontend" / "src" / "styles" / "glass.css"
CMD_TSX = ROOT / "frontend" / "src" / "components" / "sheets" / "CommandsSheet.tsx"
KB_TSX = ROOT / "frontend" / "src" / "components" / "keyboard" / "KeyboardDrawer.tsx"
DISP_TSX = ROOT / "frontend" / "src" / "components" / "sheets" / "DisplaySheet.tsx"
MAC_TSX = ROOT / "frontend" / "src" / "components" / "sheets" / "MacSheet.tsx"
REDUCER_TS = ROOT / "frontend" / "src" / "state" / "reducer.ts"


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def test_bug1_shortcut_class_names_unified() -> None:
    cmd = _read(CMD_TSX)
    css = _read(GLASS_CSS)
    for cls in ("shortcut-icon", "shortcut-text", "shortcut-group", "shortcut-label"):
        assert cls in cmd, f"CommandsSheet.tsx must use unified class .{cls}"
        assert f".{cls}" in css, f"glass.css must style .{cls}"
    for legacy in ("sc-meta", "sc-group", "sc-label", "sc-icon"):
        assert legacy not in cmd, f"CommandsSheet.tsx still uses mismatched class {legacy}"


def test_bug2_shortcut_reorder_class_and_44px_target() -> None:
    cmd = _read(CMD_TSX)
    css = _read(GLASS_CSS)
    assert "shortcut-move" not in cmd
    assert "shortcut-reorder" in cmd
    m = re.search(r"\.shortcut-reorder\s*\{([^}]*)\}", css)
    assert m, "glass.css must define .shortcut-reorder"
    block = m.group(1)
    assert "min-width: 44px" in block and "min-height: 44px" in block


def test_bug3_dictation_button_preserves_svg_icon() -> None:
    kb = _read(KB_TSX)
    assert 'id="btn-dictation"' in kb
    assert "<Mic " in kb
    assert "aria-label={listening ?" in kb


def test_bug4_danger_outline_uses_theme_token_not_hardcoded_pink() -> None:
    css = _read(GLASS_CSS)
    m = re.search(r"\.ui-chip\.destructive-outline\s*\{([^}]*)\}", css)
    assert m, "Missing .ui-chip.destructive-outline rule"
    assert "#ffb8b3" not in m.group(1).lower()
    assert "var(" in m.group(1)


def test_bug5_audio_warning_uses_theme_token() -> None:
    css = _read(GLASS_CSS)
    m = re.search(r"\.warn-text\s*\{([^}]*)\}", css)
    assert m, "Missing .warn-text rule"
    assert "#ffd580" not in m.group(1).lower()
    assert "var(" in m.group(1)


def test_bug6_trackpad_uses_theme_token_without_dark_gradient() -> None:
    css = _read(GLASS_CSS)
    m = re.search(r"#trackpad\s*\{([^}]*)\}", css)
    assert m, "Missing #trackpad rule"
    block = m.group(1)
    assert "linear-gradient" not in block, "#trackpad must not hardcode a dark gradient"
    assert "var(--trackpad-surface)" in block


def test_bug7_touch_mode_buttons_unified_labels_and_active_state() -> None:
    disp = _read(DISP_TSX)
    vi_dict = _read(ROOT / "frontend" / "src" / "i18n" / "vi.ts")
    assert 'id="btn-touch-direct"' in disp and 'id="btn-touch-trackpad"' in disp
    assert "aria-pressed={isDirect}" in disp
    assert "aria-pressed={!isDirect}" in disp
    assert 't("touchDirect")' in disp and 't("touchTrackpad")' in disp
    assert "Chạm thẳng" in vi_dict and "Di chuột" in vi_dict


def test_default_theme_is_system() -> None:
    reducer = _read(REDUCER_TS)
    mac = _read(MAC_TSX)
    assert re.search(r'theme:\s*"system"', reducer), "reducer.ts default theme must be 'system'"
    assert "data-theme-pref" in mac

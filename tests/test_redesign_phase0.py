"""Regression tests for Redesign Phase 0 quick fixes (Section 1.1 + system theme default)."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP_JS = ROOT / "web" / "app.js"
STYLE_CSS = ROOT / "web" / "style.css"
STORE_JS = ROOT / "web" / "modules" / "store.js"


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def test_bug1_shortcut_class_names_unified() -> None:
    app = _read(APP_JS)
    css = _read(STYLE_CSS)
    for cls in ("shortcut-icon", "shortcut-text", "shortcut-group", "shortcut-label"):
        assert cls in app, f"app.js must use unified class .{cls}"
        assert f".{cls}" in css, f"style.css must style .{cls}"
    for legacy in ("sc-meta", "sc-group", "sc-label", "sc-icon"):
        assert f'class="{legacy}"' not in app, f"app.js still uses mismatched class {legacy}"


def test_bug2_shortcut_reorder_class_and_44px_target() -> None:
    app = _read(APP_JS)
    css = _read(STYLE_CSS)
    assert 'mv.className = "shortcut-move"' not in app
    assert 'mv.className = "shortcut-reorder"' in app
    m = re.search(r"\.shortcut-reorder\s*\{([^}]*)\}", css)
    assert m, "style.css must define .shortcut-reorder"
    block = m.group(1)
    assert "min-width: 44px" in block and "min-height: 44px" in block


def test_bug3_dictation_button_preserves_svg_icon() -> None:
    app = _read(APP_JS)
    dict_block = app[
        app.index('on($("btn-dictation")') : app.index('on($("btn-refresh-shortcuts")')
    ]
    assert ".textContent =" not in dict_block, (
        "btn-dictation handler must not overwrite SVG icon with textContent"
    )
    assert 'setAttribute("aria-label"' in dict_block


def test_bug4_danger_outline_uses_theme_token_not_hardcoded_pink() -> None:
    css = _read(STYLE_CSS)
    m = re.search(r"\.chip-btn\.danger-outline\s*\{([^}]*)\}", css)
    assert m, "Missing .chip-btn.danger-outline rule"
    assert "#ffb8b3" not in m.group(1).lower()
    assert "var(" in m.group(1)


def test_bug5_audio_warning_uses_theme_token() -> None:
    css = _read(STYLE_CSS)
    m = re.search(r"\.warn-text\s*\{([^}]*)\}", css)
    assert m, "Missing .warn-text rule"
    assert "#ffd580" not in m.group(1).lower()
    assert "var(" in m.group(1)


def test_bug6_trackpad_uses_theme_token_without_dark_gradient() -> None:
    css = _read(STYLE_CSS)
    m = re.search(r"#trackpad\s*\{([^}]*)\}", css)
    assert m, "Missing #trackpad rule"
    block = m.group(1)
    assert "linear-gradient" not in block, "#trackpad must not hardcode a dark gradient"
    assert "var(--trackpad-surface)" in block


def test_bug7_touch_mode_buttons_unified_labels_and_active_state() -> None:
    app = _read(APP_JS)
    m = re.search(r"const isTp = .*?const isLive =", app, re.S)
    assert m, "Could not locate touch mode sync block in renderUI()"
    block = m.group(0)
    assert 'isTp ? "Trackpad"' not in block, "All touch mode buttons should share one label pair"
    assert 'setPressed($("ft-click-mode"), isTp)' not in block, (
        "ft-click-mode must not invert active highlight relative to other touch-mode buttons"
    )
    assert block.count('"Di chuột"') == 1
    assert block.count('"Chạm thẳng"') == 1
    assert block.count("touchLabel") >= 4
    assert block.count("!isTp") >= 3

    css = _read(STYLE_CSS)
    fm = re.search(r"\.floating-toolbar\s*\{([^}]*)\}", css)
    assert fm, "Missing .floating-toolbar rule"
    assert "flex-wrap: nowrap" in fm.group(1)


def test_default_theme_is_system() -> None:
    store = _read(STORE_JS)
    app = _read(APP_JS)
    assert re.search(r'theme:\s*"system"', store), "store.js default theme must be 'system'"
    assert 'st.theme || "dark"' not in app, "app.js fallback theme must be 'system'"
    assert "select-theme" in app

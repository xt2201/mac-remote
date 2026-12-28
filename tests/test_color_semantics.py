"""Tests ensuring neutral focus/selected semantics (red reserved for primary CTA / destructive)."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_neutral_ring_and_selected_tokens_defined() -> None:
    tokens = (ROOT / "web" / "theme" / "tokens.css").read_text(encoding="utf-8")
    assert "--ring:" in tokens
    assert "--selected-bg:" in tokens
    assert "--selected-fg:" in tokens
    assert "--ring-soft:" in tokens


def test_return_key_and_focus_ring_do_not_use_primary_red() -> None:
    buttons = (ROOT / "web" / "components" / "buttons.css").read_text(encoding="utf-8")
    kb = (ROOT / "web" / "screens" / "keyboard.css").read_text(encoding="utf-8")
    app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")

    m_key = re.search(r"\.ui-key\.primary\s*\{([^}]*)\}", buttons)
    assert m_key, "Missing .ui-key.primary"
    assert "var(--primary)" not in m_key.group(1)
    assert "var(--selected-bg)" in m_key.group(1)

    m_focus = re.search(r"\.kb-input-pill:focus-within\s*\{([^}]*)\}", kb)
    assert m_focus, "Missing .kb-input-pill:focus-within"
    assert "var(--primary" not in m_focus.group(1)
    assert "var(--ring)" in m_focus.group(1)

    assert 'typeBtn.classList.toggle("accent"' not in app


def test_light_theme_circle_btn_and_trackpad_use_strong_border() -> None:
    buttons = (ROOT / "web" / "components" / "buttons.css").read_text(encoding="utf-8")
    control = (ROOT / "web" / "screens" / "control.css").read_text(encoding="utf-8")
    m_circle = re.search(r"\.ui-circle-btn\s*\{([^}]*)\}", buttons)
    assert m_circle and "var(--border-strong)" in m_circle.group(1)
    m_tp = re.search(r"#trackpad\s*\{([^}]*)\}", control)
    assert m_tp and "var(--border-strong)" in m_tp.group(1)

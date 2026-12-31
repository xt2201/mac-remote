"""Tests ensuring neutral focus/selected semantics (red reserved for primary CTA / destructive)."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_neutral_ring_and_selected_tokens_defined() -> None:
    tokens = (ROOT / "frontend" / "src" / "styles" / "theme" / "tokens.css").read_text(
        encoding="utf-8"
    )
    assert "--ring:" in tokens
    assert "--selected-bg:" in tokens
    assert "--selected-fg:" in tokens
    assert "--ring-soft:" in tokens


def test_return_key_and_focus_ring_do_not_use_primary_red() -> None:
    glass_css = (ROOT / "frontend" / "src" / "styles" / "glass.css").read_text(encoding="utf-8")
    dock_tsx = (ROOT / "frontend" / "src" / "components" / "layout" / "Dock.tsx").read_text(
        encoding="utf-8"
    )
    m_key = re.search(r"\.ui-key\.primary\s*\{([^}]*)\}", glass_css)
    assert m_key, "Missing .ui-key.primary"
    assert "var(--primary)" not in m_key.group(1)
    assert "var(--selected-bg)" in m_key.group(1)

    m_focus = re.search(r"\.kb-input-pill:focus-within\s*\{([^}]*)\}", glass_css)
    assert m_focus, "Missing .kb-input-pill:focus-within"
    assert "var(--primary)" in m_focus.group(1)
    assert "var(--primary-soft)" in m_focus.group(1)

    m_ret = re.search(r"\.kb-grid-row\s+#kb-return-btn\s*\{([^}]*)\}", glass_css)
    assert m_ret, "Missing .kb-grid-row #kb-return-btn"
    assert "var(--primary)" in m_ret.group(1)
    assert "var(--primary-foreground)" in m_ret.group(1)

    assert "accent" not in dock_tsx


def test_circle_btn_and_trackpad_use_strong_border() -> None:
    glass_css = (ROOT / "frontend" / "src" / "styles" / "glass.css").read_text(encoding="utf-8")
    m_circle = re.search(r"\.ui-circle-btn\s*\{([^}]*)\}", glass_css)
    assert m_circle and "var(--border-strong)" in m_circle.group(1)
    m_tp = re.search(r"#trackpad\s*\{([^}]*)\}", glass_css)
    assert m_tp and "var(--border-strong)" in m_tp.group(1)

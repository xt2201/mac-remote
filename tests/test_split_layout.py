"""Tests for 3-detent split layout markup and CSS contracts."""

from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_split_handle_markup_and_css_present() -> None:
    app_tsx = (REPO_ROOT / "frontend" / "src" / "App.tsx").read_text(encoding="utf-8")
    handle_tsx = (
        REPO_ROOT / "frontend" / "src" / "components" / "layout" / "SplitHandle.tsx"
    ).read_text(encoding="utf-8")
    reducer_ts = (REPO_ROOT / "frontend" / "src" / "state" / "reducer.ts").read_text(
        encoding="utf-8"
    )
    glass_css = (REPO_ROOT / "frontend" / "src" / "styles" / "glass.css").read_text(
        encoding="utf-8"
    )
    assert 'splitMode: "screen"' in reducer_ts
    assert 'id="split-handle"' in handle_tsx
    assert 'role="separator"' in handle_tsx
    assert "data-split={state.splitMode}" in app_tsx
    assert '[data-split="balanced"]' in glass_css
    assert '[data-split="screen"]' in glass_css
    assert '[data-split="full"]' in glass_css

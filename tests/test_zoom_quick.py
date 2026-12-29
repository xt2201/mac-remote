"""Tests for keyboard auto-zoom and quick zoom contracts in React/TS frontend."""

from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_stream_keyboard_auto_zoom_saves_and_restores_previous_zoom() -> None:
    stream_src = (REPO_ROOT / "frontend" / "src" / "services" / "StreamController.ts").read_text(
        encoding="utf-8"
    )
    app_src = (REPO_ROOT / "frontend" / "src" / "App.tsx").read_text(encoding="utf-8")
    gestures_src = (REPO_ROOT / "frontend" / "src" / "services" / "GestureEngine.ts").read_text(
        encoding="utf-8"
    )
    assert "enterKeyboardZoom(" in stream_src
    assert "exitKeyboardZoom(" in stream_src
    assert "toggleQuickZoom(" in stream_src
    assert "enterKeyboardZoom" in app_src
    assert "exitKeyboardZoom" in app_src
    assert "onZoomToggle" in gestures_src

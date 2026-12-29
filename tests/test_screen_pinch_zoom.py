"""Contract tests for smooth 2-finger screen pinch-zoom/pan and default trackpad touch mode."""

from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_default_screen_touch_mode_is_trackpad() -> None:
    reducer_ts = (REPO_ROOT / "frontend" / "src" / "state" / "reducer.ts").read_text(
        encoding="utf-8"
    )
    assert 'screenTouchMode: "trackpad"' in reducer_ts


def test_screen_two_finger_pinch_and_rubber_band_contracts() -> None:
    gestures_ts = (REPO_ROOT / "frontend" / "src" / "services" / "GestureEngine.ts").read_text(
        encoding="utf-8"
    )
    math_ts = (REPO_ROOT / "frontend" / "src" / "core" / "math.ts").read_text(encoding="utf-8")
    assert "onZoomChange" in gestures_ts
    assert "onZoomEnd" in gestures_ts
    assert "export const ZOOM_MIN = 1;" in math_ts
    assert "export const ZOOM_MAX = 6;" in math_ts
    assert "export function rubberBandScale" in math_ts

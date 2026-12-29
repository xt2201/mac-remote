"""Regression tests for keyboard touch-action CSS and backend focus_hint contract."""

from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_keyboard_send_css_touch_action():
    """Keyboard accessory controls should disable double-tap delay on iOS Safari."""
    app_css = (REPO_ROOT / "frontend" / "src" / "styles" / "app.css").read_text(encoding="utf-8")
    kb_tsx = (
        REPO_ROOT / "frontend" / "src" / "components" / "keyboard" / "KeyboardDrawer.tsx"
    ).read_text(encoding="utf-8")
    assert "touch-action: manipulation;" in app_css
    assert "kb-input-action" in kb_tsx
    assert "kb-grid-row" in kb_tsx
    assert "computeLiveDiff" in kb_tsx
    assert "kb-live-toggle" in kb_tsx
    assert "kb-return-btn" in kb_tsx
    assert "kb-send-no-enter" in kb_tsx
    assert 'type={state.secureInput ? "password" : "text"}' in kb_tsx


def test_focus_hint_and_ibeam_backend_contract():
    """Dry-run cursor shape includes is_ibeam and get_focus_info reports text/secure fields."""
    from daemon.input_ctrl import InputController

    ctrl = InputController(dry_run=True)
    shape = ctrl.get_cursor_shape()
    assert shape is not None and "is_ibeam" in shape
    focus = ctrl.get_focus_info()
    assert focus == {"is_text": False, "secure": False, "role": "", "locked": False}

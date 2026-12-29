"""Regression tests for iPhone page-zoom lock and Mac lock-screen unlock reliability."""

from __future__ import annotations

from pathlib import Path

from daemon.input_ctrl import KEYCODES, NativeInputBackend

ROOT = Path(__file__).resolve().parent.parent


def test_viewport_meta_and_gesture_events_lock_pwa_page_zoom() -> None:
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "frontend" / "src" / "styles" / "glass.css").read_text(encoding="utf-8")
    app = (ROOT / "frontend" / "src" / "App.tsx").read_text(encoding="utf-8")

    # Remote desktop PWA uses custom pinch-zoom on the Mac stage; lock outer page zoom
    # so iOS Safari/PWA never accidentally zooms outer chrome and clips the right edge.
    assert "viewport-fit=cover" in html
    assert "maximum-scale=1" in html
    assert "user-scalable=no" in html
    assert "touch-action: manipulation;" in css
    assert "gesturestart" in app
    assert "gesturechange" in app


def test_type_unlock_secret_wakes_display_and_posts_ansi_keycodes_on_hid_tap() -> None:
    posted: list[tuple[int, int, int, bool]] = []
    wake_calls: list[list[str]] = []

    class FakeQuartz:
        kCGHIDEventTap = 0
        kCGEventFlagMaskShift = 1 << 17

        @staticmethod
        def CGMainDisplayID() -> int:
            return 1

        @staticmethod
        def CGDisplayIsAsleep(_did: int) -> bool:
            return True

        @staticmethod
        def CGEventCreateKeyboardEvent(_src: object, keycode: int, key_down: bool):
            return {"kc": keycode, "down": key_down, "flags": 0}

        @staticmethod
        def CGEventSetFlags(ev: dict[str, object], flags: int) -> None:
            ev["flags"] = flags

        @staticmethod
        def CGEventPost(tap: int, ev: dict[str, object]) -> None:
            posted.append((tap, int(ev["kc"]), int(ev["flags"]), bool(ev["down"])))

    backend = NativeInputBackend.__new__(NativeInputBackend)
    backend._Quartz = FakeQuartz
    backend._source = None
    backend._type_lock = __import__("threading").RLock()
    backend._is_locked = lambda: True

    def fake_wake() -> bool:
        wake_calls.append(["caffeinate"])
        return True

    backend._wake_display_for_unlock = fake_wake
    # Replace sleep in module temporarily? Patch time.sleep locally via monkeypatch not needed
    # since we keep tests fast with monkeypatching in caller; use real short password.
    backend._unlock_key_delay_sec = 0.0
    backend._unlock_settle_sec = 0.0
    backend.type_unlock_secret("Ab1!")

    assert wake_calls == [["caffeinate"]]
    # First event should be a harmless Shift wake tap on HID tap (keycode 56)
    assert posted[0] == (FakeQuartz.kCGHIDEventTap, 56, 0, True)
    assert posted[1] == (FakeQuartz.kCGHIDEventTap, 56, 0, False)

    # Extract key-down pairs (keycode, flags) after wake Shift tap
    downs = [(kc, fl) for (_tap, kc, fl, is_down) in posted[2:] if is_down]
    assert downs == [
        (KEYCODES["a"], FakeQuartz.kCGEventFlagMaskShift),  # 'A'
        (KEYCODES["b"], 0),  # 'b'
        (KEYCODES["1"], 0),  # '1'
        (KEYCODES["1"], FakeQuartz.kCGEventFlagMaskShift),  # '!'
        (KEYCODES["return"], 0),  # Enter
    ]
    assert all(tap == FakeQuartz.kCGHIDEventTap for tap, *_ in posted)


def test_app_reports_unlock_failure_when_mac_stays_locked() -> None:
    unlock = (ROOT / "frontend" / "src" / "components" / "sheets" / "UnlockModal.tsx").read_text(
        encoding="utf-8"
    )
    vi_dict = (ROOT / "frontend" / "src" / "i18n" / "vi.ts").read_text(encoding="utf-8")
    assert "res.unlocked === false" in unlock
    assert 't("unlockStillLocked")' in unlock
    assert "chưa mở khoá" in vi_dict

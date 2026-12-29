"""Reproducing tests for reported backend & frontend logic/UX bugs."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

os.environ["MACREMOTE_DRY_RUN"] = "1"

from daemon.config import SHORTCUTS_FILE, Settings
from daemon.input_ctrl import InputController, NativeInputBackend
from daemon.screen_ctrl import PKT_H264_DELTA, PKT_JPEG, ScreenController
from daemon.server import create_app

TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef"


def _auth() -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}"}


def test_native_click_posts_click_state_sequence():
    """Finder requires sequential clickState pairs (1, then 2) for real double-clicks."""
    posted: list[tuple[int, int]] = []

    class FakeQuartz:
        kCGMouseButtonLeft = 0
        kCGMouseButtonRight = 1
        kCGMouseButtonCenter = 2
        kCGEventLeftMouseDown = 1
        kCGEventLeftMouseUp = 2
        kCGEventRightMouseDown = 3
        kCGEventRightMouseUp = 4
        kCGEventOtherMouseDown = 25
        kCGEventOtherMouseUp = 26
        kCGMouseEventClickState = 1
        kCGHIDEventTap = 0

        @staticmethod
        def CGEventCreate(_):
            return object()

        @staticmethod
        def CGEventGetLocation(_):
            return SimpleNamespace(x=100.0, y=200.0)

        @staticmethod
        def CGEventCreateMouseEvent(_src, ev_type, _pos, _btn):
            return {"type": ev_type, "click_state": 0}

        @staticmethod
        def CGEventSetIntegerValueField(ev, _field, val):
            ev["click_state"] = val

        @staticmethod
        def CGEventPost(_tap, ev):
            posted.append((ev["type"], ev["click_state"]))

    backend = NativeInputBackend.__new__(NativeInputBackend)
    backend._Quartz = FakeQuartz
    backend._source = None
    backend._held_buttons = {"left"}

    backend.click("left", 2)
    assert posted == [(1, 1), (2, 1), (1, 2), (2, 2)]
    assert "left" not in backend._held_buttons

    posted.clear()
    backend.click("left", 5)
    assert posted == [(1, 1), (2, 1), (1, 2), (2, 2), (1, 3), (2, 3)]


def test_native_click_down_up_apply_and_sanitize_modifier_flags():
    """click/mouse_down/mouse_up apply requested modifier flags and clear otherwise."""
    events_posted: list[dict[str, int]] = []

    class FakeQuartz:
        kCGMouseButtonLeft = 0
        kCGMouseButtonRight = 1
        kCGMouseButtonCenter = 2
        kCGEventLeftMouseDown = 1
        kCGEventLeftMouseUp = 2
        kCGEventRightMouseDown = 3
        kCGEventRightMouseUp = 4
        kCGEventOtherMouseDown = 25
        kCGEventOtherMouseUp = 26
        kCGMouseEventClickState = 1
        kCGHIDEventTap = 0

        @staticmethod
        def CGEventCreate(_):
            return object()

        @staticmethod
        def CGEventGetLocation(_):
            return SimpleNamespace(x=100.0, y=200.0)

        @staticmethod
        def CGEventCreateMouseEvent(_src, ev_type, _pos, _btn):
            return {"type": ev_type, "click_state": 0, "flags": 1 << 18}

        @staticmethod
        def CGEventSetFlags(ev, flags):
            ev["flags"] = flags

        @staticmethod
        def CGEventSetIntegerValueField(ev, _field, val):
            ev["click_state"] = val

        @staticmethod
        def CGEventPost(_tap, ev):
            events_posted.append(ev)

    backend = NativeInputBackend.__new__(NativeInputBackend)
    backend._Quartz = FakeQuartz
    backend._source = None
    backend._held_buttons = {"left"}

    backend.click("left", 1, mods=["cmd"])
    assert len(events_posted) == 2
    assert all(ev["flags"] == (1 << 20) for ev in events_posted)
    assert "left" not in backend._held_buttons

    events_posted.clear()
    backend.mouse_down("left", mods=["shift"])
    backend.mouse_up("left", mods=["cmd", "unknown_mod"])
    assert [ev["flags"] for ev in events_posted] == [1 << 17, 1 << 20]

    events_posted.clear()
    backend.mouse_down("left", mods=["not_a_mod"])
    assert [ev["flags"] for ev in events_posted] == [0]


def test_input_controller_dry_run_click_releases_drag_and_records_mods():
    """DryRunInputBackend discards held buttons on click and sanitizes mods."""
    ctrl = InputController(dry_run=True)
    ctrl.mouse_down("left", mods=["shift"])
    assert "left" in ctrl.backend._held_buttons
    ctrl.click("left", 1, mods=["cmd", "invalid_mod"])
    assert "left" not in ctrl.backend._held_buttons
    ctrl.mouse_up("left", mods=["shift"])
    assert ctrl.backend.events == [
        {"t": "down", "btn": "left", "mods": ["shift"]},
        {"t": "click", "btn": "left", "count": 1, "mods": ["cmd"]},
        {"t": "up", "btn": "left", "mods": ["shift"]},
    ]


def test_shortcuts_vietnamese_labels_and_groups():
    """shortcuts.json exposes pure Vietnamese UI groups/labels while keeping app names & IDs."""
    raw = json.loads(SHORTCUTS_FILE.read_text(encoding="utf-8"))
    by_id = {item["id"]: item for item in raw["shortcuts"]}
    assert list(by_id.keys()) == [
        "open_finder",
        "open_safari",
        "open_terminal",
        "open_notes",
        "spotlight",
        "screenshot",
        "play_pause",
        "vol_mute_toggle",
        "vol_down",
        "vol_up",
    ]
    assert {
        by_id[k]["group"] for k in ("open_finder", "open_safari", "open_terminal", "open_notes")
    } == {"Ứng dụng"}
    assert {by_id[k]["group"] for k in ("spotlight", "screenshot")} == {"Hệ thống"}
    assert {by_id[k]["group"] for k in ("play_pause", "vol_mute_toggle", "vol_down", "vol_up")} == {
        "Phương tiện"
    }
    assert by_id["open_finder"]["label"] == "Finder"
    assert by_id["open_safari"]["label"] == "Safari"
    assert by_id["open_terminal"]["label"] == "Terminal"
    assert by_id["open_notes"]["label"] == "Notes"
    assert by_id["spotlight"]["label"] == "Spotlight"
    assert by_id["screenshot"]["label"] == "Chụp màn hình"
    assert by_id["play_pause"]["label"] == "Phát / Tạm dừng"
    assert by_id["vol_mute_toggle"]["label"] == "Tắt / Bật tiếng"
    assert by_id["vol_down"]["label"] == "Giảm âm lượng"
    assert by_id["vol_up"]["label"] == "Tăng âm lượng"
    assert by_id["open_finder"]["target"] == "Finder"
    assert by_id["screenshot"]["mods"] == ["cmd", "shift"]
    assert by_id["vol_mute_toggle"]["argv"][0] == "/usr/bin/osascript"


def test_native_click_clears_modifier_flags_to_prevent_ctrl_right_click():
    """Bug: stale Control modifier in CGEventSource turns left-click into right-click."""
    events_posted: list[dict[str, int]] = []

    class FakeQuartz:
        kCGMouseButtonLeft = 0
        kCGMouseButtonRight = 1
        kCGMouseButtonCenter = 2
        kCGEventLeftMouseDown = 1
        kCGEventLeftMouseUp = 2
        kCGEventRightMouseDown = 3
        kCGEventRightMouseUp = 4
        kCGEventOtherMouseDown = 25
        kCGEventOtherMouseUp = 26
        kCGMouseEventClickState = 1
        kCGHIDEventTap = 0

        @staticmethod
        def CGEventCreate(_):
            return object()

        @staticmethod
        def CGEventGetLocation(_):
            return SimpleNamespace(x=100.0, y=200.0)

        @staticmethod
        def CGEventCreateMouseEvent(_src, ev_type, _pos, _btn):
            return {"type": ev_type, "click_state": 0, "flags": 1 << 18}

        @staticmethod
        def CGEventSetFlags(ev, flags):
            ev["flags"] = flags

        @staticmethod
        def CGEventSetIntegerValueField(ev, _field, val):
            ev["click_state"] = val

        @staticmethod
        def CGEventPost(_tap, ev):
            events_posted.append(ev)

    backend = NativeInputBackend.__new__(NativeInputBackend)
    backend._Quartz = FakeQuartz
    backend._source = None
    backend._held_buttons = set()

    backend.click("left", 1)
    assert len(events_posted) == 2
    assert all(ev["flags"] == 0 for ev in events_posted)


def test_shortcuts_play_pause_uses_media_key_not_key_code_16():
    """Bug: shortcuts.json previously sent System Events key code 16 ('y')."""
    raw = json.loads(SHORTCUTS_FILE.read_text(encoding="utf-8"))
    by_id = {item["id"]: item for item in raw["shortcuts"]}
    play = by_id["play_pause"]
    assert play["type"] == "media_key"
    assert play["key"] == "play_pause"


def test_jpeg_dropped_only_increments_when_unconsumed_frame_overwritten():
    """Bug: _jpeg_dropped previously incremented on every JPEG frame because _latest_jpeg was never marked consumed."""
    ctrl = ScreenController(Path("/nonexistent"), dry_run=True)
    ev = asyncio.Event()
    ctrl._jpeg_subscribers.add(ev)

    ctrl._dispatch_packet(PKT_JPEG, 1000, b"frame1")
    assert ctrl.jpeg_dropped == 0
    ctrl.mark_jpeg_sent(ctrl.latest_jpeg[0])

    ctrl._dispatch_packet(PKT_JPEG, 2000, b"frame2")
    assert ctrl.jpeg_dropped == 0

    # Without consuming frame2, frame3 overwrites it -> 1 real drop
    ctrl._dispatch_packet(PKT_JPEG, 3000, b"frame3")
    assert ctrl.jpeg_dropped == 1


def test_h264_queue_full_requests_keyframe_when_dropping_delta(monkeypatch: pytest.MonkeyPatch):
    """Bug: dropping a delta frame from full H.264 queue did not request keyframe."""
    ctrl = ScreenController(Path("/nonexistent"), dry_run=False)
    q: asyncio.Queue[tuple[bytes, int, bool]] = asyncio.Queue(maxsize=1)
    q.put_nowait((b"old_delta", 100, False))
    ctrl._h264_queues.add(q)

    cmds: list[dict] = []

    async def fake_send(payload: dict) -> bool:
        cmds.append(payload)
        return True

    monkeypatch.setattr(ctrl, "_send_cmd", fake_send)

    async def run() -> None:
        ctrl._dispatch_packet(PKT_H264_DELTA, 200, b"new_delta")
        await asyncio.sleep(0)

    asyncio.run(run())
    assert any(c.get("cmd") == "request_keyframe" for c in cmds)


def test_privacy_dim_refused_if_initial_brightness_unreadable(monkeypatch: pytest.MonkeyPatch):
    """Bug: enabling Privacy Dim when brightness is None dimmed display to 0 with nothing to restore."""
    ctrl = ScreenController(Path("/nonexistent"), dry_run=False, enable_privacy_dim=True)
    monkeypatch.setattr(
        ctrl,
        "list_displays",
        lambda: [{"id": 1, "name": "Built-in", "can_dim": True, "brightness": None}],
    )
    sent: list[dict] = []

    async def fake_ensure() -> bool:
        return True

    async def fake_send(payload: dict) -> bool:
        sent.append(payload)
        return True

    monkeypatch.setattr(ctrl, "_ensure_helper_running", fake_ensure)
    monkeypatch.setattr(ctrl, "_send_cmd", fake_send)

    res = asyncio.run(ctrl.update_options(display_id=1, privacy_dim=True))
    assert res["privacy_dim"] is False
    assert sent == []


def test_control_ws_disconnect_restores_dim_and_quiet():
    """Bug: enabling Dim/Quiet while not streaming was not restored when control WS closed."""
    app = create_app(Settings(host="127.0.0.1", port=8765, token=TOKEN, dry_run=True))
    with TestClient(app) as client:
        with client.websocket_connect("/ws") as ws:
            ws.send_json({"t": "auth", "token": TOKEN, "protocol": 1})
            assert ws.receive_json()["t"] == "auth_ok"
            r = client.post(
                "/api/stream/options",
                headers=_auth(),
                json={"display_id": 1, "privacy_dim": True, "mute_mac": True},
            )
            assert r.status_code == 200
            assert r.json()["privacy_dim"] is True
            assert r.json()["mute_mac"] is True
        st = client.get("/api/status", headers=_auth()).json()
        assert st["privacy_dim_active"] is False
        assert st["mute_mac_active"] is False


def test_ws_auth_timeout_sends_structured_error_code(monkeypatch: pytest.MonkeyPatch):
    """Bug: WS 1008 on timeout did not send error code so client always popped Token modal."""
    import daemon.server as srv

    monkeypatch.setattr(srv, "WS_AUTH_TIMEOUT_SEC", 0.1)
    app = create_app(Settings(host="127.0.0.1", port=8765, token=TOKEN, dry_run=True))
    with (
        TestClient(app) as client,
        pytest.raises(WebSocketDisconnect) as exc,
        client.websocket_connect("/ws") as ws,
    ):
        ws.receive_json()
    assert exc.value.code == 1008
    assert exc.value.reason == "auth_timeout"


def test_cursor_sync_uses_requested_display_id():
    """Bug: _handle_fast_control ignored active display_id when reading cursor coordinates."""
    app = create_app(Settings(host="127.0.0.1", port=8765, token=TOKEN, dry_run=True))
    with TestClient(app) as client:
        client.post("/api/stream/options", headers=_auth(), json={"display_id": 2})
        with client.websocket_connect("/ws") as ws:
            ws.send_json({"t": "auth", "token": TOKEN, "protocol": 1})
            assert ws.receive_json()["t"] == "auth_ok"
            ws.send_json({"t": "move", "dx": 10, "dy": 5, "c": 123, "display_id": 2})
            reply = ws.receive_json()
            assert reply["t"] == "cursor"
            assert reply["display_id"] == 2


def test_frontend_contained_box_and_gesture_fixes():
    """Verify object-fit:contain math & gesture contracts exist in frontend/src/."""
    repo_root = Path(__file__).resolve().parent.parent
    math_ts = (repo_root / "frontend" / "src" / "core" / "math.ts").read_text(encoding="utf-8")
    math_test = (repo_root / "frontend" / "src" / "test" / "math.test.ts").read_text(
        encoding="utf-8"
    )
    gestures_ts = (repo_root / "frontend" / "src" / "services" / "GestureEngine.ts").read_text(
        encoding="utf-8"
    )
    assert "export function computeContainedBox" in math_ts
    assert "computeContainedBox" in math_test
    assert "touchcancel" in gestures_ts
    assert "maxFingers" in gestures_ts
    assert "zoom_in" in gestures_ts


def test_frontend_ui_and_logic_contracts():
    """Verify key UX/logic fixes remain in frontend/src/* and frontend/public/sw.js."""
    import re

    repo_root = Path(__file__).resolve().parent.parent
    src_dir = repo_root / "frontend" / "src"
    conn_ts = (src_dir / "services" / "ConnectionClient.ts").read_text(encoding="utf-8")
    kb_tsx = (src_dir / "components" / "keyboard" / "KeyboardDrawer.tsx").read_text(
        encoding="utf-8"
    )
    gestures_ts = (src_dir / "services" / "GestureEngine.ts").read_text(encoding="utf-8")
    cmd_tsx = (src_dir / "components" / "sheets" / "CommandsSheet.tsx").read_text(encoding="utf-8")
    reducer_ts = (src_dir / "state" / "reducer.ts").read_text(encoding="utf-8")
    services_tsx = (src_dir / "services" / "ServicesContext.tsx").read_text(encoding="utf-8")
    css_bundle = (
        (src_dir / "styles" / "app.css").read_text(encoding="utf-8")
        + "\n"
        + (src_dir / "styles" / "glass.css").read_text(encoding="utf-8")
    )
    sw_js = (repo_root / "frontend" / "public" / "sw.js").read_text(encoding="utf-8")

    assert "if (this.ws !== ws) return;" in conn_ts
    assert 'reason === "invalid_token"' in conn_ts
    assert "statsVisible: false" in reducer_ts
    assert "dragging:" in services_tsx
    assert "doubleTapCandidate" in gestures_ts
    assert "syncLiveDiff(" in kb_tsx
    assert 'id="kb-live-toggle"' in kb_tsx
    assert 'id="kb-return-btn"' in kb_tsx
    assert 'id="kb-send-no-enter"' in kb_tsx
    assert 'id="sheet-commands"' in cmd_tsx
    assert "ui-gesture-grid" in cmd_tsx
    assert 'key: "a", mods: ["cmd"]' in cmd_tsx
    assert 'key: "q", mods: ["cmd"]' in cmd_tsx
    assert 'key: "`", mods: ["cmd"]' in cmd_tsx
    assert 'key: "t", mods: ["cmd"]' in cmd_tsx
    assert 'name: "mission_control"' in cmd_tsx
    assert "min-width: 0;" in css_bundle
    assert "grid-template-columns: repeat(6, minmax(0, 1fr));" in css_bundle
    sc_py = (repo_root / "daemon" / "screen_ctrl.py").read_text(encoding="utf-8")
    assert "len(self._audio_queues) > 0" in sc_py

    m = re.search(r"macremote-shell-\d+\.\d+\.\d+-r(\d+)", sw_js)
    assert m is not None and int(m.group(1)) >= 38


def test_lock_screen_typing_and_dock_gestures():
    """Bug: lock screen blocked Cmd+V paste and gestures omitted Dock/fn flags."""
    typed: list[str] = []
    keycodes: list[tuple[int, int]] = []
    dock_notifs: list[str] = []

    backend = NativeInputBackend.__new__(NativeInputBackend)
    backend._Quartz = SimpleNamespace()
    backend._AppKit = SimpleNamespace()
    backend._source = None
    backend._paste_lock = __import__("threading").Lock()
    backend._is_locked = lambda: True
    backend._post_unicode = lambda text, flags=0: typed.append(text)
    backend._post_keycode = lambda kc, flags=0: keycodes.append((kc, flags))
    backend._send_dock_notification = lambda notif: dock_notifs.append(notif) or True

    # Lock screen typing must use _post_unicode + backspaces + enter without clipboard
    backend.type_text("secret123", enter=True, backspaces=2)
    assert typed == ["secret123"]
    assert keycodes[0] == (51, 0) and keycodes[1] == (51, 0)  # 2 backspaces
    assert keycodes[-1] == (36, 0)  # return

    # Mission Control / App Expose / Show Desktop invoke native Dock notification
    backend.gesture("mission_control")
    backend.gesture("app_expose")
    backend.gesture("show_desktop")
    assert dock_notifs == [
        "com.apple.expose.awake",
        "com.apple.expose.front.awake",
        "com.apple.showdesktop.awake",
    ]

    # Space switch falls back with ctrl | fn flags (0x840000)
    keycodes.clear()
    backend.gesture("space_left")
    assert keycodes[-1] == (123, (1 << 18) | (1 << 23))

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
    """Verify object-fit:contain math, no 2-finger Cmd+[, no 380ms click, touchcancel safety."""
    import subprocess

    repo_root = Path(__file__).resolve().parent.parent
    js_test = r"""
import assert from 'node:assert/strict';
import { computeContainedBox } from './web/screen.js';
import { TrackpadGestureEngine } from './web/gestures.js';

// 1. Contained box on 390x844 vertical screen with 1512x982 Mac display
const box = computeContainedBox(390, 844, 1512, 982);
assert.ok(box);
assert.equal(Math.round(box.drawW), 390);
assert.ok(box.offY > 280 && box.offY < 310);

// 2. TrackpadGestureEngine: 2-finger horizontal scroll must NOT fire nav_back/nav_forward
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.performance = globalThis.performance || { now: () => Date.now() };
const listeners = {};
const fakeEl = {
  addEventListener(name, fn) { listeners[name] = fn; },
  removeEventListener() {},
};
const sent = [];
const engine = new TrackpadGestureEngine(fakeEl, {
  send: (p) => { sent.push(p); return true; },
  onHud: () => {},
  getProfile: () => ({ natural_scroll: true, tap_to_click: true, two_finger_right_click: true }),
  getSettings: () => ({ sensitivity: 1.0, naturalScroll: true }),
});
const ev = (touches) => ({ touches, preventDefault() {} });
listeners.touchstart(ev([{ clientX: 50, clientY: 100 }, { clientX: 80, clientY: 100 }]));
listeners.touchmove(ev([{ clientX: 200, clientY: 100 }, { clientX: 230, clientY: 100 }]));
listeners.touchend(ev([]));
assert.ok(!sent.some((p) => p.t === 'gesture' && (p.name === 'nav_back' || p.name === 'nav_forward')));

// 3. touchcancel must NOT emit tap click
sent.length = 0;
listeners.touchstart(ev([{ clientX: 50, clientY: 50 }]));
listeners.touchcancel(ev([]));
assert.equal(sent.length, 0);

// 4. Dropped touchend after 2-finger touch must NOT stick maxFingers=2 and turn next 1-tap into right-click
sent.length = 0;
const evFull = (touches, changedTouches = touches) => ({ touches, changedTouches, preventDefault() {} });
listeners.touchstart(evFull([{ clientX: 10, clientY: 10 }, { clientX: 40, clientY: 10 }]));
// Simulate iOS swallowing touchend (no touchend fired) -> fresh 1-finger tap starts
listeners.touchstart(evFull([{ clientX: 20, clientY: 20 }]));
listeners.touchend(evFull([], [{ clientX: 20, clientY: 20 }]));
assert.deepEqual(sent, [{ t: 'click', btn: 'left', count: 1 }]);

// 5. 2-finger scroll with slight spread drift (<110px) must NOT misfire zoom_in/zoom_out
sent.length = 0;
listeners.touchstart(evFull([{ clientX: 100, clientY: 150 }, { clientX: 140, clientY: 150 }]));
listeners.touchmove(evFull([{ clientX: 100, clientY: 120 }, { clientX: 170, clientY: 120 }]));
listeners.touchmove(evFull([{ clientX: 100, clientY: 90 }, { clientX: 195, clientY: 90 }]));
listeners.touchend(evFull([]));
assert.ok(!sent.some((p) => p.t === 'gesture' && (p.name === 'zoom_in' || p.name === 'zoom_out')));
assert.ok(sent.some((p) => p.t === 'scroll'));

// 6. Explicit symmetric 2-finger spread (>110px opposite directions) DOES trigger zoom_in
sent.length = 0;
listeners.touchstart(evFull([{ clientX: 150, clientY: 150 }, { clientX: 170, clientY: 150 }]));
listeners.touchmove(evFull([{ clientX: 70, clientY: 150 }, { clientX: 250, clientY: 150 }]));
listeners.touchend(evFull([]));
assert.ok(sent.some((p) => p.t === 'gesture' && p.name === 'zoom_in'));

// 7. 4-finger swipe preserves startPos when 1 finger lifts early
sent.length = 0;
const engine4 = new TrackpadGestureEngine(fakeEl, {
  send: (p) => { sent.push(p); return true; },
  onHud: () => {},
  getProfile: () => ({
    natural_scroll: true,
    three_finger_drag: true,
    gesture_map: { '4_swipe_left': 'space_right', '4_swipe_up': 'mission_control' },
  }),
  getSettings: () => ({ sensitivity: 1.0, naturalScroll: true, gestureFingers: 'auto' }),
});
listeners.touchstart(evFull([
  { clientX: 100, clientY: 100 },
  { clientX: 120, clientY: 100 },
  { clientX: 140, clientY: 100 },
  { clientX: 160, clientY: 100 },
]));
listeners.touchmove(evFull([
  { clientX: 80, clientY: 100 },
  { clientX: 100, clientY: 100 },
  { clientX: 120, clientY: 100 },
  { clientX: 140, clientY: 100 },
]));
// One finger lifts mid-swipe -> remaining 3 continue
listeners.touchend(evFull([
  { clientX: 80, clientY: 100 },
  { clientX: 100, clientY: 100 },
  { clientX: 120, clientY: 100 },
], [{ clientX: 140, clientY: 100 }]));
listeners.touchmove(evFull([
  { clientX: 40, clientY: 100 },
  { clientX: 60, clientY: 100 },
  { clientX: 80, clientY: 100 },
]));
listeners.touchend(evFull([]));
assert.ok(sent.some((p) => p.t === 'gesture' && p.name === 'space_right'));
"""
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", js_test],
        cwd=str(repo_root),
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr


def test_frontend_ui_and_logic_contracts():
    """Verify key UX/logic fixes remain in web/index.html, web/style.css, web/app.js, web/modules/*, web/sw.js."""
    repo_root = Path(__file__).resolve().parent.parent
    app_js = (repo_root / "web" / "app.js").read_text(encoding="utf-8")
    conn_js = (repo_root / "web" / "modules" / "connection.js").read_text(encoding="utf-8")
    kb_js = (repo_root / "web" / "modules" / "keyboard.js").read_text(encoding="utf-8")
    gestures_js = (repo_root / "web" / "modules" / "gestures.js").read_text(encoding="utf-8")
    screen_js = (repo_root / "web" / "modules" / "stream.js").read_text(encoding="utf-8")
    store_js = (repo_root / "web" / "modules" / "store.js").read_text(encoding="utf-8")
    index_html = (repo_root / "web" / "index.html").read_text(encoding="utf-8")
    style_css = "\n".join(
        p.read_text(encoding="utf-8")
        for p in sorted((repo_root / "web" / "screens").glob("*.css"))
        + sorted((repo_root / "web" / "components").glob("*.css"))
    )
    sw_js = (repo_root / "web" / "sw.js").read_text(encoding="utf-8")

    assert "if (this.ws !== ws) return;" in conn_js
    assert 'reason === "invalid_token"' in conn_js
    assert "statsVisible: false" in store_js
    assert "this.showStats = Boolean(init.statsVisible);" in screen_js
    assert 'data-combo="a:cmd"' in index_html
    assert 'data-combo="q:cmd"' in index_html
    assert "min-width: 0;" in style_css
    assert "flex-direction: row;" in style_css
    assert "grid-template-columns: repeat(6, minmax(0, 1fr));" in style_css
    assert "function syncDrag(" in app_js
    assert "doubleTapCandidate" in gestures_js
    assert "syncLiveDiff(" in kb_js
    assert 'id="kb-live-toggle"' in index_html
    assert 'data-combo="`:cmd"' in index_html
    assert 'data-combo="t:cmd"' in index_html
    assert 'id="sheet-commands"' in index_html
    assert 'data-gesture="mission_control"' in index_html
    assert "ui-gesture-grid" in index_html
    assert 'id="kb-return-btn"' in index_html
    assert 'id="kb-send-no-enter"' in index_html
    sc_py = (repo_root / "daemon" / "screen_ctrl.py").read_text(encoding="utf-8")
    assert "len(self._audio_queues) > 0" in sc_py
    import re

    m = re.search(r"macremote-shell-0\.9\.0-r(\d+)", sw_js)
    assert m is not None and int(m.group(1)) >= 7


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

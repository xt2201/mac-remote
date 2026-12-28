"""Automated dry-run tests covering ACCEPTANCE.md security & contract requirements."""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

os.environ["MACREMOTE_DRY_RUN"] = "1"

from daemon.config import PROTOCOL_VERSION, Settings
from daemon.server import create_app
from daemon.trackpad_prefs import TrackpadProfile, build_gesture_map

TEST_TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef"
SECRET_TEXT = "Xin chào bí mật tiếng Việt 12345!"
SECRET_PASSWORD = "SuperSecretMacPassword!99"
SECRET_SDP = "v=0\r\no=secret-sdp-marker 123 456 IN IP4 100.64.0.1\r\n"


@pytest.fixture()
def app(tmp_path: Path):
    sc_path = tmp_path / "shortcuts.json"
    sc_path.write_text(
        json.dumps(
            {
                "shortcuts": [
                    {
                        "id": "safe_app",
                        "label": "Finder",
                        "icon": "folder",
                        "group": "Apps",
                        "type": "app",
                        "target": "Finder",
                    },
                    {
                        "id": "safe_hotkey",
                        "label": "Spotlight",
                        "icon": "search",
                        "group": "System",
                        "type": "hotkey",
                        "key": "space",
                        "mods": ["cmd"],
                    },
                ]
            }
        ),
        encoding="utf-8",
    )
    settings = Settings(
        host="127.0.0.1",
        port=8765,
        token=TEST_TOKEN,
        dry_run=True,
        shortcuts_path=sc_path,
        enable_unlock=True,
        enable_privacy_dim=True,
        enable_keep_quiet=True,
        enable_audio=True,
    )
    return create_app(settings)


@pytest.fixture()
def client(app):
    with TestClient(app) as c:
        yield c


def _auth_header(tok: str = TEST_TOKEN) -> dict[str, str]:
    return {"Authorization": f"Bearer {tok}"}


def test_refuses_non_loopback_bind():
    with pytest.raises(ValueError, match="non-loopback"):
        Settings(host="0.0.0.0", port=8765, token=TEST_TOKEN, dry_run=True).validate()


def test_health_and_auth_required(client: TestClient):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"ok": True}

    for path in ("/api/status", "/api/displays", "/api/trackpad-profile", "/api/shortcuts"):
        assert client.get(path).status_code == 401
        assert client.get(path, headers=_auth_header("wrong-token")).status_code == 401


def test_status_displays_trackpad_schemas(client: TestClient):
    st = client.get("/api/status", headers=_auth_header())
    assert st.status_code == 200
    data = st.json()
    assert data["ok"] is True
    assert data["protocol"] == PROTOCOL_VERSION
    assert isinstance(data["version"], str)
    assert isinstance(data["hostname"], str)
    assert isinstance(data["keep_awake"], bool)
    assert isinstance(data["accessibility_granted"], bool)
    assert isinstance(data["screen_recording_granted"], bool)
    assert isinstance(data["battery"], dict)
    assert "percent" in data["battery"] and "charging" in data["battery"]
    assert "streaming_clients" in data
    assert "features" in data

    disp = client.get("/api/displays", headers=_auth_header())
    assert disp.status_code == 200
    dlist = disp.json()["displays"]
    assert len(dlist) >= 1
    assert {"id", "name", "width", "height", "primary"}.issubset(dlist[0].keys())

    tp = client.get("/api/trackpad-profile", headers=_auth_header())
    assert tp.status_code == 200
    tp_json = tp.json()
    for key in (
        "natural_scroll",
        "tap_to_click",
        "two_finger_right_click",
        "momentum_scroll",
        "three_finger_drag",
        "gesture_finger_count",
        "gesture_map",
    ):
        assert key in tp_json

    tp_ref = client.post("/api/trackpad-profile/refresh", headers=_auth_header())
    assert tp_ref.status_code == 200


def test_three_finger_drag_maps_spaces_to_four_fingers():
    p = TrackpadProfile(
        three_finger_drag=True,
        four_finger_horiz_swipe=2,
        four_finger_vert_swipe=2,
    )
    m = build_gesture_map(p)
    assert p.gesture_finger_count == 4
    assert m["3_drag"] == "drag"
    assert m["4_swipe_left"] == "space_right"
    assert m["4_swipe_up"] == "mission_control"

    p2 = TrackpadProfile(
        three_finger_drag=False,
        three_finger_horiz_swipe=2,
        three_finger_vert_swipe=2,
    )
    m2 = build_gesture_map(p2)
    assert p2.gesture_finger_count == 3
    assert m2["3_swipe_left"] == "space_right"
    assert m2["3_swipe_up"] == "mission_control"


def test_shortcuts_whitelist(client: TestClient):
    r = client.get("/api/shortcuts", headers=_auth_header())
    assert r.status_code == 200
    ids = [s["id"] for s in r.json()["shortcuts"]]
    assert ids == ["safe_app", "safe_hotkey"]

    ok = client.post("/api/action/shortcut", headers=_auth_header(), json={"id": "safe_app"})
    assert ok.status_code == 200
    assert ok.json()["ok"] is True

    bad = client.post(
        "/api/action/shortcut",
        headers=_auth_header(),
        json={"id": "rm -rf /"},
    )
    assert bad.status_code in (400, 404)


def test_power_and_stream_options(client: TestClient):
    r1 = client.post("/api/action/power", headers=_auth_header(), json={"action": "keep_awake_on"})
    assert r1.status_code == 200
    assert r1.json()["keep_awake"] is True

    r2 = client.post("/api/action/power", headers=_auth_header(), json={"action": "keep_awake_off"})
    assert r2.status_code == 200
    assert r2.json()["keep_awake"] is False

    bad = client.post("/api/action/power", headers=_auth_header(), json={"action": "reboot_now"})
    assert bad.status_code == 400

    opt = client.post(
        "/api/stream/options",
        headers=_auth_header(),
        json={"display_id": 1, "quality": "sharp", "privacy_dim": True, "mute_mac": True},
    )
    assert opt.status_code == 200
    assert opt.json()["privacy_dim"] is True
    assert opt.json()["mute_mac"] is True

    opt_off = client.post(
        "/api/stream/options",
        headers=_auth_header(),
        json={"privacy_dim": False, "mute_mac": False},
    )
    assert opt_off.status_code == 200
    assert opt_off.json()["privacy_dim"] is False
    assert opt_off.json()["mute_mac"] is False


def test_ws_auth_origin_ping_gesture_and_release(client: TestClient):
    # Disallowed Origin must be rejected with 1008
    with (
        pytest.raises(WebSocketDisconnect) as exc,
        client.websocket_connect("/ws", headers={"origin": "https://evil.example"}),
    ):
        pass
    assert exc.value.code == 1008

    # Wrong token on first message -> 1008
    with (
        pytest.raises(WebSocketDisconnect) as exc2,
        client.websocket_connect("/ws", headers={"origin": "https://mac.tail123.ts.net"}) as ws,
    ):
        ws.send_json({"t": "auth", "token": "bad-token", "protocol": PROTOCOL_VERSION})
        ws.receive_json()
    assert exc2.value.code == 1008

    # Non-auth first message -> 1008
    with (
        pytest.raises(WebSocketDisconnect) as exc3,
        client.websocket_connect("/ws") as ws,
    ):
        ws.send_json({"t": "ping"})
        ws.receive_json()
    assert exc3.value.code == 1008

    # Valid auth -> ping/pong, gesture validation, mouse release on disconnect
    with client.websocket_connect("/ws", headers={"origin": "https://mac.tail123.ts.net"}) as ws:
        ws.send_json({"t": "auth", "token": TEST_TOKEN, "protocol": PROTOCOL_VERSION})
        ack = ws.receive_json()
        assert ack["t"] == "auth_ok"
        assert ack["protocol"] == PROTOCOL_VERSION

        ws.send_json({"t": "ping"})
        assert ws.receive_json()["t"] == "pong"

        ws.send_json({"t": "ping", "c": 1234})
        pong = ws.receive_json()
        assert pong["t"] == "pong" and pong["c"] == 1234

        ws.send_json({"t": "gesture", "name": "invalid_gesture_xyz"})
        err = ws.receive_json()
        assert err["t"] == "error"
        assert err["code"] == "invalid_gesture"

        ws.send_json({"t": "gesture", "name": "mission_control"})
        ws.send_json({"t": "down", "btn": "left"})
        ws.send_json({"t": "move", "dx": 5.0, "dy": -2.0, "c": 5678})
        cur = ws.receive_json()
        assert cur["t"] == "cursor" and cur["c"] == 5678
        assert 0.0 <= cur["nx"] <= 1.0 and 0.0 <= cur["ny"] <= 1.0
        ws.send_json({"t": "scroll", "dx": 0, "dy": -12})
        ws.send_json({"t": "key", "key": "c", "mods": ["cmd"]})
        ws.send_json({"t": "text", "value": SECRET_TEXT, "enter": False})
        ws.send_json({"t": "ping"})
        assert ws.receive_json()["t"] == "pong"

    # Ensure held left mouse button was released on WS disconnect
    events = client.app.state.macremote.input_ctrl.backend.events
    assert events[-1] == {"t": "up", "btn": "left"}


def test_ws_screen_fallback_and_auth(client: TestClient):
    with (
        pytest.raises(WebSocketDisconnect) as exc,
        client.websocket_connect("/ws/screen", headers={"origin": "https://evil.example"}),
    ):
        pass
    assert exc.value.code == 1008

    with client.websocket_connect("/ws/screen", headers={"origin": "http://127.0.0.1:8765"}) as ws:
        ws.send_json({"t": "auth", "token": TEST_TOKEN, "protocol": PROTOCOL_VERSION})
        ack = ws.receive_json()
        assert ack["t"] == "auth_ok"
        assert ack["mode"] == "jpeg"
        jpeg = ws.receive_bytes()
        assert jpeg[:2] == b"\xff\xd8"

    # v2 framed header + ACK flow control
    with client.websocket_connect("/ws/screen", headers={"origin": "http://127.0.0.1:8765"}) as ws:
        ws.send_json(
            {"t": "auth", "token": TEST_TOKEN, "protocol": PROTOCOL_VERSION, "frame_hdr": True}
        )
        ack = ws.receive_json()
        assert ack["t"] == "auth_ok" and ack["frame_hdr"] is True
        framed = ws.receive_bytes()
        assert len(framed) > 12 and framed[12:14] == b"\xff\xd8"
        ws.send_json({"t": "ack", "seq": 1})


def test_metrics_endpoint(client: TestClient):
    assert client.get("/api/metrics").status_code == 401
    r = client.get("/api/metrics", headers=_auth_header())
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True
    assert "mode" in body and "tailscale_path" in body and "jpeg_dropped" in body


def test_pwa_shell_assets_send_no_cache_header(client: TestClient):
    for path in (
        "/",
        "/sw.js",
        "/app.js",
        "/theme/theme.css",
        "/theme/tokens.css",
        "/components/buttons.css",
        "/screens/control.css",
        "/gallery.html",
    ):
        resp = client.get(path)
        assert resp.status_code == 200, path
        assert "no-cache" in resp.headers.get("cache-control", ""), (path, resp.headers)


def test_webrtc_offer_rejects_unknown_display_id(client: TestClient):
    resp = client.post(
        "/api/webrtc/offer",
        headers=_auth_header(),
        json={
            "sdp": SECRET_SDP,
            "type": "offer",
            "display_id": 99999,
            "quality": "auto",
            "audio": False,
        },
    )
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Display not found"


def test_sensitive_data_never_logged(
    client: TestClient, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
):
    import daemon.server as srv

    monkeypatch.setattr(srv, "is_screen_locked", lambda *, dry_run=False: True)
    caplog.set_level(logging.DEBUG)

    # Trigger auth failure, text input, unlock, and WebRTC SDP offer
    client.get("/api/status", headers=_auth_header("wrong-token"))
    client.post(
        "/api/webrtc/offer",
        headers=_auth_header(),
        json={
            "sdp": SECRET_SDP,
            "type": "offer",
            "display_id": 1,
            "quality": "auto",
            "audio": False,
        },
    )
    client.post(
        "/api/action/unlock",
        headers=_auth_header(),
        json={"password": SECRET_PASSWORD},
    )
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"t": "auth", "token": TEST_TOKEN, "protocol": PROTOCOL_VERSION})
        ws.receive_json()
        ws.send_json({"t": "text", "value": SECRET_TEXT, "enter": False})
        ws.send_json({"t": "ping"})
        ws.receive_json()

    combined = "\n".join(rec.getMessage() for rec in caplog.records)
    assert TEST_TOKEN not in combined
    assert SECRET_TEXT not in combined
    assert SECRET_PASSWORD not in combined
    assert "secret-sdp-marker" not in combined


def test_unlock_refused_when_screen_not_locked(client: TestClient):
    r = client.post(
        "/api/action/unlock",
        headers=_auth_header(),
        json={"password": SECRET_PASSWORD},
    )
    assert r.status_code == 409
    events = client.app.state.macremote.input_ctrl.backend.events
    assert not any(ev.get("t") == "unlock" for ev in events)


def test_parse_screen_locked_fail_closed():
    from daemon.power_ctrl import parse_screen_locked

    assert parse_screen_locked(None) is False
    assert parse_screen_locked({}) is False
    assert parse_screen_locked({"CGSSessionScreenIsLocked": 0}) is False
    assert parse_screen_locked({"CGSSessionScreenIsLocked": False}) is False
    assert parse_screen_locked({"CGSSessionScreenIsLocked": "1"}) is False
    assert parse_screen_locked({"CGSSessionScreenIsLocked": True}) is True
    assert parse_screen_locked({"CGSSessionScreenIsLocked": 1}) is True


def test_unlock_rate_limit(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    import daemon.server as srv

    monkeypatch.setattr(srv, "is_screen_locked", lambda *, dry_run=False: True)
    statuses = [
        client.post(
            "/api/action/unlock",
            headers=_auth_header(),
            json={"password": "attempt"},
        ).status_code
        for _ in range(7)
    ]
    assert statuses[:5] == [200, 200, 200, 200, 200]
    assert 429 in statuses[5:]


def test_ws_auth_timeout_closes_1008(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    import daemon.server as srv

    monkeypatch.setattr(srv, "WS_AUTH_TIMEOUT_SEC", 0.15)
    with (
        pytest.raises(WebSocketDisconnect) as exc,
        client.websocket_connect("/ws") as ws,
    ):
        ws.receive_json()
    assert exc.value.code == 1008


def test_protocol_mismatch_rejected(client: TestClient):
    with (
        pytest.raises(WebSocketDisconnect) as exc,
        client.websocket_connect("/ws") as ws,
    ):
        ws.send_json({"t": "auth", "token": TEST_TOKEN, "protocol": 999})
        err = ws.receive_json()
        assert err["t"] == "error"
        assert err["code"] == "protocol_mismatch"
        ws.receive_json()
    assert exc.value.code == 1008


def test_unlock_disabled_returns_404(tmp_path: Path):
    sc_path = tmp_path / "shortcuts.json"
    sc_path.write_text('{"shortcuts": []}', encoding="utf-8")
    settings = Settings(
        host="127.0.0.1",
        port=8765,
        token=TEST_TOKEN,
        dry_run=True,
        shortcuts_path=sc_path,
        enable_unlock=False,
    )
    with TestClient(create_app(settings)) as c:
        r = c.post("/api/action/unlock", headers=_auth_header(), json={"password": "pw"})
        assert r.status_code == 404


def test_ws_move_and_move_abs_echo_seq(client: TestClient):
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"t": "auth", "token": TEST_TOKEN, "protocol": PROTOCOL_VERSION})
        assert ws.receive_json()["t"] == "auth_ok"

        ws.send_json({"t": "move_abs", "nx": 0.25, "ny": 0.4, "seq": 10})
        cur0 = ws.receive_json()
        assert cur0["t"] == "cursor"
        assert cur0["seq"] == 10
        assert abs(cur0["nx"] - 0.25) < 0.001
        assert abs(cur0["ny"] - 0.4) < 0.001

        ws.send_json({"t": "move", "dx": 151.2, "dy": 0.0, "seq": 11, "c": 100})
        cur1 = ws.receive_json()
        assert cur1["t"] == "cursor"
        assert cur1["seq"] == 11
        assert cur1["c"] == 100
        assert abs(cur1["nx"] - 0.35) < 0.002


def test_js_reconcile_cursor_prevents_snapback():
    import subprocess

    script = """
import assert from "node:assert/strict";
import { reconcileCursor } from "./web/screen.js";

// Simulate 3 rapid swipes in flight: seq 1 (+0.1), seq 2 (+0.1), seq 3 (+0.1)
const st = {
  cursorNx: 0.8,
  cursorNy: 0.5,
  lastAckedSeq: 0,
  pendingMoves: [
    { seq: 1, dnx: 0.1, dny: 0 },
    { seq: 2, dnx: 0.1, dny: 0 },
    { seq: 3, dnx: 0.1, dny: 0 },
  ],
};

// Stale reply for seq 1 arrives (Mac at 0.6): local cursor MUST stay at 0.8, NOT snap back to 0.6!
assert.equal(reconcileCursor(st, { nx: 0.6, ny: 0.5, seq: 1 }), true);
assert.ok(Math.abs(st.cursorNx - 0.8) < 1e-6, `snapped back to ${st.cursorNx}`);
assert.equal(st.pendingMoves.length, 2);

// Out-of-order older seq 0 arrives: must be ignored
assert.equal(reconcileCursor(st, { nx: 0.5, ny: 0.5, seq: 0 }), false);
assert.ok(Math.abs(st.cursorNx - 0.8) < 1e-6);

// Idle Mac cursor push while moves are still in flight: must be ignored
assert.equal(reconcileCursor(st, { nx: 0.2, ny: 0.2, src: "mac" }), false);
assert.ok(Math.abs(st.cursorNx - 0.8) < 1e-6);

// Final ACK for seq 3 arrives (Mac actually clamped/landed at 0.79): converges cleanly!
assert.equal(reconcileCursor(st, { nx: 0.79, ny: 0.5, seq: 3 }), true);
assert.equal(st.pendingMoves.length, 0);
assert.ok(Math.abs(st.cursorNx - 0.79) < 1e-6);

// Now idle: physical MacBook trackpad moves cursor to (0.2, 0.3) -> snaps immediately!
assert.equal(reconcileCursor(st, { nx: 0.2, ny: 0.3, src: "mac" }), true);
assert.ok(Math.abs(st.cursorNx - 0.2) < 1e-6);
assert.ok(Math.abs(st.cursorNy - 0.3) < 1e-6);
console.log("JS_RECONCILE_OK");
"""
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
        check=True,
    )
    assert "JS_RECONCILE_OK" in proc.stdout


def test_ws_keyframe_cursor_dims_and_shape(client: TestClient):
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"t": "auth", "token": TEST_TOKEN, "protocol": PROTOCOL_VERSION})
        assert ws.receive_json()["t"] == "auth_ok"

        ws.send_json({"t": "move_abs", "nx": 0.5, "ny": 0.5, "seq": 1})
        cur = ws.receive_json()
        assert cur["t"] == "cursor"
        assert cur["w"] > 0 and cur["h"] > 0

        ws.send_json({"t": "cursor_shape_get"})
        shape = ws.receive_json()
        assert shape["t"] == "cursor_shape"
        for field in ("id", "w", "h", "hot_x", "hot_y"):
            assert field in shape

        ws.send_json({"t": "keyframe"})
        ws.send_json({"t": "ping", "c": 42})
        pong = ws.receive_json()
        assert pong["t"] == "pong" and pong["c"] == 42

    m = client.get("/api/metrics", headers=_auth_header())
    assert m.status_code == 200
    assert m.json()["keyframe_requests"] >= 1
    assert "stream_recoveries" in m.json()


def test_screen_ctrl_h264_recovers_after_flush():
    import asyncio

    from daemon.screen_ctrl import PKT_H264_DELTA, PKT_H264_KEYFRAME, ScreenController

    ctrl = ScreenController(Path("/nonexistent"), dry_run=True)
    q: asyncio.Queue[tuple[bytes, int, bool]] = asyncio.Queue(maxsize=2)
    ctrl._h264_queues.add(q)

    # Fill queue with deltas -> overflow triggers _h264_wait_kf
    ctrl._dispatch_packet(PKT_H264_DELTA, 1000, b"d1")
    ctrl._dispatch_packet(PKT_H264_DELTA, 2000, b"d2")
    ctrl._dispatch_packet(PKT_H264_DELTA, 3000, b"d3")
    assert q in ctrl._h264_wait_kf
    assert ctrl.keyframe_requests >= 1

    # Deltas are skipped while waiting for IDR
    ctrl._dispatch_packet(PKT_H264_DELTA, 4000, b"d4")
    assert q.empty()

    # Arriving IDR clears _h264_wait_kf and flows straight through
    ctrl._dispatch_packet(PKT_H264_KEYFRAME, 5000, b"idr")
    assert q not in ctrl._h264_wait_kf
    data, pts, is_kf = q.get_nowait()
    assert data == b"idr" and pts == 5000 and is_kf is True


def test_stream_trace_and_adaptive_timeouts(client: TestClient):
    assert client.post("/api/stream/trace", json={"event": "webrtc_fallback"}).status_code == 401
    r = client.post(
        "/api/stream/trace",
        headers=_auth_header(),
        json={
            "event": "webrtc_fallback",
            "reason": "stall_zero_decoded",
            "mode": "webrtc",
            "transport_pref": "auto",
            "ice_state": "connected",
            "conn_state": "connected",
            "dc_state": "open",
            "path": "relay (hkg)",
            "rtt_ms": 850,
            "frames_decoded": 0,
            "elapsed_ms": 4500,
        },
    )
    assert r.status_code == 200 and r.json()["ok"] is True

    m = client.get("/api/metrics", headers=_auth_header())
    assert m.status_code == 200
    trace = m.json()["last_trace"]
    assert trace["event"] == "webrtc_fallback"
    assert trace["reason"] == "stall_zero_decoded"
    assert trace["path"] == "relay (hkg)"

    import subprocess

    script = """
import assert from "node:assert/strict";
import { computeStreamTimeouts } from "./web/screen.js";

const fast = computeStreamTimeouts("direct (192.168.1.5:41641)", 12);
assert.equal(fast.isHighLatency, false);
assert.equal(fast.connectTimeoutMs, 8000);
assert.equal(fast.stallFallbackMs, 3000);

const relay = computeStreamTimeouts("relay (hkg)", 20);
assert.equal(relay.isHighLatency, true);
assert.equal(relay.connectTimeoutMs, 15000);
assert.equal(relay.disconnectGraceMs, 6000);
assert.equal(relay.stallFallbackMs, 6000);

const highRtt = computeStreamTimeouts("local", 180);
assert.equal(highRtt.isHighLatency, true);
console.log("ADAPTIVE_TIMEOUTS_OK");
"""
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
        check=True,
    )
    assert "ADAPTIVE_TIMEOUTS_OK" in proc.stdout


def test_ws_screen_clean_shutdown_and_no_spurious_fallback(
    client: TestClient, caplog: pytest.LogCaptureFixture
):
    import gc
    from pathlib import Path

    # Verify ws_screen disconnect cancels inner tasks cleanly with zero pending-task warnings.
    with caplog.at_level(logging.ERROR, logger="asyncio"):
        with client.websocket_connect(
            "/ws/screen", headers={"origin": "http://127.0.0.1:8765"}
        ) as ws:
            ws.send_json(
                {"t": "auth", "token": TEST_TOKEN, "protocol": PROTOCOL_VERSION, "frame_hdr": True}
            )
            ack = ws.receive_json()
            assert ack["t"] == "auth_ok"
            ws.receive_bytes()
        gc.collect()
    assert not any("Task was destroyed" in r.getMessage() for r in caplog.records)

    # Verify server raises ACK timeout to 5.0s and uses unified meta_queue cleanly.
    srv_src = Path("daemon/server.py").read_text(encoding="utf-8")
    assert "timeout=5.0" in srv_src
    assert "meta_queue" in srv_src

    # Verify WebRTC keeps connected session (lastDecodedCount > 0) and preserves tailscalePath.
    screen_src = Path("web/modules/stream.js").read_text(encoding="utf-8")
    assert "this.metrics.tailscalePath" in screen_src
    assert 'lastDecodedCount > 0 && pc.connectionState === "connected"' in screen_src
    assert '"stall_after_idr"' not in screen_src

    # Verify daemon WebRTC skips external STUN (5s ICE gathering timeout on Tailscale).
    sc_src = Path("daemon/screen_ctrl.py").read_text(encoding="utf-8")
    assert "RTCConfiguration(iceServers=[])" in sc_src


def test_ws_click_down_up_with_mods_and_release_on_click(client: TestClient):
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"t": "auth", "token": TEST_TOKEN, "protocol": PROTOCOL_VERSION})
        assert ws.receive_json()["t"] == "auth_ok"

        ws.send_json({"t": "down", "btn": "left", "mods": ["shift"]})
        ws.send_json({"t": "click", "btn": "left", "count": 1, "mods": ["cmd"]})
        ws.send_json({"t": "up", "btn": "left", "mods": ["shift"]})
        ws.send_json({"t": "click", "btn": "left", "count": 2, "mods": "invalid"})
        ws.send_json({"t": "ping"})
        assert ws.receive_json()["t"] == "pong"

    ctrl = client.app.state.macremote.input_ctrl
    assert "left" not in ctrl.backend._held_buttons
    assert ctrl.backend.events == [
        {"t": "down", "btn": "left", "mods": ["shift"]},
        {"t": "click", "btn": "left", "count": 1, "mods": ["cmd"]},
        {"t": "up", "btn": "left", "mods": ["shift"]},
        {"t": "click", "btn": "left", "count": 2},
    ]


def test_ws_initial_focus_hint_sets_initial_true(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    import daemon.server as srv
    from daemon.input_ctrl import InputController
    from daemon.power_ctrl import PowerController
    from daemon.screen_ctrl import ScreenController
    from daemon.shortcuts_ctrl import ShortcutsController

    sc_path = tmp_path / "shortcuts.json"
    sc_path.write_text('{"shortcuts": []}', encoding="utf-8")

    monkeypatch.setattr(srv, "configure_logging", lambda **_kw: None)
    monkeypatch.setattr(
        srv, "InputController", lambda *, dry_run=False: InputController(dry_run=True)
    )
    monkeypatch.setattr(
        srv, "PowerController", lambda *, dry_run=False: PowerController(dry_run=True)
    )
    monkeypatch.setattr(
        srv,
        "ShortcutsController",
        lambda path, inp, *, dry_run=False: ShortcutsController(path, inp, dry_run=True),
    )
    monkeypatch.setattr(
        srv,
        "ScreenController",
        lambda helper_path, *, dry_run=False, **kw: ScreenController(
            helper_path, dry_run=True, **kw
        ),
    )
    monkeypatch.setattr(
        srv,
        "read_trackpad_profile",
        lambda *, dry_run=False: TrackpadProfile(),
    )

    settings = Settings(
        host="127.0.0.1",
        port=8765,
        token=TEST_TOKEN,
        dry_run=False,
        shortcuts_path=sc_path,
    )
    with TestClient(create_app(settings)) as c, c.websocket_connect("/ws") as ws:
        ws.send_json({"t": "auth", "token": TEST_TOKEN, "protocol": PROTOCOL_VERSION})
        assert ws.receive_json()["t"] == "auth_ok"
        assert ws.receive_json()["t"] == "cursor"
        assert ws.receive_json()["t"] == "cursor_shape"
        init_focus = ws.receive_json()
        assert init_focus["t"] == "focus_hint"
        assert init_focus["initial"] is True

        ws.send_json({"t": "click", "btn": "left", "count": 1})
        click_focus = None
        for _ in range(5):
            msg = ws.receive_json()
            if msg["t"] == "focus_hint":
                click_focus = msg
                break
        assert click_focus is not None
        assert click_focus.get("initial") is not True

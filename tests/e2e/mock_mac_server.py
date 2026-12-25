"""Lightweight mock Mac FastAPI server for Playwright E2E tests.

Serves the real `web/` directory with proper ES module MIME types and mocks all
MacRemote REST and WebSocket endpoints without touching real macOS hardware or
reading `daemon/.env`.
"""

from __future__ import annotations

import asyncio
import contextlib
import copy
import json
import mimetypes
import struct
import time
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

REPO_ROOT = Path(__file__).resolve().parents[2]
WEB_DIR = REPO_ROOT / "web"
SHORTCUTS_PATH = REPO_ROOT / "daemon" / "shortcuts.json"

MOCK_TOKEN = "test-token-123456"
PROTOCOL_VERSION = 1
JPEG_FRAME_HDR = struct.Struct(">IIHH")  # seq, server_ts_ms, enc_ms_x10, reserved

# Ensure proper ES module MIME types regardless of host mimetypes DB.
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("application/json", ".json")
mimetypes.add_type("image/svg+xml", ".svg")


def _make_sample_jpeg() -> bytes:
    """Return a valid JPEG frame for `<img id="screen-jpeg">` E2E checks."""
    try:
        import io

        from PIL import Image

        buf = io.BytesIO()
        img = Image.new("RGB", (160, 100), (24, 34, 48))
        # Draw a subtle gradient bar so visual diffs/snapshots look realistic.
        pixels = img.load()
        for x in range(160):
            for y in range(100):
                pixels[x, y] = (
                    20 + (x * 40) // 160,
                    32 + (y * 48) // 100,
                    52 + ((x + y) * 32) // 260,
                )
        img.save(buf, format="JPEG", quality=75)
        return buf.getvalue()
    except Exception:
        # Minimal valid 1x1 baseline JPEG constant (no external dependencies).
        return (
            b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x01\x00H\x00H\x00\x00"
            b"\xff\xdb\x00C\x00\x08\x06\x06\x07\x06\x05\x08\x07\x07\x07\t\t"
            b"\x08\n\x0c\x14\r\x0c\x0b\x0b\x0c\x19\x12\x13\x0f\x14\x1d\x1a"
            b"\x1f\x1e\x1d\x1a\x1c\x1c $.' \",#\x1c\x1c(7),01444\x1f'9=82<.342"
            b"\xff\xc0\x00\x0b\x08\x00\x01\x00\x01\x01\x01\x11\x00\xff\xc4"
            b"\x00\x14\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00"
            b"\x00\x00\x00\x00\x08\xff\xc4\x00\x14\x10\x01\x00\x00\x00\x00"
            b"\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xff\xda\x00"
            b"\x08\x01\x01\x00\x00?\x00T\xdf\xff\xd9"
        )


def _default_state() -> dict[str, Any]:
    return {
        "version": "0.9.0",
        "protocol": PROTOCOL_VERSION,
        "host_name": "MacBook Pro (Mock)",
        "accessibility_granted": True,
        "screen_recording_granted": True,
        "display_dim_supported": True,
        "privacy_dim": False,
        "keep_quiet": False,
        "mute_mac": False,
        "keep_awake": False,
        "unlock_enabled": False,
        "screen_locked": False,
        "battery": {"percent": 82, "charging": False, "source": "Battery Power"},
        "trackpad_profile": {
            "natural_scroll": True,
            "tap_to_click": True,
            "two_finger_right_click": True,
            "momentum_scroll": True,
            "three_finger_drag": False,
            "three_finger_horiz_swipe": 2,
            "three_finger_vert_swipe": 2,
            "three_finger_tap": 2,
            "four_finger_horiz_swipe": 2,
            "four_finger_vert_swipe": 2,
            "four_finger_pinch": 2,
            "five_finger_pinch": 2,
            "show_mission_control_gesture": True,
            "show_app_expose_gesture": True,
            "show_desktop_gesture": True,
            "show_launchpad_gesture": True,
            "macos_major_version": 15,
            "launchpad_label": "Launchpad",
            "gesture_finger_count": 3,
            "gesture_map": {
                "swipe_left": "space_right",
                "swipe_right": "space_left",
                "swipe_up": "mission_control",
                "swipe_down": "app_expose",
            },
            "symbolic_hotkeys": {},
            "source": "mock",
        },
        "wol_mac": "aa:bb:cc:dd:ee:ff",
        "macos_major": 15,
        "active_mode": "idle",
        "force_jpeg": True,
        "pin_configured": False,
        "audio_enabled": False,
        "display_id": 1,
        "quality": "auto",
        "cursor_nx": 0.5,
        "cursor_ny": 0.5,
    }


def _default_displays() -> list[dict[str, Any]]:
    return [
        {
            "id": 1,
            "name": "Built-in Retina",
            "width": 1728,
            "height": 1117,
            "is_main": True,
            "can_dim": True,
        },
        {
            "id": 2,
            "name": "External",
            "width": 2560,
            "height": 1440,
            "is_main": False,
            "can_dim": False,
        },
    ]


def _load_real_shortcuts() -> list[dict[str, Any]]:
    data = json.loads(SHORTCUTS_PATH.read_text(encoding="utf-8"))
    return list(data.get("shortcuts", []))


class MockMacState:
    def __init__(self) -> None:
        self.token = MOCK_TOKEN
        self.data: dict[str, Any] = _default_state()
        self.displays: list[dict[str, Any]] = _default_displays()
        self.ws_messages: list[dict[str, Any]] = []
        self.http_actions: list[dict[str, Any]] = []
        self.ws_clients: set[WebSocket] = set()
        self.screen_clients: set[WebSocket] = set()
        self.sample_jpeg: bytes = _make_sample_jpeg()

    def clear_logs(self) -> None:
        self.ws_messages.clear()
        self.http_actions.clear()

    def reset(self) -> None:
        self.data = _default_state()
        self.displays = _default_displays()
        self.clear_logs()

    def record_action(self, endpoint: str, payload: Any = None) -> None:
        self.http_actions.append(
            {
                "ts": time.time(),
                "endpoint": endpoint,
                "payload": payload,
            }
        )

    def status_payload(self) -> dict[str, Any]:
        d = self.data
        mute_active = bool(d["mute_mac"] or d["keep_quiet"])
        return {
            "ok": True,
            "version": d["version"],
            "protocol": d["protocol"],
            "hostname": d["host_name"],
            "host_name": d["host_name"],
            "permissions": {
                "accessibility": bool(d["accessibility_granted"]),
                "screen_recording": bool(d["screen_recording_granted"]),
            },
            "accessibility_granted": bool(d["accessibility_granted"]),
            "screen_recording_granted": bool(d["screen_recording_granted"]),
            "helper_permissions": {
                "accessibility": bool(d["accessibility_granted"]),
                "screen_recording": bool(d["screen_recording_granted"]),
            },
            "display_dim_supported": bool(d["display_dim_supported"]),
            "privacy_dim": bool(d["privacy_dim"]),
            "privacy_dim_active": bool(d["privacy_dim"]),
            "keep_quiet": mute_active,
            "mute_mac_active": mute_active,
            "keep_awake": bool(d["keep_awake"]),
            "unlock_enabled": bool(d["unlock_enabled"]),
            "screen_locked": bool(d["screen_locked"]),
            "battery": copy.deepcopy(d["battery"]),
            "trackpad_profile": copy.deepcopy(d["trackpad_profile"]),
            "mac_address": d["wol_mac"],
            "wol_mac": d["wol_mac"],
            "macos_major": d["macos_major"],
            "active_mode": d["active_mode"],
            "streaming_clients": len(self.screen_clients),
            "pin_configured": bool(d["pin_configured"]),
            "features": {
                "unlock": bool(d["unlock_enabled"]),
                "privacy_dim": bool(d["display_dim_supported"]),
                "keep_quiet": True,
                "audio": True,
                "watch": False,
            },
        }


def _extract_bearer(header: str | None) -> str:
    if not header:
        return ""
    parts = header.strip().split(None, 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip()
    return ""


def create_mock_app() -> FastAPI:
    state = MockMacState()
    app = FastAPI(title="MacRemote Mock Server", version="0.9.0")
    app.state.mock = state

    def require_auth(authorization: str | None = Header(default=None)) -> None:
        if _extract_bearer(authorization) != state.token:
            raise HTTPException(status_code=401, detail="Unauthorized")

    async def _read_json_optional(request: Request) -> dict[str, Any]:
        raw = await request.body()
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except ValueError:
            return {}

    # --- Public endpoints ---

    @app.get("/health")
    async def health() -> dict[str, bool]:
        return {"ok": True}

    @app.post("/api/pair/exchange")
    async def pair_exchange(request: Request) -> dict[str, str]:
        body = await _read_json_optional(request)
        state.record_action("/api/pair/exchange", body)
        code = "".join(ch for ch in str(body.get("code", "")) if ch.isdigit())
        if code == "654321":
            return {"token": state.token}
        raise HTTPException(status_code=401, detail="Mã PIN 6 số không đúng")

    # --- Control/inspection endpoints for E2E tests ---

    @app.get("/__mock__/messages")
    async def mock_messages() -> dict[str, Any]:
        return {
            "ws_messages": list(state.ws_messages),
            "http_actions": list(state.http_actions),
            "ws_clients": len(state.ws_clients),
            "screen_clients": len(state.screen_clients),
        }

    @app.post("/__mock__/clear")
    async def mock_clear() -> dict[str, bool]:
        state.clear_logs()
        return {"ok": True}

    @app.post("/__mock__/reset")
    async def mock_reset() -> dict[str, bool]:
        state.reset()
        return {"ok": True}

    @app.post("/__mock__/state")
    async def mock_set_state(request: Request) -> dict[str, Any]:
        body = await _read_json_optional(request)
        for key, value in body.items():
            if key == "mute_mac":
                state.data["mute_mac"] = bool(value)
                state.data["keep_quiet"] = bool(value)
            elif key == "keep_quiet":
                state.data["keep_quiet"] = bool(value)
                state.data["mute_mac"] = bool(value)
            elif key == "trackpad_profile" and isinstance(value, dict):
                state.data["trackpad_profile"].update(value)
            elif key in state.data:
                state.data[key] = value
            else:
                state.data[key] = value
        return {"ok": True, "state": state.status_payload()}

    @app.post("/__mock__/push_ws")
    async def mock_push_ws(request: Request) -> dict[str, Any]:
        payload = await _read_json_optional(request)
        delivered = 0
        stale: list[WebSocket] = []
        for ws in list(state.ws_clients):
            try:
                await ws.send_json(payload)
                delivered += 1
            except Exception:
                stale.append(ws)
        for ws in stale:
            state.ws_clients.discard(ws)
        return {"ok": True, "delivered": delivered}

    @app.post("/__mock__/disconnect_ws")
    async def mock_disconnect_ws() -> dict[str, Any]:
        clients = list(state.ws_clients)
        state.ws_clients.clear()
        closed = 0
        for ws in clients:
            try:
                await ws.close(code=1011, reason="mock_disconnect")
                closed += 1
            except Exception:
                pass
        return {"ok": True, "closed": closed}

    # --- Authenticated API endpoints ---

    @app.get("/api/status")
    async def api_status(authorization: str | None = Header(default=None)) -> dict[str, Any]:
        require_auth(authorization)
        return state.status_payload()

    @app.get("/api/displays")
    async def api_displays(authorization: str | None = Header(default=None)) -> dict[str, Any]:
        require_auth(authorization)
        return {"displays": copy.deepcopy(state.displays)}

    @app.get("/api/shortcuts")
    async def api_shortcuts(authorization: str | None = Header(default=None)) -> dict[str, Any]:
        require_auth(authorization)
        return {"shortcuts": _load_real_shortcuts()}

    @app.get("/api/trackpad-profile")
    async def api_trackpad_profile(
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        require_auth(authorization)
        return copy.deepcopy(state.data["trackpad_profile"])

    @app.post("/api/trackpad-profile/refresh")
    async def api_trackpad_profile_refresh(
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        require_auth(authorization)
        state.record_action("/api/trackpad-profile/refresh")
        return copy.deepcopy(state.data["trackpad_profile"])

    @app.get("/api/metrics")
    async def api_metrics(authorization: str | None = Header(default=None)) -> dict[str, Any]:
        require_auth(authorization)
        return {
            "ok": True,
            "mode": state.data["active_mode"],
            "streaming_clients": len(state.screen_clients),
            "tailscale_path": "local",
            "jpeg_dropped": 0,
            "keyframe_requests": 0,
            "stream_recoveries": 0,
            "last_trace": None,
            "helper": {"fps": 15, "enc_ms": 4.2},
        }

    @app.post("/api/stream/trace")
    async def api_stream_trace(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, bool]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        state.record_action("/api/stream/trace", body)
        return {"ok": True}

    @app.post("/api/stream/options")
    async def api_stream_options(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        state.record_action("/api/stream/options", body)
        if body.get("display_id") is not None:
            state.data["display_id"] = int(body["display_id"])
        if body.get("quality") is not None:
            state.data["quality"] = str(body["quality"])
        if body.get("privacy_dim") is not None:
            disp_id = state.data["display_id"]
            disp = next((d for d in state.displays if d["id"] == disp_id), None)
            can_dim = bool(
                state.data["display_dim_supported"] and (disp is None or disp["can_dim"])
            )
            state.data["privacy_dim"] = bool(body["privacy_dim"]) and can_dim
        if body.get("mute_mac") is not None:
            val = bool(body["mute_mac"])
            state.data["mute_mac"] = val
            state.data["keep_quiet"] = val
        return {
            "ok": True,
            "display_id": state.data["display_id"],
            "quality": state.data["quality"],
            "privacy_dim": state.data["privacy_dim"],
            "mute_mac": state.data["mute_mac"],
        }

    @app.post("/api/stream/start")
    async def api_stream_start(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        state.data["active_mode"] = "jpeg" if state.data["force_jpeg"] else "webrtc"
        state.record_action("/api/stream/start", body)
        return {"ok": True, "mode": state.data["active_mode"]}

    @app.post("/api/stream/stop")
    async def api_stream_stop(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        state.data["active_mode"] = "idle"
        state.record_action("/api/stream/stop", body)
        return {"ok": True, "mode": "idle"}

    @app.post("/api/stream/display")
    async def api_stream_display(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        if body.get("display_id") is not None:
            state.data["display_id"] = int(body["display_id"])
        state.record_action("/api/stream/display", body)
        return {"ok": True, "display_id": state.data["display_id"]}

    @app.post("/api/stream/quality")
    async def api_stream_quality(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        if body.get("quality") is not None:
            state.data["quality"] = str(body["quality"])
        state.record_action("/api/stream/quality", body)
        return {"ok": True, "quality": state.data["quality"]}

    @app.post("/api/stream/audio")
    async def api_stream_audio(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        if "enabled" in body:
            state.data["audio_enabled"] = bool(body["enabled"])
        state.record_action("/api/stream/audio", body)
        return {"ok": True, "audio": state.data["audio_enabled"]}

    @app.post("/api/webrtc/offer")
    @app.post("/api/stream/webrtc/offer")
    async def api_webrtc_offer(
        request: Request, authorization: str | None = Header(default=None)
    ) -> JSONResponse:
        require_auth(authorization)
        body = await _read_json_optional(request)
        state.record_action(request.url.path, {"display_id": body.get("display_id")})
        return JSONResponse(status_code=503, content={"detail": "WebRTC unavailable (mock)"})

    @app.post("/api/pair/pin")
    async def api_pair_pin(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        pin = str(body.get("pin", "")).strip()
        state.data["pin_configured"] = bool(pin)
        state.record_action("/api/pair/pin", {"pin_configured": state.data["pin_configured"]})
        return {"ok": True, "pin_configured": state.data["pin_configured"]}

    @app.post("/api/action/shortcut")
    async def api_action_shortcut(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        state.record_action("/api/action/shortcut", body)
        return {"ok": True, "id": body.get("id", "")}

    @app.post("/api/action/power")
    async def api_action_power(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        action = str(body.get("action", ""))
        if action == "keep_awake_on":
            state.data["keep_awake"] = True
        elif action == "keep_awake_off":
            state.data["keep_awake"] = False
        elif action == "lock":
            state.data["screen_locked"] = True
        state.record_action("/api/action/power", body)
        return {"ok": True, "action": action, "keep_awake": state.data["keep_awake"]}

    @app.post("/api/action/unlock")
    async def api_action_unlock(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        if not state.data["unlock_enabled"]:
            raise HTTPException(status_code=404, detail="Unlock feature disabled")
        if not state.data["screen_locked"]:
            raise HTTPException(status_code=409, detail="Screen is not locked")
        state.record_action("/api/action/unlock", {"provided": bool(body.get("password"))})
        state.data["screen_locked"] = False
        return {"ok": True}

    @app.post("/api/action/privacy_dim")
    async def api_action_privacy_dim(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        enabled = bool(body.get("enabled", not state.data["privacy_dim"]))
        state.data["privacy_dim"] = enabled and bool(state.data["display_dim_supported"])
        state.record_action("/api/action/privacy_dim", body)
        return {"ok": True, "privacy_dim": state.data["privacy_dim"]}

    @app.post("/api/action/keep_quiet")
    async def api_action_keep_quiet(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        enabled = bool(body.get("enabled", not state.data["keep_quiet"]))
        state.data["keep_quiet"] = enabled
        state.data["mute_mac"] = enabled
        state.record_action("/api/action/keep_quiet", body)
        return {"ok": True, "keep_quiet": enabled, "mute_mac": enabled}

    @app.post("/api/action/keep_awake")
    async def api_action_keep_awake(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        enabled = bool(body.get("enabled", not state.data["keep_awake"]))
        state.data["keep_awake"] = enabled
        state.record_action("/api/action/keep_awake", body)
        return {"ok": True, "keep_awake": enabled}

    @app.post("/api/action/trackpad_sync")
    async def api_action_trackpad_sync(
        request: Request, authorization: str | None = Header(default=None)
    ) -> dict[str, Any]:
        require_auth(authorization)
        body = await _read_json_optional(request)
        state.record_action("/api/action/trackpad_sync", body)
        return copy.deepcopy(state.data["trackpad_profile"])

    # --- WebSocket /ws ---

    @app.websocket("/ws")
    async def ws_control(ws: WebSocket) -> None:
        await ws.accept()
        try:
            auth_msg = await asyncio.wait_for(ws.receive_json(), timeout=5.0)
        except Exception:
            await ws.close(code=1008, reason="auth_timeout")
            return

        if not isinstance(auth_msg, dict) or auth_msg.get("t") != "auth":
            await ws.close(code=1008, reason="invalid_auth_frame")
            return
        if str(auth_msg.get("token", "")) != state.token:
            await ws.close(code=1008, reason="invalid_token")
            return

        state.ws_clients.add(ws)
        await ws.send_json(
            {"t": "auth_ok", "protocol": PROTOCOL_VERSION, "version": state.data["version"]}
        )
        await ws.send_json(
            {
                "t": "cursor",
                "nx": state.data["cursor_nx"],
                "ny": state.data["cursor_ny"],
                "display_id": state.data["display_id"],
                "src": "mac",
            }
        )
        await ws.send_json(
            {
                "t": "focus_hint",
                "is_text": False,
                "secure": False,
                "locked": bool(state.data["screen_locked"]),
                "initial": True,
            }
        )

        try:
            while True:
                msg = await ws.receive_json()
                if not isinstance(msg, dict):
                    continue
                state.ws_messages.append(msg)
                kind = msg.get("t")
                if kind == "ping":
                    reply: dict[str, Any] = {"t": "pong", "s": int(time.time() * 1000)}
                    if "c" in msg:
                        reply["c"] = msg["c"]
                    await ws.send_json(reply)
                elif kind == "move":
                    state.data["cursor_nx"] = max(
                        0.0, min(1.0, state.data["cursor_nx"] + float(msg.get("dx", 0)) / 1000.0)
                    )
                    state.data["cursor_ny"] = max(
                        0.0, min(1.0, state.data["cursor_ny"] + float(msg.get("dy", 0)) / 1000.0)
                    )
                    out: dict[str, Any] = {
                        "t": "cursor",
                        "nx": state.data["cursor_nx"],
                        "ny": state.data["cursor_ny"],
                        "display_id": state.data["display_id"],
                    }
                    if "c" in msg:
                        out["c"] = msg["c"]
                    if "seq" in msg:
                        out["seq"] = msg["seq"]
                    await ws.send_json(out)
                elif kind == "move_abs":
                    state.data["cursor_nx"] = max(0.0, min(1.0, float(msg.get("nx", 0.5))))
                    state.data["cursor_ny"] = max(0.0, min(1.0, float(msg.get("ny", 0.5))))
                    out = {
                        "t": "cursor",
                        "nx": state.data["cursor_nx"],
                        "ny": state.data["cursor_ny"],
                        "display_id": state.data["display_id"],
                    }
                    if "seq" in msg:
                        out["seq"] = msg["seq"]
                    await ws.send_json(out)
        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            state.ws_clients.discard(ws)

    # --- WebSocket /ws/screen ---

    @app.websocket("/ws/screen")
    async def ws_screen(ws: WebSocket) -> None:
        await ws.accept()
        try:
            auth_msg = await asyncio.wait_for(ws.receive_json(), timeout=5.0)
        except Exception:
            await ws.close(code=1008, reason="auth_timeout")
            return

        if (
            not isinstance(auth_msg, dict)
            or auth_msg.get("t") != "auth"
            or str(auth_msg.get("token", "")) != state.token
        ):
            await ws.close(code=1008, reason="invalid_token")
            return

        use_hdr = bool(auth_msg.get("frame_hdr", False))
        state.screen_clients.add(ws)
        state.data["active_mode"] = "jpeg"
        await ws.send_json(
            {"t": "auth_ok", "protocol": PROTOCOL_VERSION, "mode": "jpeg", "frame_hdr": use_hdr}
        )

        ack_ev = asyncio.Event()
        ack_ev.set()
        seq = 0

        async def _send_loop() -> None:
            nonlocal seq
            while True:
                if use_hdr:
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(ack_ev.wait(), timeout=2.0)
                    ack_ev.clear()
                    seq += 1
                    hdr = JPEG_FRAME_HDR.pack(seq, int(time.time() * 1000) & 0xFFFFFFFF, 12, 0)
                    await ws.send_bytes(hdr + state.sample_jpeg)
                else:
                    await ws.send_bytes(state.sample_jpeg)
                await asyncio.sleep(0.25)

        async def _recv_loop() -> None:
            while True:
                msg = await ws.receive_json()
                if isinstance(msg, dict) and msg.get("t") == "ack":
                    ack_ev.set()

        send_task = asyncio.create_task(_send_loop())
        recv_task = asyncio.create_task(_recv_loop())
        try:
            done, pending = await asyncio.wait(
                {send_task, recv_task}, return_when=asyncio.FIRST_COMPLETED
            )
            for t in pending:
                t.cancel()
            for t in done:
                t.result()
        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            for t in (send_task, recv_task):
                if not t.done():
                    t.cancel()
            state.screen_clients.discard(ws)
            if not state.screen_clients:
                state.data["active_mode"] = "idle"

    # --- Static PWA files ---

    @app.get("/")
    async def index() -> FileResponse:
        return FileResponse(WEB_DIR / "index.html")

    if WEB_DIR.exists():
        app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")

    return app


app = create_mock_app()

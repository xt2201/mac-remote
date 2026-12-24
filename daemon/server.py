"""FastAPI companion server for MacRemote."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import socket
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from daemon.auth import (
    SlidingWindowRateLimiter,
    extract_bearer_token,
    is_origin_allowed,
    verify_token,
)
from daemon.config import (
    AUTH_RATE_LIMIT_MAX,
    AUTH_RATE_LIMIT_WINDOW_SEC,
    UNLOCK_RATE_LIMIT_MAX,
    UNLOCK_RATE_LIMIT_WINDOW_SEC,
    WEB_DIR,
    WS_AUTH_TIMEOUT_SEC,
    Settings,
    load_settings,
)
from daemon.input_ctrl import VALID_BUTTONS, VALID_GESTURES, InputController
from daemon.logging_utils import configure_logging
from daemon.power_ctrl import (
    VALID_POWER_ACTIONS,
    PowerController,
    check_accessibility_permission,
    check_screen_recording_permission,
    is_screen_locked,
    read_battery_info,
    read_primary_mac_address,
)
from daemon.screen_ctrl import ScreenController, make_test_jpeg_bytes
from daemon.shortcuts_ctrl import ShortcutsController
from daemon.trackpad_prefs import TrackpadProfile, read_trackpad_profile

logger = logging.getLogger("macremote.server")


# --- Request schemas ---


class WebRTCOfferRequest(BaseModel):
    sdp: str
    type: str = "offer"
    display_id: int = 1
    quality: str = "auto"
    audio: bool = False


class StreamOptionsRequest(BaseModel):
    display_id: int | None = None
    quality: str | None = None
    privacy_dim: bool | None = None
    mute_mac: bool | None = None


class ShortcutActionRequest(BaseModel):
    id: str = Field(..., min_length=1, max_length=128)


class PowerActionRequest(BaseModel):
    action: str


class UnlockActionRequest(BaseModel):
    password: str = Field(..., min_length=1, max_length=256)


class AppState:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.input_ctrl = InputController(dry_run=settings.dry_run)
        self.power_ctrl = PowerController(dry_run=settings.dry_run)
        self.shortcuts_ctrl = ShortcutsController(
            settings.shortcuts_path,
            self.input_ctrl,
            dry_run=settings.dry_run,
        )
        self.screen_ctrl = ScreenController(
            settings.helper_path,
            dry_run=settings.dry_run,
            enable_privacy_dim=settings.enable_privacy_dim,
            enable_keep_quiet=settings.enable_keep_quiet,
            enable_audio=settings.enable_audio,
        )
        self.trackpad_profile: TrackpadProfile = read_trackpad_profile(dry_run=settings.dry_run)
        self.auth_limiter = SlidingWindowRateLimiter(
            AUTH_RATE_LIMIT_MAX, AUTH_RATE_LIMIT_WINDOW_SEC
        )
        self.unlock_limiter = SlidingWindowRateLimiter(
            UNLOCK_RATE_LIMIT_MAX, UNLOCK_RATE_LIMIT_WINDOW_SEC
        )


def _client_ip(request_or_ws: Request | WebSocket) -> str:
    client = request_or_ws.client
    return client.host if client else "unknown"


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or load_settings()
    cfg.validate()
    configure_logging(token=cfg.token, enable_file=not cfg.dry_run)
    state = AppState(cfg)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        logger.info(
            "MacRemote v%s starting on %s:%d (protocol=%d, dry_run=%s)",
            cfg.version,
            cfg.host,
            cfg.port,
            cfg.protocol,
            cfg.dry_run,
        )
        try:
            yield
        finally:
            await state.screen_ctrl.shutdown()
            state.power_ctrl.shutdown()
            state.input_ctrl.release_all()
            logger.info("MacRemote stopped cleanly")

    app = FastAPI(title="MacRemote", version=cfg.version, lifespan=lifespan)
    app.state.macremote = state

    def require_auth(
        request: Request,
        authorization: str | None = Header(default=None),
    ) -> None:
        ip = _client_ip(request)
        if not state.auth_limiter.is_allowed(ip):
            raise HTTPException(status_code=429, detail="Too many failed auth attempts")
        token = extract_bearer_token(authorization)
        if not verify_token(token, cfg.token):
            state.auth_limiter.record(ip)
            logger.warning("Unauthorized REST request from %s path=%s", ip, request.url.path)
            raise HTTPException(status_code=401, detail="Unauthorized")

    # --- Public endpoints ---

    @app.get("/health")
    async def health() -> dict[str, bool]:
        return {"ok": True}

    # --- Authenticated REST endpoints ---

    @app.get("/api/status", dependencies=[Depends(require_auth)])
    async def api_status() -> dict[str, Any]:
        helper_perms = state.screen_ctrl.probe_helper_permissions()
        ax_ok = check_accessibility_permission(dry_run=cfg.dry_run)
        sr_ok = (
            check_screen_recording_permission(dry_run=cfg.dry_run)
            or helper_perms["screen_recording"]
        )
        return {
            "ok": True,
            "version": cfg.version,
            "protocol": cfg.protocol,
            "hostname": socket.gethostname(),
            "keep_awake": state.power_ctrl.keep_awake,
            "accessibility_granted": ax_ok,
            "screen_recording_granted": sr_ok,
            "helper_permissions": helper_perms,
            "screen_locked": is_screen_locked(dry_run=cfg.dry_run),
            "battery": read_battery_info(dry_run=cfg.dry_run),
            "mac_address": read_primary_mac_address(dry_run=cfg.dry_run),
            "streaming_clients": state.screen_ctrl.streaming_clients,
            "privacy_dim_active": state.screen_ctrl.privacy_dim_active,
            "mute_mac_active": state.screen_ctrl.mute_mac_active,
            "features": {
                "unlock": cfg.enable_unlock,
                "privacy_dim": cfg.enable_privacy_dim,
                "keep_quiet": cfg.enable_keep_quiet,
                "audio": cfg.enable_audio,
                "watch": cfg.enable_watch,
            },
        }

    @app.get("/api/displays", dependencies=[Depends(require_auth)])
    async def api_displays() -> dict[str, Any]:
        return {"displays": state.screen_ctrl.list_displays()}

    @app.get("/api/trackpad-profile", dependencies=[Depends(require_auth)])
    async def api_trackpad_profile() -> dict[str, Any]:
        return state.trackpad_profile.to_dict()

    @app.post("/api/trackpad-profile/refresh", dependencies=[Depends(require_auth)])
    async def api_trackpad_profile_refresh() -> dict[str, Any]:
        state.trackpad_profile = read_trackpad_profile(dry_run=cfg.dry_run)
        return state.trackpad_profile.to_dict()

    @app.post("/api/webrtc/offer", dependencies=[Depends(require_auth)])
    async def api_webrtc_offer(body: WebRTCOfferRequest) -> dict[str, str]:
        # Never log body.sdp!
        logger.info(
            "WebRTC offer received display_id=%d quality=%s audio=%s",
            body.display_id,
            body.quality,
            body.audio,
        )
        helper_perms = state.screen_ctrl.probe_helper_permissions()
        if not cfg.dry_run and not (
            check_screen_recording_permission(dry_run=False) or helper_perms["screen_recording"]
        ):
            logger.warning("Refused WebRTC offer: Screen Recording permission missing")
            raise HTTPException(
                status_code=403,
                detail="Mac chưa cấp quyền Screen Recording cho MacRemote (launchd). Mở System Settings → Privacy & Security → Screen & System Audio Recording.",
            )
        try:
            return await state.screen_ctrl.create_webrtc_answer(
                sdp=body.sdp,
                sdp_type=body.type,
                display_id=body.display_id,
                quality=body.quality,
                audio=body.audio,
            )
        except Exception as exc:
            logger.warning("WebRTC negotiation error: %s", type(exc).__name__)
            raise HTTPException(status_code=503, detail="WebRTC unavailable") from exc

    @app.post("/api/stream/options", dependencies=[Depends(require_auth)])
    async def api_stream_options(body: StreamOptionsRequest) -> dict[str, Any]:
        return await state.screen_ctrl.update_options(
            display_id=body.display_id,
            quality=body.quality,
            privacy_dim=body.privacy_dim,
            mute_mac=body.mute_mac,
        )

    @app.get("/api/shortcuts", dependencies=[Depends(require_auth)])
    async def api_shortcuts() -> dict[str, Any]:
        return {"shortcuts": state.shortcuts_ctrl.list_public()}

    @app.post("/api/action/shortcut", dependencies=[Depends(require_auth)])
    async def api_action_shortcut(body: ShortcutActionRequest) -> dict[str, Any]:
        try:
            return state.shortcuts_ctrl.execute(body.id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Shortcut not in whitelist") from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/action/power", dependencies=[Depends(require_auth)])
    async def api_action_power(body: PowerActionRequest) -> dict[str, Any]:
        if body.action not in VALID_POWER_ACTIONS:
            raise HTTPException(status_code=400, detail="Unsupported power action")
        return state.power_ctrl.execute(body.action)

    @app.post("/api/action/unlock", dependencies=[Depends(require_auth)])
    async def api_action_unlock(request: Request, body: UnlockActionRequest) -> dict[str, Any]:
        if not cfg.enable_unlock:
            raise HTTPException(status_code=404, detail="Unlock feature disabled")
        ip = _client_ip(request)
        if not state.unlock_limiter.record(ip):
            raise HTTPException(status_code=429, detail="Too many unlock attempts")
        if not is_screen_locked(dry_run=cfg.dry_run):
            logger.warning("Refused unlock from %s: screen is not verified locked", ip)
            raise HTTPException(
                status_code=409,
                detail="Screen is not verified locked; refusing to type password",
            )
        pw = body.password
        try:
            state.input_ctrl.type_unlock_secret(pw)
            logger.info("Unlock sequence dispatched from %s", ip)
            return {"ok": True}
        finally:
            del pw

    # --- WebSocket helpers ---

    async def _authenticate_ws(ws: WebSocket) -> dict[str, Any] | None:
        origin = ws.headers.get("origin")
        host_header = ws.headers.get("host")
        if not is_origin_allowed(
            origin,
            host_header=host_header,
            extra_allowed=cfg.allowed_origins,
        ):
            logger.warning("Rejected WebSocket with disallowed origin")
            await ws.close(code=1008)
            return None

        ip = _client_ip(ws)
        if not state.auth_limiter.is_allowed(ip):
            await ws.close(code=1008)
            return None

        await ws.accept()
        try:
            raw = await asyncio.wait_for(ws.receive_json(), timeout=WS_AUTH_TIMEOUT_SEC)
        except Exception:
            await ws.close(code=1008)
            return None

        if not isinstance(raw, dict) or raw.get("t") != "auth":
            state.auth_limiter.record(ip)
            await ws.close(code=1008)
            return None

        if not verify_token(str(raw.get("token", "")), cfg.token):
            state.auth_limiter.record(ip)
            logger.warning("Rejected WebSocket auth from %s", ip)
            await ws.close(code=1008)
            return None

        client_proto = raw.get("protocol")
        if client_proto is not None and client_proto != cfg.protocol:
            await ws.send_json(
                {
                    "t": "error",
                    "code": "protocol_mismatch",
                    "message": "Client protocol mismatch; reload PWA",
                    "protocol": cfg.protocol,
                }
            )
            await ws.close(code=1008)
            return None

        return raw

    # --- Control WebSocket (/ws) ---

    @app.websocket("/ws")
    async def ws_control(ws: WebSocket) -> None:
        auth_msg = await _authenticate_ws(ws)
        if auth_msg is None:
            return
        await ws.send_json({"t": "auth_ok", "protocol": cfg.protocol, "version": cfg.version})
        try:
            while True:
                msg = await ws.receive_json()
                if not isinstance(msg, dict):
                    continue
                kind = msg.get("t")
                if kind == "ping":
                    await ws.send_json({"t": "pong"})
                elif kind == "move":
                    state.input_ctrl.move_rel(float(msg.get("dx", 0)), float(msg.get("dy", 0)))
                elif kind == "move_abs":
                    did = msg.get("display_id")
                    state.input_ctrl.move_abs(
                        float(msg.get("nx", 0)),
                        float(msg.get("ny", 0)),
                        int(did) if did is not None else None,
                    )
                elif kind == "click":
                    btn = str(msg.get("btn", "left"))
                    if btn not in VALID_BUTTONS:
                        await ws.send_json({"t": "error", "code": "invalid_button"})
                        continue
                    state.input_ctrl.click(btn, int(msg.get("count", 1)))
                elif kind == "down":
                    btn = str(msg.get("btn", "left"))
                    if btn not in VALID_BUTTONS:
                        await ws.send_json({"t": "error", "code": "invalid_button"})
                        continue
                    state.input_ctrl.mouse_down(btn)
                elif kind == "up":
                    btn = str(msg.get("btn", "left"))
                    if btn not in VALID_BUTTONS:
                        await ws.send_json({"t": "error", "code": "invalid_button"})
                        continue
                    state.input_ctrl.mouse_up(btn)
                elif kind == "scroll":
                    state.input_ctrl.scroll(float(msg.get("dx", 0)), float(msg.get("dy", 0)))
                elif kind == "gesture":
                    name = str(msg.get("name", ""))
                    if name not in VALID_GESTURES:
                        await ws.send_json(
                            {
                                "t": "error",
                                "code": "invalid_gesture",
                                "message": f"Unknown gesture: {name}",
                            }
                        )
                        continue
                    state.input_ctrl.gesture(name, state.trackpad_profile)
                elif kind == "key":
                    key = str(msg.get("key", ""))
                    mods = msg.get("mods")
                    mods_list = [str(m) for m in mods] if isinstance(mods, list) else []
                    if not key:
                        continue
                    try:
                        state.input_ctrl.key(key, mods_list)
                    except ValueError:
                        await ws.send_json({"t": "error", "code": "invalid_key"})
                elif kind == "text":
                    # Never log `value`!
                    value = str(msg.get("value", ""))
                    if len(value) > 10_000:
                        await ws.send_json({"t": "error", "code": "text_too_long"})
                        del value
                        continue
                    enter = bool(msg.get("enter", False))
                    state.input_ctrl.type_text(value, enter=enter)
                    del value
                else:
                    await ws.send_json({"t": "error", "code": "unknown_message"})
        except WebSocketDisconnect:
            pass
        except Exception as exc:
            logger.warning("Control WS error: %s", type(exc).__name__)
        finally:
            state.input_ctrl.release_all()

    # --- Binary JPEG Fallback WebSocket (/ws/screen) ---

    @app.websocket("/ws/screen")
    async def ws_screen(ws: WebSocket) -> None:
        auth_msg = await _authenticate_ws(ws)
        if auth_msg is None:
            return
        display_id = auth_msg.get("display_id")
        quality = auth_msg.get("quality")
        helper_perms = state.screen_ctrl.probe_helper_permissions()
        if not cfg.dry_run and not (
            check_screen_recording_permission(dry_run=False) or helper_perms["screen_recording"]
        ):
            await ws.send_json(
                {
                    "t": "error",
                    "code": "no_screen_recording_permission",
                    "message": "Mac chưa cấp quyền Screen Recording cho MacRemote (launchd).",
                }
            )
            await ws.close(code=1008)
            return

        await ws.send_json({"t": "auth_ok", "protocol": cfg.protocol, "mode": "jpeg"})

        err_queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=4)

        def _on_helper_event(ev: dict[str, Any]) -> None:
            if ev.get("event") in ("error", "stream_stopped"):
                with contextlib.suppress(asyncio.QueueFull):
                    err_queue.put_nowait(ev)

        state.screen_ctrl.add_event_listener(_on_helper_event)
        queue = await state.screen_ctrl.subscribe_jpeg(
            display_id=int(display_id) if display_id is not None else None,
            quality=str(quality) if quality is not None else None,
        )

        async def _recv_loop() -> None:
            while True:
                msg = await ws.receive_json()
                if isinstance(msg, dict) and msg.get("t") == "options":
                    await state.screen_ctrl.update_options(
                        display_id=msg.get("display_id"),
                        quality=msg.get("quality"),
                    )

        recv_task = asyncio.create_task(_recv_loop())
        try:
            if cfg.dry_run:
                sample = make_test_jpeg_bytes()
                await ws.send_bytes(sample)
                await recv_task
            else:
                while True:
                    frame_task = asyncio.create_task(queue.get())
                    err_task = asyncio.create_task(err_queue.get())
                    done, pending = await asyncio.wait(
                        {frame_task, err_task, recv_task},
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    for p in pending:
                        if p is not recv_task:
                            p.cancel()
                    if recv_task in done:
                        break
                    if err_task in done:
                        ev = err_task.result()
                        await ws.send_json(
                            {
                                "t": "error",
                                "code": str(ev.get("code") or "capture_error"),
                                "message": str(ev.get("message") or "Lỗi capture màn hình"),
                            }
                        )
                    if frame_task in done:
                        jpeg = frame_task.result()
                        await ws.send_bytes(jpeg)
        except WebSocketDisconnect:
            pass
        except Exception as exc:
            logger.warning("Screen WS error: %s", type(exc).__name__)
        finally:
            recv_task.cancel()
            state.screen_ctrl.remove_event_listener(_on_helper_event)
            await state.screen_ctrl.unsubscribe_jpeg(queue)

    # --- Static PWA files ---

    @app.get("/")
    async def index() -> FileResponse:
        return FileResponse(WEB_DIR / "index.html")

    if WEB_DIR.exists():
        app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")

    @app.exception_handler(ValueError)
    async def _value_error_handler(_request: Request, exc: ValueError) -> JSONResponse:
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    return app


# Module-level app instance for `uvicorn daemon.server:app`
app = create_app()

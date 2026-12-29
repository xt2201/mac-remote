"""FastAPI companion server for MacRemote."""

from __future__ import annotations

import asyncio
import contextlib
import hmac
import logging
import secrets
import socket
import struct
import subprocess
import time
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from daemon.auth import (
    SlidingWindowRateLimiter,
    extract_bearer_token,
    hash_pin,
    is_origin_allowed,
    verify_pin,
    verify_token,
)
from daemon.config import (
    AUTH_RATE_LIMIT_MAX,
    AUTH_RATE_LIMIT_WINDOW_SEC,
    PIN_RATE_LIMIT_MAX,
    PIN_RATE_LIMIT_WINDOW_SEC,
    UNLOCK_RATE_LIMIT_MAX,
    UNLOCK_RATE_LIMIT_WINDOW_SEC,
    WEB_DIR,
    WS_AUTH_TIMEOUT_SEC,
    Settings,
    load_settings,
    save_auto_privacy_to_env,
    save_pin_hash_to_env,
    save_token_to_env,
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
    show_cursor: bool | None = None


class StreamOptionsRequest(BaseModel):
    display_id: int | None = None
    quality: str | None = None
    privacy_dim: bool | None = None
    mute_mac: bool | None = None
    show_cursor: bool | None = None


class StreamTraceRequest(BaseModel):
    event: str = Field(..., min_length=1, max_length=64)
    reason: str = Field(default="", max_length=128)
    mode: str = Field(default="", max_length=32)
    transport_pref: str = Field(default="auto", max_length=16)
    ice_state: str = Field(default="", max_length=32)
    conn_state: str = Field(default="", max_length=32)
    dc_state: str = Field(default="", max_length=32)
    path: str = Field(default="", max_length=64)
    rtt_ms: int = 0
    frames_decoded: int = 0
    elapsed_ms: int = 0


class ShortcutActionRequest(BaseModel):
    id: str = Field(..., min_length=1, max_length=128)


class ShortcutCreateRequest(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    label: str = Field(..., min_length=1, max_length=64)
    icon: str = Field(default="bolt", max_length=32)
    group: str = Field(default="Ứng dụng", max_length=32)
    type: str = Field(..., min_length=1, max_length=32)
    target: str = Field(default="", max_length=256)
    key: str = Field(default="", max_length=32)
    mods: list[str] = Field(default_factory=list)
    argv: list[str] | None = None
    pinned: bool = False
    order: int | None = None


class ShortcutUpdateRequest(BaseModel):
    label: str | None = Field(default=None, max_length=64)
    icon: str | None = Field(default=None, max_length=32)
    group: str | None = Field(default=None, max_length=32)
    type: str | None = Field(default=None, max_length=32)
    target: str | None = Field(default=None, max_length=256)
    key: str | None = Field(default=None, max_length=32)
    mods: list[str] | None = None
    argv: list[str] | None = None
    pinned: bool | None = None
    order: int | None = None


class ShortcutReorderRequest(BaseModel):
    ids: list[str] = Field(..., min_length=1, max_length=256)


class AutoPrivacyRequest(BaseModel):
    auto_privacy: bool | None = None
    auto_mute: bool | None = None


class PowerActionRequest(BaseModel):
    action: str


class UnlockActionRequest(BaseModel):
    password: str = Field(..., min_length=1, max_length=256)


class PairExchangeRequest(BaseModel):
    code: str = Field(..., min_length=4, max_length=16)


class PairPinRequest(BaseModel):
    pin: str = Field(default="", max_length=16)


PAIRING_CODE_TTL_SEC = 300.0


class PairingCodeManager:
    """Short-lived, single-use 6-digit pairing codes for effortless iPhone/PWA setup."""

    def __init__(self, ttl_sec: float = PAIRING_CODE_TTL_SEC) -> None:
        self.ttl_sec = ttl_sec
        self._codes: dict[str, float] = {}

    def _prune(self, now: float) -> None:
        expired = [k for k, exp in self._codes.items() if exp <= now]
        for k in expired:
            del self._codes[k]

    def issue(self) -> tuple[str, int]:
        now = time.monotonic()
        self._prune(now)
        if len(self._codes) >= 5:
            oldest = min(self._codes, key=self._codes.__getitem__)
            del self._codes[oldest]
        code = f"{secrets.randbelow(1_000_000):06d}"
        self._codes[code] = now + self.ttl_sec
        return code, int(self.ttl_sec)

    def consume(self, candidate: str) -> bool:
        cleaned = "".join(ch for ch in candidate if ch.isdigit())
        if len(cleaned) != 6:
            return False
        now = time.monotonic()
        self._prune(now)
        matched_key: str | None = None
        for key in list(self._codes.keys()):
            if hmac.compare_digest(cleaned.encode("utf-8"), key.encode("utf-8")):
                matched_key = key
        if matched_key is None:
            return False
        del self._codes[matched_key]
        return True


def _infer_device_label(user_agent: str) -> str:
    ua = user_agent.lower()
    if "iphone" in ua:
        return "iPhone"
    if "ipad" in ua:
        return "iPad"
    if "macintosh" in ua or "mac os" in ua:
        return "Mac"
    if "android" in ua:
        return "Android"
    return "Client"


class ActiveSession:
    """Logical device session deduplicating /ws, /ws/screen, and WebRTC channels."""

    def __init__(self, session_id: str, ip: str, device: str, *, is_local: bool) -> None:
        self.session_id = session_id
        self.ip = ip
        self.device = device
        self.is_local = is_local
        self.channels: set[str] = set()
        self.websockets: dict[WebSocket, str] = {}
        self.connected_at = int(time.time())
        self.rtt_ms: int = 0

    @property
    def kind(self) -> str:
        if "screen" in self.channels or "webrtc" in self.channels:
            return "screen"
        return "control"

    def public_dict(self, stream_mode: str) -> dict[str, Any]:
        return {
            "id": self.session_id,
            "kind": self.kind,
            "device": self.device,
            "channels": sorted(self.channels),
            "connected_at": self.connected_at,
            "stream_mode": stream_mode,
            "rtt_ms": self.rtt_ms,
            "is_local": self.is_local,
        }


class AppState:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.token: str = settings.token
        self.auto_privacy: bool = settings.auto_privacy
        self.auto_mute: bool = settings.auto_mute
        self._had_active_clients: bool = False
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
        self.pin_limiter = SlidingWindowRateLimiter(PIN_RATE_LIMIT_MAX, PIN_RATE_LIMIT_WINDOW_SEC)
        self.unlock_limiter = SlidingWindowRateLimiter(
            UNLOCK_RATE_LIMIT_MAX, UNLOCK_RATE_LIMIT_WINDOW_SEC
        )
        self.pin_hash: str = settings.pin_hash
        self.pairing = PairingCodeManager()
        self.typing_lock = asyncio.Lock()
        self.control_clients: int = 0
        self.sessions: dict[str, ActiveSession] = {}
        self._device_session_ids: dict[tuple[str, str], str] = {}
        self.last_remote_move_ts: float = 0.0
        self.last_trace: dict[str, Any] | None = None
        self._ts_cache: tuple[float, dict[str, str]] = (0.0, {"path": "unknown"})

    def get_or_create_session(self, ip: str, device: str, *, is_local: bool) -> ActiveSession:
        key = (ip, device)
        sid = self._device_session_ids.get(key)
        if sid is not None and sid in self.sessions:
            return self.sessions[sid]
        sid = secrets.token_hex(6)
        sess = ActiveSession(session_id=sid, ip=ip, device=device, is_local=is_local)
        self.sessions[sid] = sess
        self._device_session_ids[key] = sid
        return sess

    def register_ws_session(
        self, ws: WebSocket, channel: str, *, ip: str, device: str, is_local: bool
    ) -> ActiveSession:
        sess = self.get_or_create_session(ip, device, is_local=is_local)
        sess.channels.add(channel)
        sess.websockets[ws] = channel
        return sess

    def unregister_ws_session(self, session_id: str, ws: WebSocket, channel: str) -> None:
        sess = self.sessions.get(session_id)
        if sess is None:
            return
        sess.websockets.pop(ws, None)
        if channel not in sess.websockets.values():
            sess.channels.discard(channel)
        if not sess.websockets and "webrtc" not in sess.channels:
            self._remove_session_record(session_id)

    def unregister_webrtc_channel(self, session_id: str) -> None:
        sess = self.sessions.get(session_id)
        if sess is None:
            return
        sess.channels.discard("webrtc")
        if not sess.websockets and "webrtc" not in sess.channels:
            self._remove_session_record(session_id)

    def _remove_session_record(self, session_id: str) -> None:
        sess = self.sessions.pop(session_id, None)
        if sess is not None:
            key = (sess.ip, sess.device)
            if self._device_session_ids.get(key) == session_id:
                self._device_session_ids.pop(key, None)

    async def on_client_connected(self) -> None:
        if self._had_active_clients:
            return
        self._had_active_clients = True
        if self.auto_privacy and not self.screen_ctrl.privacy_dim_active:
            await self.screen_ctrl.update_options(privacy_dim=True)
        if self.auto_mute and not self.screen_ctrl.mute_mac_active:
            await self.screen_ctrl.update_options(mute_mac=True)

    async def on_client_disconnected(self) -> None:
        if self.control_clients == 0 and self.screen_ctrl.streaming_clients == 0:
            self._had_active_clients = False
            await self.screen_ctrl.restore_environment()

    async def disconnect_session(self, session_id: str) -> bool:
        sess = self.sessions.get(session_id)
        if sess is None:
            return False
        for ws in list(sess.websockets):
            with contextlib.suppress(Exception):
                await ws.close(code=1008, reason="disconnected_by_owner")
        await self.screen_ctrl.close_peer_connections(session_id)
        self._remove_session_record(session_id)
        if not self.sessions:
            self._had_active_clients = False
            await self.screen_ctrl.restore_environment()
        return True

    async def disconnect_all_sessions(self) -> int:
        targets = list(self.sessions.values())
        count = len(targets)
        for sess in targets:
            for ws in list(sess.websockets):
                with contextlib.suppress(Exception):
                    await ws.close(code=1008, reason="disconnected_by_owner")
        self.sessions.clear()
        self._device_session_ids.clear()
        await self.screen_ctrl.close_peer_connections(None)
        self._had_active_clients = False
        await self.screen_ctrl.restore_environment()
        return count

    def get_tailscale_path(self, client_ip: str) -> dict[str, str]:
        now = time.monotonic()
        ts_at, cached = self._ts_cache
        if now - ts_at < 5.0:
            return cached
        info = {"path": "local" if client_ip in ("127.0.0.1", "::1", "testclient") else "unknown"}
        if info["path"] == "unknown":
            try:
                proc = subprocess.run(
                    ["/opt/homebrew/bin/tailscale", "status", "--json"],
                    capture_output=True,
                    text=True,
                    timeout=1.5,
                    check=False,
                )
                if proc.returncode == 0 and proc.stdout:
                    import json as _json

                    data = _json.loads(proc.stdout)
                    peers = data.get("Peer", {}) or {}
                    for peer in peers.values():
                        ips = peer.get("TailscaleIPs") or []
                        if client_ip in ips:
                            cur_addr = peer.get("CurAddr") or ""
                            relay = peer.get("Relay") or ""
                            if cur_addr:
                                info = {"path": f"direct ({cur_addr})"}
                            elif relay:
                                info = {"path": f"relay ({relay})"}
                            else:
                                info = {"path": "tailscale"}
                            break
            except (OSError, subprocess.SubprocessError, ValueError):
                pass
        self._ts_cache = (now, info)
        return info


JPEG_FRAME_HDR = struct.Struct(">IIHH")  # seq, server_ts_ms, enc_ms_x10, reserved


def _client_ip(request_or_ws: Request | WebSocket) -> str:
    client = request_or_ws.client
    return client.host if client else "unknown"


_PROXY_HEADERS = ("x-forwarded-for", "forwarded", "tailscale-user-login", "x-real-ip")


def _is_loopback_request(request: Request | WebSocket) -> bool:
    ip = _client_ip(request)
    if ip not in ("127.0.0.1", "::1", "testclient"):
        return False
    return all(not request.headers.get(header) for header in _PROXY_HEADERS)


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
        if not verify_token(token, state.token):
            state.auth_limiter.record(ip)
            logger.warning("Unauthorized REST request from %s path=%s", ip, request.url.path)
            raise HTTPException(status_code=401, detail="Unauthorized")

    def require_loopback(request: Request) -> None:
        if not _is_loopback_request(request):
            logger.warning("Refused non-loopback admin request path=%s", request.url.path)
            raise HTTPException(
                status_code=403,
                detail="This action is only allowed directly from the Mac companion app",
            )

    # --- Public endpoints ---

    @app.get("/health")
    async def health() -> dict[str, bool]:
        return {"ok": True}

    @app.post("/api/pair/exchange")
    async def api_pair_exchange(request: Request, body: PairExchangeRequest) -> dict[str, str]:
        ip = _client_ip(request)
        if not state.pin_limiter.is_allowed(ip):
            raise HTTPException(status_code=429, detail="Thử sai quá 5 lần, hãy đợi 5 phút")
        cleaned = "".join(ch for ch in body.code if ch.isdigit())
        pin_ok = bool(state.pin_hash and len(cleaned) == 6 and verify_pin(cleaned, state.pin_hash))
        if not pin_ok and not state.pairing.consume(cleaned):
            state.pin_limiter.record(ip)
            logger.warning("Rejected invalid PIN/pairing code from %s", ip)
            raise HTTPException(
                status_code=401, detail="Mã PIN 6 số không đúng hoặc chưa cài trên Mac"
            )
        state.pin_limiter.reset(ip)
        logger.info("Issued token via 6-digit PIN/pairing to %s", ip)
        return {"token": state.token}

    @app.post("/api/pair/pin", dependencies=[Depends(require_auth)])
    async def api_pair_pin(body: PairPinRequest) -> dict[str, bool]:
        cleaned = "".join(ch for ch in body.pin if ch.isdigit())
        if body.pin.strip() == "":
            state.pin_hash = ""
            await asyncio.to_thread(save_pin_hash_to_env, cfg.env_path, "")
            logger.info("Cleared persistent 6-digit PIN")
            return {"ok": True, "pin_configured": False}
        if len(cleaned) != 6 or cleaned != body.pin.strip():
            raise HTTPException(status_code=400, detail="Mã PIN phải gồm đúng 6 chữ số")
        new_hash = await asyncio.to_thread(hash_pin, cleaned)
        state.pin_hash = new_hash
        state.pin_limiter.reset()
        await asyncio.to_thread(save_pin_hash_to_env, cfg.env_path, new_hash)
        logger.info("Updated persistent 6-digit PIN")
        return {"ok": True, "pin_configured": True}

    @app.post("/api/pair/code", dependencies=[Depends(require_auth)])
    async def api_pair_code() -> dict[str, int | str]:
        code, expires_in = state.pairing.issue()
        return {"code": code, "expires_in": expires_in}

    @app.post(
        "/api/pair/rotate-token",
        dependencies=[Depends(require_auth), Depends(require_loopback)],
    )
    async def api_pair_rotate_token() -> dict[str, Any]:
        # Never log token values!
        new_token = secrets.token_urlsafe(32)
        await asyncio.to_thread(save_token_to_env, cfg.env_path, new_token)
        state.token = new_token
        disconnected = await state.disconnect_all_sessions()
        logger.info("Rotated pairing token and disconnected %d active session(s)", disconnected)
        return {"ok": True, "token": new_token, "disconnected": disconnected}

    # --- Authenticated REST endpoints ---

    @app.get("/api/status", dependencies=[Depends(require_auth)])
    async def api_status() -> dict[str, Any]:
        helper_perms, ax_ok, sr_base, locked, battery, mac_addr = await asyncio.gather(
            asyncio.to_thread(state.screen_ctrl.probe_helper_permissions),
            asyncio.to_thread(check_accessibility_permission, dry_run=cfg.dry_run),
            asyncio.to_thread(check_screen_recording_permission, dry_run=cfg.dry_run),
            asyncio.to_thread(is_screen_locked, dry_run=cfg.dry_run),
            asyncio.to_thread(read_battery_info, dry_run=cfg.dry_run),
            asyncio.to_thread(read_primary_mac_address, dry_run=cfg.dry_run),
        )
        sr_ok = sr_base or helper_perms["screen_recording"]
        return {
            "ok": True,
            "version": cfg.version,
            "protocol": cfg.protocol,
            "hostname": socket.gethostname(),
            "keep_awake": state.power_ctrl.keep_awake,
            "accessibility_granted": ax_ok,
            "screen_recording_granted": sr_ok,
            "helper_permissions": helper_perms,
            "screen_locked": locked,
            "battery": battery,
            "mac_address": mac_addr,
            "streaming_clients": state.screen_ctrl.streaming_clients,
            "privacy_dim_active": state.screen_ctrl.privacy_dim_active,
            "mute_mac_active": state.screen_ctrl.mute_mac_active,
            "auto_privacy": state.auto_privacy,
            "auto_mute": state.auto_mute,
            "pin_configured": bool(state.pin_hash),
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
        displays = await asyncio.to_thread(state.screen_ctrl.list_displays)
        return {"displays": displays}

    @app.get("/api/trackpad-profile", dependencies=[Depends(require_auth)])
    async def api_trackpad_profile() -> dict[str, Any]:
        return state.trackpad_profile.to_dict()

    @app.post("/api/trackpad-profile/refresh", dependencies=[Depends(require_auth)])
    async def api_trackpad_profile_refresh() -> dict[str, Any]:
        state.trackpad_profile = await asyncio.to_thread(read_trackpad_profile, dry_run=cfg.dry_run)
        return state.trackpad_profile.to_dict()

    @app.get("/api/metrics", dependencies=[Depends(require_auth)])
    async def api_metrics(request: Request) -> dict[str, Any]:
        ts_info = await asyncio.to_thread(state.get_tailscale_path, _client_ip(request))
        return {
            "ok": True,
            "mode": state.screen_ctrl.active_mode,
            "streaming_clients": state.screen_ctrl.streaming_clients,
            "tailscale_path": ts_info["path"],
            "jpeg_dropped": state.screen_ctrl.jpeg_dropped,
            "keyframe_requests": state.screen_ctrl.keyframe_requests,
            "stream_recoveries": state.screen_ctrl.stream_recoveries,
            "last_trace": state.last_trace,
            "helper": state.screen_ctrl.helper_stats,
        }

    @app.post("/api/stream/trace", dependencies=[Depends(require_auth)])
    async def api_stream_trace(request: Request, body: StreamTraceRequest) -> dict[str, bool]:
        ts_info = await asyncio.to_thread(state.get_tailscale_path, _client_ip(request))
        record = {
            "ts": int(time.time()),
            "event": body.event,
            "reason": body.reason,
            "mode": body.mode,
            "transport_pref": body.transport_pref,
            "ice_state": body.ice_state,
            "conn_state": body.conn_state,
            "dc_state": body.dc_state,
            "path": body.path or ts_info["path"],
            "rtt_ms": body.rtt_ms,
            "frames_decoded": body.frames_decoded,
            "elapsed_ms": body.elapsed_ms,
        }
        state.last_trace = record
        log_fn = logger.warning if "fallback" in body.event or "fail" in body.event else logger.info
        log_fn(
            "Stream trace event=%s reason=%s pref=%s mode=%s ice=%s conn=%s dc=%s path=%s rtt=%dms decoded=%d elapsed=%dms",
            body.event,
            body.reason,
            body.transport_pref,
            body.mode,
            body.ice_state,
            body.conn_state,
            body.dc_state,
            record["path"],
            body.rtt_ms,
            body.frames_decoded,
            body.elapsed_ms,
        )
        return {"ok": True}

    def _handle_fast_control(
        msg: dict[str, Any], *, last_cursor_sync: list[float] | None = None
    ) -> dict[str, Any] | None:
        kind = msg.get("t")
        if kind == "ping":
            reply: dict[str, Any] = {"t": "pong", "s": int(time.time() * 1000)}
            if "c" in msg:
                reply["c"] = msg["c"]
            return reply
        if kind == "keyframe":
            state.screen_ctrl.request_keyframe_now(min_interval_sec=0.15)
            return None
        if kind == "move":
            t0 = time.perf_counter()
            state.input_ctrl.move_rel(float(msg.get("dx", 0)), float(msg.get("dy", 0)))
            cg_ms = (time.perf_counter() - t0) * 1000.0
            now = time.monotonic()
            state.last_remote_move_ts = now
            want_ack = ("c" in msg) or ("seq" in msg)
            should_cursor = last_cursor_sync is None or (now - last_cursor_sync[0] >= 0.05)
            if want_ack or should_cursor:
                if last_cursor_sync is not None and should_cursor:
                    last_cursor_sync[0] = now
                did = msg.get("display_id")
                target_did = int(did) if did is not None else state.screen_ctrl._display_id
                cur = state.input_ctrl.get_cursor_normalized(target_did, prefer_virtual=True)
                out: dict[str, Any] = {"t": "cursor", **cur, "cg_ms": round(cg_ms, 2)}
                if "c" in msg:
                    out["c"] = msg["c"]
                if "seq" in msg:
                    out["seq"] = msg["seq"]
                return out
            return None
        if kind == "move_abs":
            did = msg.get("display_id")
            target_did = int(did) if did is not None else state.screen_ctrl._display_id
            state.input_ctrl.move_abs(
                float(msg.get("nx", 0)),
                float(msg.get("ny", 0)),
                target_did,
            )
            state.last_remote_move_ts = time.monotonic()
            cur = state.input_ctrl.get_cursor_normalized(target_did, prefer_virtual=True)
            out = {"t": "cursor", **cur}
            if "seq" in msg:
                out["seq"] = msg["seq"]
            return out
        if kind == "scroll":
            state.input_ctrl.scroll(float(msg.get("dx", 0)), float(msg.get("dy", 0)))
            return None
        return None

    @app.post("/api/webrtc/offer", dependencies=[Depends(require_auth)])
    async def api_webrtc_offer(request: Request, body: WebRTCOfferRequest) -> dict[str, str]:
        # Never log body.sdp!
        logger.info(
            "WebRTC offer received display_id=%d quality=%s audio=%s",
            body.display_id,
            body.quality,
            body.audio,
        )
        helper_perms, sr_base = await asyncio.gather(
            asyncio.to_thread(state.screen_ctrl.probe_helper_permissions),
            asyncio.to_thread(check_screen_recording_permission, dry_run=False)
            if not cfg.dry_run
            else asyncio.sleep(0, result=True),
        )
        if not cfg.dry_run and not (sr_base or helper_perms["screen_recording"]):
            logger.warning("Refused WebRTC offer: Screen Recording permission missing")
            raise HTTPException(
                status_code=403,
                detail="Mac chưa cấp quyền Screen Recording cho MacRemote (launchd). Mở System Settings → Privacy & Security → Screen & System Audio Recording.",
            )
        displays = await asyncio.to_thread(state.screen_ctrl.list_displays)
        valid_ids = {int(d["id"]) for d in displays if isinstance(d, dict) and "id" in d}
        if valid_ids and body.display_id not in valid_ids:
            logger.warning("Refused WebRTC offer: unknown display_id=%d", body.display_id)
            raise HTTPException(status_code=404, detail="Display not found")
        ip = _client_ip(request)
        device = _infer_device_label(request.headers.get("user-agent", ""))
        sess = state.get_or_create_session(ip, device, is_local=_is_loopback_request(request))
        sess.channels.add("webrtc")
        await state.on_client_connected()
        try:
            return await state.screen_ctrl.create_webrtc_answer(
                sdp=body.sdp,
                sdp_type=body.type,
                display_id=body.display_id,
                quality=body.quality,
                audio=body.audio,
                show_cursor=body.show_cursor,
                session_id=sess.session_id,
                on_control_msg=_handle_fast_control,
                on_closed=lambda sid=sess.session_id: state.unregister_webrtc_channel(sid),
            )
        except Exception as exc:
            state.unregister_webrtc_channel(sess.session_id)
            logger.warning("WebRTC negotiation error: %s", type(exc).__name__)
            raise HTTPException(status_code=503, detail="WebRTC unavailable") from exc

    @app.post("/api/stream/options", dependencies=[Depends(require_auth)])
    async def api_stream_options(body: StreamOptionsRequest) -> dict[str, Any]:
        return await state.screen_ctrl.update_options(
            display_id=body.display_id,
            quality=body.quality,
            privacy_dim=body.privacy_dim,
            mute_mac=body.mute_mac,
            show_cursor=body.show_cursor,
        )

    @app.post("/api/privacy/auto", dependencies=[Depends(require_auth)])
    async def api_privacy_auto(body: AutoPrivacyRequest) -> dict[str, Any]:
        if body.auto_privacy is not None:
            state.auto_privacy = bool(body.auto_privacy)
        if body.auto_mute is not None:
            state.auto_mute = bool(body.auto_mute)
        await asyncio.to_thread(
            save_auto_privacy_to_env,
            cfg.env_path,
            auto_privacy=body.auto_privacy,
            auto_mute=body.auto_mute,
        )
        return {
            "ok": True,
            "auto_privacy": state.auto_privacy,
            "auto_mute": state.auto_mute,
        }

    @app.get("/api/shortcuts", dependencies=[Depends(require_auth)])
    async def api_shortcuts(request: Request) -> dict[str, Any]:
        return {
            "shortcuts": state.shortcuts_ctrl.list_public(
                include_argv=_is_loopback_request(request)
            )
        }

    @app.post(
        "/api/shortcuts",
        dependencies=[Depends(require_auth), Depends(require_loopback)],
    )
    async def api_shortcuts_create(body: ShortcutCreateRequest) -> dict[str, Any]:
        try:
            created = await asyncio.to_thread(
                state.shortcuts_ctrl.create,
                body.model_dump(exclude_none=True),
            )
            return {"ok": True, "shortcut": created}
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.put(
        "/api/shortcuts/{shortcut_id}",
        dependencies=[Depends(require_auth), Depends(require_loopback)],
    )
    async def api_shortcuts_update(shortcut_id: str, body: ShortcutUpdateRequest) -> dict[str, Any]:
        try:
            updated = await asyncio.to_thread(
                state.shortcuts_ctrl.update,
                shortcut_id,
                body.model_dump(exclude_none=True),
            )
            return {"ok": True, "shortcut": updated}
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Shortcut not found") from exc
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post(
        "/api/shortcuts/reorder",
        dependencies=[Depends(require_auth), Depends(require_loopback)],
    )
    async def api_shortcuts_reorder(body: ShortcutReorderRequest) -> dict[str, Any]:
        try:
            reordered = await asyncio.to_thread(state.shortcuts_ctrl.reorder, body.ids)
            return {"ok": True, "shortcuts": reordered}
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"Shortcut not found: {exc}") from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete(
        "/api/shortcuts/{shortcut_id}",
        dependencies=[Depends(require_auth), Depends(require_loopback)],
    )
    async def api_shortcuts_delete(shortcut_id: str) -> dict[str, Any]:
        try:
            await asyncio.to_thread(state.shortcuts_ctrl.delete, shortcut_id)
            return {"ok": True, "id": shortcut_id}
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Shortcut not found") from exc

    @app.get("/api/sessions", dependencies=[Depends(require_auth)])
    async def api_sessions() -> dict[str, Any]:
        stream_mode = state.screen_ctrl.active_mode
        return {"sessions": [s.public_dict(stream_mode) for s in list(state.sessions.values())]}

    @app.delete("/api/sessions/{session_id}", dependencies=[Depends(require_auth)])
    async def api_sessions_disconnect_one(session_id: str) -> dict[str, Any]:
        ok = await state.disconnect_session(session_id)
        if not ok:
            raise HTTPException(status_code=404, detail="Session not found")
        logger.info("Disconnected session id=%s on request", session_id)
        return {"ok": True, "id": session_id}

    @app.post("/api/sessions/disconnect-all", dependencies=[Depends(require_auth)])
    async def api_sessions_disconnect_all() -> dict[str, Any]:
        disconnected = await state.disconnect_all_sessions()
        logger.info("Disconnected %d active session(s) on request", disconnected)
        return {"ok": True, "disconnected": disconnected}

    @app.post("/api/action/shortcut", dependencies=[Depends(require_auth)])
    async def api_action_shortcut(body: ShortcutActionRequest) -> dict[str, Any]:
        try:
            return await asyncio.to_thread(state.shortcuts_ctrl.execute, body.id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Shortcut not in whitelist") from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/action/power", dependencies=[Depends(require_auth)])
    async def api_action_power(body: PowerActionRequest) -> dict[str, Any]:
        if body.action not in VALID_POWER_ACTIONS:
            raise HTTPException(status_code=400, detail="Unsupported power action")
        return await asyncio.to_thread(state.power_ctrl.execute, body.action)

    @app.post("/api/action/unlock", dependencies=[Depends(require_auth)])
    async def api_action_unlock(request: Request, body: UnlockActionRequest) -> dict[str, Any]:
        if not cfg.enable_unlock:
            raise HTTPException(status_code=404, detail="Unlock feature disabled")
        ip = _client_ip(request)
        if not state.unlock_limiter.record(ip):
            raise HTTPException(status_code=429, detail="Too many unlock attempts")
        locked = await asyncio.to_thread(is_screen_locked, dry_run=cfg.dry_run)
        if not locked:
            logger.warning("Refused unlock from %s: screen is not verified locked", ip)
            raise HTTPException(
                status_code=409,
                detail="Screen is not verified locked; refusing to type password",
            )
        pw = body.password
        try:
            await asyncio.to_thread(state.input_ctrl.type_unlock_secret, pw)
            unlocked = True
            if not cfg.dry_run:
                unlocked = False
                for _ in range(15):
                    await asyncio.sleep(0.1)
                    still_locked = await asyncio.to_thread(is_screen_locked, dry_run=False)
                    if not still_locked:
                        unlocked = True
                        break
            logger.info("Unlock sequence dispatched from %s (unlocked=%s)", ip, unlocked)
            return {"ok": True, "unlocked": unlocked}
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
            await ws.close(code=1008, reason="origin_rejected")
            return None

        ip = _client_ip(ws)
        if not state.auth_limiter.is_allowed(ip):
            await ws.close(code=1008, reason="rate_limited")
            return None

        await ws.accept()
        try:
            raw = await asyncio.wait_for(ws.receive_json(), timeout=WS_AUTH_TIMEOUT_SEC)
        except Exception:
            await ws.close(code=1008, reason="auth_timeout")
            return None

        if not isinstance(raw, dict) or raw.get("t") != "auth":
            state.auth_limiter.record(ip)
            await ws.close(code=1008, reason="invalid_auth_frame")
            return None

        if not verify_token(str(raw.get("token", "")), state.token):
            state.auth_limiter.record(ip)
            logger.warning("Rejected WebSocket auth from %s", ip)
            await ws.close(code=1008, reason="invalid_token")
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
            await ws.close(code=1008, reason="protocol_mismatch")
            return None

        return raw

    # --- Control WebSocket (/ws) ---

    @app.websocket("/ws")
    async def ws_control(ws: WebSocket) -> None:
        auth_msg = await _authenticate_ws(ws)
        if auth_msg is None:
            return
        session = state.register_ws_session(
            ws,
            "control",
            ip=_client_ip(ws),
            device=_infer_device_label(ws.headers.get("user-agent", "")),
            is_local=_is_loopback_request(ws),
        )
        session_id = session.session_id
        state.control_clients += 1
        await state.on_client_connected()
        await ws.send_json({"t": "auth_ok", "protocol": cfg.protocol, "version": cfg.version})
        # Push initial authoritative Mac cursor position & shape immediately on connect.
        last_shape_id: list[str] = [""]
        if not cfg.dry_run:
            init_cur = state.input_ctrl.get_cursor_normalized(
                state.screen_ctrl._display_id, prefer_virtual=False
            )
            await ws.send_json({"t": "cursor", **init_cur, "src": "mac"})
            init_shape = state.input_ctrl.get_cursor_shape()
            if init_shape is not None:
                last_shape_id[0] = init_shape["id"]
                await ws.send_json({"t": "cursor_shape", **init_shape})
            init_focus = await asyncio.to_thread(state.input_ctrl.get_focus_info)
            await ws.send_json({"t": "focus_hint", **init_focus, "initial": True})

        last_cursor_sync = [0.0]
        focus_task: asyncio.Task[None] | None = None

        async def _send_focus_hint_later() -> None:
            await asyncio.sleep(0.11)
            info = await asyncio.to_thread(state.input_ctrl.get_focus_info)
            with contextlib.suppress(Exception):
                await ws.send_json({"t": "focus_hint", **info})

        async def _cursor_watch_loop() -> None:
            last_nx = -1.0
            last_ny = -1.0
            tick = 0
            while True:
                await asyncio.sleep(0.05)
                tick += 1
                # Sync cursor shape (~10 Hz) whenever it changes (even during remote moves).
                if tick % 2 == 0:
                    shape = await asyncio.to_thread(state.input_ctrl.get_cursor_shape)
                    if shape is not None and shape["id"] != last_shape_id[0]:
                        last_shape_id[0] = shape["id"]
                        await ws.send_json({"t": "cursor_shape", **shape})
                if (time.monotonic() - state.last_remote_move_ts) < 0.2:
                    continue
                cur = state.input_ctrl.get_cursor_normalized(
                    state.screen_ctrl._display_id, prefer_virtual=False
                )
                nx, ny = float(cur["nx"]), float(cur["ny"])
                if abs(nx - last_nx) >= 0.0015 or abs(ny - last_ny) >= 0.0015:
                    last_nx, last_ny = nx, ny
                    await ws.send_json({"t": "cursor", **cur, "src": "mac"})

        watch_task = asyncio.create_task(_cursor_watch_loop()) if not cfg.dry_run else None
        try:
            while True:
                msg = await ws.receive_json()
                if not isinstance(msg, dict):
                    continue
                kind = msg.get("t")
                if kind in ("ping", "move", "move_abs", "scroll", "keyframe"):
                    if kind == "ping" and isinstance(msg.get("rtt_ms"), (int, float)):
                        session.rtt_ms = max(0, int(msg["rtt_ms"]))
                    reply = _handle_fast_control(msg, last_cursor_sync=last_cursor_sync)
                    if reply is not None:
                        await ws.send_json(reply)
                elif kind == "cursor_shape_get":
                    shape = await asyncio.to_thread(state.input_ctrl.get_cursor_shape)
                    if shape is not None:
                        await ws.send_json({"t": "cursor_shape", **shape})
                elif kind == "click":
                    btn = str(msg.get("btn", "left"))
                    if btn not in VALID_BUTTONS:
                        await ws.send_json({"t": "error", "code": "invalid_button"})
                        continue
                    mods = msg.get("mods")
                    mods_list = [str(m) for m in mods] if isinstance(mods, list) else None
                    state.input_ctrl.click(btn, int(msg.get("count", 1)), mods=mods_list)
                    if state.screen_ctrl.active_mode in ("webrtc", "both"):
                        state.screen_ctrl.request_keyframe_now(min_interval_sec=0.45)
                    if btn == "left" and not cfg.dry_run:
                        if focus_task is not None and not focus_task.done():
                            focus_task.cancel()
                        focus_task = asyncio.create_task(_send_focus_hint_later())
                elif kind == "down":
                    btn = str(msg.get("btn", "left"))
                    if btn not in VALID_BUTTONS:
                        await ws.send_json({"t": "error", "code": "invalid_button"})
                        continue
                    mods = msg.get("mods")
                    mods_list = [str(m) for m in mods] if isinstance(mods, list) else None
                    state.input_ctrl.mouse_down(btn, mods=mods_list)
                elif kind == "up":
                    btn = str(msg.get("btn", "left"))
                    if btn not in VALID_BUTTONS:
                        await ws.send_json({"t": "error", "code": "invalid_button"})
                        continue
                    mods = msg.get("mods")
                    mods_list = [str(m) for m in mods] if isinstance(mods, list) else None
                    state.input_ctrl.mouse_up(btn, mods=mods_list)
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
                    if state.screen_ctrl.active_mode in ("webrtc", "both"):
                        state.screen_ctrl.request_keyframe_now(min_interval_sec=0.35)
                elif kind == "key":
                    key = str(msg.get("key", ""))
                    mods = msg.get("mods")
                    mods_list = [str(m) for m in mods] if isinstance(mods, list) else []
                    if not key:
                        continue
                    try:
                        async with state.typing_lock:
                            await asyncio.to_thread(state.input_ctrl.key, key, mods_list)
                    except ValueError:
                        await ws.send_json({"t": "error", "code": "invalid_key"})
                elif kind == "text":
                    # Never log `value`! Serialize typing & run off event loop.
                    value = str(msg.get("value", ""))
                    if len(value) > 10_000:
                        await ws.send_json({"t": "error", "code": "text_too_long"})
                        del value
                        continue
                    enter = bool(msg.get("enter", False))
                    direct = bool(msg.get("direct", False))
                    try:
                        backspaces = max(0, min(128, int(msg.get("backspaces", 0) or 0)))
                    except (TypeError, ValueError):
                        backspaces = 0
                    async with state.typing_lock:
                        await asyncio.to_thread(
                            state.input_ctrl.type_text,
                            value,
                            enter=enter,
                            direct=direct,
                            backspaces=backspaces,
                        )
                    del value
                else:
                    await ws.send_json({"t": "error", "code": "unknown_message"})
        except WebSocketDisconnect:
            pass
        except Exception as exc:
            logger.warning("Control WS error: %s", type(exc).__name__)
        finally:
            if focus_task is not None and not focus_task.done():
                focus_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await focus_task
            if watch_task is not None:
                watch_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await watch_task
            state.input_ctrl.release_all()
            state.unregister_ws_session(session_id, ws, "control")
            state.control_clients = max(0, state.control_clients - 1)
            await state.on_client_disconnected()

    # --- Binary JPEG Fallback WebSocket (/ws/screen) ---

    @app.websocket("/ws/screen")
    async def ws_screen(ws: WebSocket) -> None:
        auth_msg = await _authenticate_ws(ws)
        if auth_msg is None:
            return
        display_id = auth_msg.get("display_id")
        quality = auth_msg.get("quality")
        show_cursor = auth_msg.get("show_cursor")
        use_hdr = bool(auth_msg.get("frame_hdr", False))
        helper_perms, sr_base = await asyncio.gather(
            asyncio.to_thread(state.screen_ctrl.probe_helper_permissions),
            asyncio.to_thread(check_screen_recording_permission, dry_run=False)
            if not cfg.dry_run
            else asyncio.sleep(0, result=True),
        )
        if not cfg.dry_run and not (sr_base or helper_perms["screen_recording"]):
            await ws.send_json(
                {
                    "t": "error",
                    "code": "no_screen_recording_permission",
                    "message": "Mac chưa cấp quyền Screen Recording cho MacRemote (launchd).",
                }
            )
            await ws.close(code=1008, reason="no_permission")
            return

        session = state.register_ws_session(
            ws,
            "screen",
            ip=_client_ip(ws),
            device=_infer_device_label(ws.headers.get("user-agent", "")),
            is_local=_is_loopback_request(ws),
        )
        session_id = session.session_id
        await state.on_client_connected()
        await ws.send_json(
            {"t": "auth_ok", "protocol": cfg.protocol, "mode": "jpeg", "frame_hdr": use_hdr}
        )

        meta_queue: asyncio.Queue[tuple[str, dict[str, Any]]] = asyncio.Queue(maxsize=6)
        client_ip = _client_ip(ws)

        def _on_helper_event(ev: dict[str, Any]) -> None:
            etype = ev.get("event")
            if etype in ("error", "stream_stopped"):
                if meta_queue.full():
                    with contextlib.suppress(asyncio.QueueEmpty):
                        meta_queue.get_nowait()
                with contextlib.suppress(asyncio.QueueFull):
                    meta_queue.put_nowait(("error", ev))
            elif etype == "stats":
                if meta_queue.full():
                    with contextlib.suppress(asyncio.QueueEmpty):
                        meta_queue.get_nowait()
                with contextlib.suppress(asyncio.QueueFull):
                    meta_queue.put_nowait(("stats", ev))

        state.screen_ctrl.add_event_listener(_on_helper_event)
        frame_ev = await state.screen_ctrl.subscribe_jpeg(
            display_id=int(display_id) if display_id is not None else None,
            quality=str(quality) if quality is not None else None,
            show_cursor=bool(show_cursor) if show_cursor is not None else None,
        )

        # Pull-based flow control: max 1 JPEG frame in flight when client sends `ack`.
        ack_ev = asyncio.Event()
        ack_ev.set()
        last_sent_seq = 0

        async def _recv_loop() -> None:
            while True:
                msg = await ws.receive_json()
                if not isinstance(msg, dict):
                    continue
                kind = msg.get("t")
                if kind == "ack":
                    ack_ev.set()
                elif kind == "options":
                    await state.screen_ctrl.update_options(
                        display_id=msg.get("display_id"),
                        quality=msg.get("quality"),
                        show_cursor=msg.get("show_cursor"),
                    )

        async def _send_loop() -> None:
            nonlocal last_sent_seq
            if cfg.dry_run:
                sample = make_test_jpeg_bytes()
                if use_hdr:
                    hdr = JPEG_FRAME_HDR.pack(1, int(time.time() * 1000) & 0xFFFFFFFF, 0, 0)
                    await ws.send_bytes(hdr + sample)
                else:
                    await ws.send_bytes(sample)
                await asyncio.Event().wait()
                return
            while True:
                if use_hdr:
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(ack_ev.wait(), timeout=5.0)
                while True:
                    latest = state.screen_ctrl.latest_jpeg
                    if latest is not None and latest[0] > last_sent_seq:
                        seq, jpeg, _pts_us, _rx_mono = latest
                        last_sent_seq = seq
                        state.screen_ctrl.mark_jpeg_sent(seq)
                        if use_hdr:
                            ack_ev.clear()
                            enc_x10 = min(
                                65535, int(round(state.screen_ctrl.last_jpeg_enc_ms * 10))
                            )
                            hdr = JPEG_FRAME_HDR.pack(
                                seq & 0xFFFFFFFF,
                                int(time.time() * 1000) & 0xFFFFFFFF,
                                enc_x10,
                                0,
                            )
                            await ws.send_bytes(hdr + jpeg)
                        else:
                            await ws.send_bytes(jpeg)
                        break
                    frame_ev.clear()
                    await frame_ev.wait()

        async def _meta_loop() -> None:
            while True:
                kind, ev = await meta_queue.get()
                if kind == "error":
                    await ws.send_json(
                        {
                            "t": "error",
                            "code": str(ev.get("code") or "capture_error"),
                            "message": str(ev.get("message") or "Lỗi capture màn hình"),
                        }
                    )
                else:
                    ts_info = await asyncio.to_thread(state.get_tailscale_path, client_ip)
                    await ws.send_json(
                        {
                            "t": "stats",
                            "helper": ev,
                            "jpeg_dropped": state.screen_ctrl.jpeg_dropped,
                            "tailscale_path": ts_info["path"],
                        }
                    )

        recv_task = asyncio.create_task(_recv_loop())
        send_task = asyncio.create_task(_send_loop())
        meta_task = asyncio.create_task(_meta_loop())
        try:
            done, pending = await asyncio.wait(
                {recv_task, send_task, meta_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for p in pending:
                p.cancel()
            for t in done:
                t.result()
        except WebSocketDisconnect:
            pass
        except Exception as exc:
            logger.warning("Screen WS error: %s", type(exc).__name__)
        finally:
            for t in (recv_task, send_task, meta_task):
                if not t.done():
                    t.cancel()
            state.unregister_ws_session(session_id, ws, "screen")
            state.screen_ctrl.remove_event_listener(_on_helper_event)
            await state.screen_ctrl.unsubscribe_jpeg(frame_ev)
            await state.on_client_disconnected()

    # --- Static PWA files ---

    @app.middleware("http")
    async def _pwa_no_cache_middleware(request: Request, call_next: Any) -> Any:
        response = await call_next(request)
        path = request.url.path
        if path in ("/", "/sw.js") or path.endswith((".html", ".js", ".css")):
            response.headers["Cache-Control"] = "no-cache, must-revalidate"
        return response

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

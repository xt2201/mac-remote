"""Screen capture helper manager, WebRTC/JPEG streaming, Privacy Dim, and Keep Mac Quiet."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import struct
import subprocess
import time
from collections.abc import Callable
from fractions import Fraction
from pathlib import Path
from typing import Any

from daemon.config import CAPTURE_IDLE_SHUTDOWN_SEC, QUALITY_PRESETS

logger = logging.getLogger("macremote.screen")

# Binary frame types matching daemon/capture_helper.swift
PKT_H264_DELTA = 0x01
PKT_JPEG = 0x02
PKT_AUDIO_PCM = 0x03
PKT_JSON = 0x04
PKT_H264_KEYFRAME = 0x05

HEADER_STRUCT = struct.Struct(">BIQ")  # type: u8, length: u32 BE, pts_us: u64 BE


def make_test_jpeg_bytes() -> bytes:
    """Create a tiny valid JPEG for dry-run WebSocket screen tests."""
    # Minimal 1x1 JPEG via Pillow if installed, else static valid JFIF header bytes.
    try:
        import io

        from PIL import Image

        buf = io.BytesIO()
        Image.new("RGB", (64, 36), (18, 28, 42)).save(buf, format="JPEG", quality=60)
        return buf.getvalue()
    except Exception:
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


def parse_system_mute() -> bool | None:
    try:
        proc = subprocess.run(
            ["/usr/bin/osascript", "-e", "output muted of (get volume settings)"],
            capture_output=True,
            text=True,
            timeout=2.0,
            check=False,
        )
        if proc.returncode != 0:
            return None
        return proc.stdout.strip().lower() == "true"
    except (OSError, subprocess.SubprocessError):
        return None


def set_system_mute(muted: bool) -> bool:
    flag = "true" if muted else "false"
    try:
        proc = subprocess.run(
            ["/usr/bin/osascript", "-e", f"set volume output muted {flag}"],
            capture_output=True,
            timeout=2.0,
            check=False,
        )
        return proc.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


class ScreenController:
    """Manages Swift capture helper lifecycle, WebRTC sessions, JPEG subscribers,
    Privacy Dim state (with guaranteed restore), and Keep Mac Quiet mute state.
    """

    def __init__(
        self,
        helper_path: Path,
        *,
        dry_run: bool = False,
        enable_privacy_dim: bool = True,
        enable_keep_quiet: bool = True,
        enable_audio: bool = True,
    ) -> None:
        self.helper_path = helper_path
        self.dry_run = dry_run
        self.enable_privacy_dim = enable_privacy_dim
        self.enable_keep_quiet = enable_keep_quiet
        self.enable_audio = enable_audio

        self._proc: asyncio.subprocess.Process | None = None
        self._reader_task: asyncio.Task[None] | None = None
        self._idle_task: asyncio.Task[None] | None = None
        self._lock = asyncio.Lock()

        self._display_id = 1
        self._quality = "auto"
        self._audio_active = False
        self._show_cursor = True

        # Single-slot latest-frame JPEG buffer (zero backlog growth!)
        self._jpeg_seq = 0
        self._jpeg_dropped = 0
        self._latest_jpeg: tuple[int, bytes, int, float] | None = None
        self._latest_jpeg_sent = True
        self._jpeg_subscribers: set[asyncio.Event] = set()

        self._h264_queues: set[asyncio.Queue[tuple[bytes, int, bool]]] = set()
        self._h264_wait_kf: set[asyncio.Queue[tuple[bytes, int, bool]]] = set()
        self._last_kf_req_at: float = 0.0
        self._keyframe_requests: int = 0
        self._stream_recoveries: int = 0
        self._audio_queues: set[asyncio.Queue[tuple[bytes, int]]] = set()
        self._peer_connections: set[Any] = set()
        self._pc_session_ids: dict[Any, str] = {}
        self._pc_cleanup_callbacks: dict[Any, Callable[[], None]] = {}
        self._event_listeners: list[Callable[[dict[str, Any]], None]] = []

        # Reversible hardware states restored automatically on disconnect / shutdown
        self._privacy_dim_active = False
        self._saved_brightness: dict[int, float] = {}
        self._mute_active = False
        self._saved_muted: bool | None = None
        self._last_error: str | None = None
        self._helper_stats: dict[str, Any] = {}
        self._last_jpeg_enc_ms: float = 0.0
        self._h264_passthrough_available = True

    @property
    def streaming_clients(self) -> int:
        return len(self._jpeg_subscribers) + len(self._peer_connections)

    @property
    def latest_jpeg(self) -> tuple[int, bytes, int, float] | None:
        return self._latest_jpeg

    def mark_jpeg_sent(self, seq: int) -> None:
        if self._latest_jpeg is not None and self._latest_jpeg[0] == seq:
            self._latest_jpeg_sent = True

    @property
    def helper_stats(self) -> dict[str, Any]:
        return dict(self._helper_stats)

    @property
    def jpeg_dropped(self) -> int:
        return self._jpeg_dropped

    @property
    def last_jpeg_enc_ms(self) -> float:
        return self._last_jpeg_enc_ms

    @property
    def keyframe_requests(self) -> int:
        return self._keyframe_requests

    @property
    def stream_recoveries(self) -> int:
        return self._stream_recoveries

    def request_keyframe_now(self, *, min_interval_sec: float = 0.15) -> bool:
        """Debounced public keyframe request (also triggers immediate IDR from helper cache)."""
        now = time.monotonic()
        if now - self._last_kf_req_at < min_interval_sec:
            return False
        self._last_kf_req_at = now
        self._keyframe_requests += 1
        if self.dry_run:
            return True
        with contextlib.suppress(RuntimeError):
            loop = asyncio.get_running_loop()
            loop.create_task(self._send_cmd({"cmd": "request_keyframe"}))
            return True
        return False

    @property
    def active_mode(self) -> str:
        if self._peer_connections and self._jpeg_subscribers:
            return "both"
        if self._peer_connections:
            return "webrtc"
        if self._jpeg_subscribers:
            return "jpeg"
        return "idle"

    @property
    def privacy_dim_active(self) -> bool:
        return self._privacy_dim_active

    @property
    def mute_mac_active(self) -> bool:
        return self._mute_active

    @property
    def last_error(self) -> str | None:
        return self._last_error

    def probe_helper_permissions(self) -> dict[str, bool]:
        """Run helper --probe-permissions in the daemon's own TCC context."""
        if self.dry_run:
            return {"accessibility": True, "screen_recording": True}
        if not self.helper_path.exists():
            return {"accessibility": False, "screen_recording": False}
        try:
            proc = subprocess.run(
                [str(self.helper_path), "--probe-permissions"],
                capture_output=True,
                text=True,
                timeout=3.0,
                check=False,
            )
            if proc.returncode != 0 or not proc.stdout.strip():
                return {"accessibility": False, "screen_recording": False}
            data = json.loads(proc.stdout)
            return {
                "accessibility": bool(data.get("accessibility", False)),
                "screen_recording": bool(data.get("screen_recording", False)),
            }
        except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
            return {"accessibility": False, "screen_recording": False}

    def add_event_listener(self, fn: Callable[[dict[str, Any]], None]) -> None:
        self._event_listeners.append(fn)

    def remove_event_listener(self, fn: Callable[[dict[str, Any]], None]) -> None:
        with contextlib.suppress(ValueError):
            self._event_listeners.remove(fn)

    def list_displays(self) -> list[dict[str, Any]]:
        if self.dry_run:
            return [
                {
                    "id": 1,
                    "name": "Built-in Display",
                    "width": 1512,
                    "height": 982,
                    "primary": True,
                    "builtin": True,
                    "can_dim": True,
                    "brightness": 0.8,
                }
            ]
        if not self.helper_path.exists():
            return []
        try:
            proc = subprocess.run(
                [str(self.helper_path), "--list-displays"],
                capture_output=True,
                text=True,
                timeout=3.0,
                check=False,
            )
            if proc.returncode != 0 or not proc.stdout.strip():
                return []
            data = json.loads(proc.stdout)
            displays = data.get("displays", [])
            return displays if isinstance(displays, list) else []
        except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
            return []

    async def _send_cmd(self, payload: dict[str, Any]) -> bool:
        if self.dry_run or self._proc is None or self._proc.stdin is None:
            return False
        if self._proc.returncode is not None:
            return False
        try:
            line = (json.dumps(payload) + "\n").encode("utf-8")
            self._proc.stdin.write(line)
            await self._proc.stdin.drain()
            return True
        except (OSError, ConnectionResetError):
            return False

    async def _ensure_helper_running(self) -> bool:
        if self.dry_run:
            return True
        if not self.helper_path.exists():
            self._last_error = "capture_helper binary missing"
            return False
        if self._proc is not None and self._proc.returncode is None:
            return True
        try:
            self._proc = await asyncio.create_subprocess_exec(
                str(self.helper_path),
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
            self._reader_task = asyncio.create_task(self._read_helper_loop())
            self._last_error = None
            return True
        except OSError as exc:
            self._last_error = str(exc)
            logger.warning("Failed to start capture helper: %s", exc)
            return False

    async def _read_helper_loop(self) -> None:
        proc = self._proc
        if proc is None or proc.stdout is None:
            return
        try:
            while True:
                header = await proc.stdout.readexactly(HEADER_STRUCT.size)
                pkt_type, length, pts_us = HEADER_STRUCT.unpack(header)
                if length > 32 * 1024 * 1024:
                    logger.warning("Dropping oversized helper packet (%d bytes)", length)
                    break
                payload = await proc.stdout.readexactly(length) if length > 0 else b""
                self._dispatch_packet(pkt_type, pts_us, payload)
        except (asyncio.IncompleteReadError, asyncio.CancelledError):
            pass
        except Exception as exc:
            logger.warning("Capture helper reader exited: %s", exc)

    def _request_keyframe_soon(self) -> None:
        self.request_keyframe_now(min_interval_sec=0.25)

    def _dispatch_packet(self, pkt_type: int, pts_us: int, payload: bytes) -> None:
        if pkt_type == PKT_JPEG:
            self._jpeg_seq += 1
            if (
                self._jpeg_subscribers
                and self._latest_jpeg is not None
                and not self._latest_jpeg_sent
            ):
                self._jpeg_dropped += 1
            self._latest_jpeg = (self._jpeg_seq, payload, pts_us, time.monotonic())
            self._latest_jpeg_sent = False
            for ev in list(self._jpeg_subscribers):
                ev.set()
        elif pkt_type in (PKT_H264_DELTA, PKT_H264_KEYFRAME):
            is_kf = pkt_type == PKT_H264_KEYFRAME
            need_kf = False
            for q in list(self._h264_queues):
                if q in self._h264_wait_kf:
                    if not is_kf:
                        continue
                    self._h264_wait_kf.discard(q)
                if q.full():
                    if is_kf:
                        while not q.empty():
                            with contextlib.suppress(asyncio.QueueEmpty):
                                q.get_nowait()
                    else:
                        # Dropping a delta corrupts P-frame references; flush and wait for IDR.
                        while not q.empty():
                            with contextlib.suppress(asyncio.QueueEmpty):
                                q.get_nowait()
                        self._h264_wait_kf.add(q)
                        need_kf = True
                        continue
                with contextlib.suppress(asyncio.QueueFull):
                    q.put_nowait((payload, pts_us, is_kf))
            if need_kf:
                self._request_keyframe_soon()
        elif pkt_type == PKT_AUDIO_PCM:
            for q in list(self._audio_queues):
                if q.full():
                    with contextlib.suppress(asyncio.QueueEmpty):
                        q.get_nowait()
                with contextlib.suppress(asyncio.QueueFull):
                    q.put_nowait((payload, pts_us))
        elif pkt_type == PKT_JSON:
            try:
                ev = json.loads(payload.decode("utf-8"))
                event_name = str(ev.get("event", ""))
                if event_name == "stats":
                    self._helper_stats = ev
                    if "last_jpeg_enc_ms" in ev:
                        self._last_jpeg_enc_ms = float(ev["last_jpeg_enc_ms"])
                elif event_name == "error":
                    self._last_error = str(ev.get("message") or ev.get("code") or "capture error")
                    logger.warning(
                        "Capture helper error code=%s message=%s",
                        ev.get("code"),
                        self._last_error,
                    )
                elif event_name == "audio_unavailable":
                    logger.warning(
                        "Capture helper audio unavailable (%s:%s): %s (falling back to video-only)",
                        ev.get("domain"),
                        ev.get("code"),
                        ev.get("message"),
                    )
                elif event_name == "stream_stopped":
                    logger.warning(
                        "Capture helper stream stopped (%s:%s): %s",
                        ev.get("domain"),
                        ev.get("code"),
                        ev.get("message"),
                    )
                elif event_name == "stream_recovering":
                    logger.warning(
                        "Capture helper stall detected (idle=%ss), restarting SCStream",
                        ev.get("idle_sec"),
                    )
                elif event_name == "stream_recovered":
                    self._stream_recoveries += 1
                    logger.info("Capture helper SCStream recovered (#%d)", self._stream_recoveries)
                    for q in list(self._h264_queues):
                        self._h264_wait_kf.add(q)
                    self.request_keyframe_now(min_interval_sec=0.0)
                elif event_name in ("ready", "started", "reconfigured"):
                    logger.info("Capture helper event=%s", event_name)
                for listener in list(self._event_listeners):
                    listener(ev)
            except (UnicodeDecodeError, json.JSONDecodeError):
                pass

    async def _configure_capture(self) -> None:
        preset = QUALITY_PRESETS.get(self._quality, QUALITY_PRESETS["auto"])
        has_webrtc = len(self._peer_connections) > 0
        has_jpeg = len(self._jpeg_subscribers) > 0
        if has_webrtc and has_jpeg:
            mode = "both"
        elif has_webrtc:
            mode = "h264"
        else:
            mode = "jpeg"

        self._audio_active = bool(self.enable_audio and has_webrtc and len(self._audio_queues) > 0)

        await self._send_cmd(
            {
                "cmd": "configure",
                "display_id": self._display_id,
                "fps": int(preset["fps"]),
                "bitrate": int(preset["bitrate"]),
                "scale": float(preset["scale"]),
                "jpeg_scale": float(preset.get("jpeg_scale", preset["scale"])),
                "jpeg_quality": float(preset["jpeg_quality"]) / 100.0,
                "jpeg_fps": int(preset["jpeg_fps"]),
                "video_mode": mode,
                "audio": self._audio_active,
                "show_cursor": self._show_cursor,
            }
        )

    async def _schedule_idle_stop_if_empty(self) -> None:
        if self.streaming_clients > 0:
            return
        # Restore privacy dim and mac mute immediately when last client disconnects.
        await self.restore_environment()
        if self._idle_task and not self._idle_task.done():
            return

        async def _stop_later() -> None:
            await asyncio.sleep(CAPTURE_IDLE_SHUTDOWN_SEC)
            if self.streaming_clients == 0:
                await self._stop_helper()

        self._idle_task = asyncio.create_task(_stop_later())

    async def _stop_helper(self) -> None:
        if self.dry_run:
            return
        proc = self._proc
        self._proc = None
        if proc is not None and proc.returncode is None:
            try:
                if proc.stdin is not None:
                    proc.stdin.write(b'{"cmd":"stop"}\n')
                    await proc.stdin.drain()
                await asyncio.wait_for(proc.wait(), timeout=2.0)
            except (OSError, TimeoutError):
                with contextlib.suppress(ProcessLookupError):
                    proc.terminate()
        if self._reader_task is not None:
            self._reader_task.cancel()
            self._reader_task = None

    async def subscribe_jpeg(
        self,
        *,
        display_id: int | None = None,
        quality: str | None = None,
        show_cursor: bool | None = None,
    ) -> asyncio.Event:
        async with self._lock:
            if self._idle_task and not self._idle_task.done():
                self._idle_task.cancel()
            if display_id is not None:
                self._display_id = int(display_id)
            if quality in QUALITY_PRESETS:
                self._quality = quality
            if show_cursor is not None:
                self._show_cursor = bool(show_cursor)
            ev = asyncio.Event()
            self._jpeg_subscribers.add(ev)
            self._latest_jpeg = None
            if not self.dry_run:
                ok = await self._ensure_helper_running()
                if ok:
                    await self._configure_capture()
            return ev

    async def unsubscribe_jpeg(self, ev: asyncio.Event) -> None:
        async with self._lock:
            self._jpeg_subscribers.discard(ev)
            if self.streaming_clients > 0:
                await self._configure_capture()
            else:
                await self._schedule_idle_stop_if_empty()

    async def update_options(
        self,
        *,
        display_id: int | None = None,
        quality: str | None = None,
        privacy_dim: bool | None = None,
        mute_mac: bool | None = None,
        show_cursor: bool | None = None,
    ) -> dict[str, Any]:
        async with self._lock:
            if display_id is not None:
                self._display_id = int(display_id)
            if quality in QUALITY_PRESETS:
                self._quality = quality
            if show_cursor is not None:
                self._show_cursor = bool(show_cursor)

            if privacy_dim is not None and self.enable_privacy_dim:
                await self._apply_privacy_dim(bool(privacy_dim), self._display_id)

            if mute_mac is not None and self.enable_keep_quiet:
                self._apply_mute_mac(bool(mute_mac))

            if self.streaming_clients > 0 and not self.dry_run:
                await self._configure_capture()

            return {
                "ok": True,
                "display_id": self._display_id,
                "quality": self._quality,
                "privacy_dim": self._privacy_dim_active,
                "mute_mac": self._mute_active,
                "show_cursor": self._show_cursor,
            }

    async def _apply_privacy_dim(self, enable: bool, display_id: int) -> None:
        if self.dry_run:
            if enable:
                self._saved_brightness.setdefault(display_id, 0.8)
                self._privacy_dim_active = True
            else:
                self._saved_brightness.pop(display_id, None)
                self._privacy_dim_active = False
            return

        if enable:
            displays = await asyncio.to_thread(self.list_displays)
            target = next((d for d in displays if int(d.get("id", -1)) == display_id), None)
            if target is None or not target.get("can_dim", False):
                return
            orig_brightness = target.get("brightness")
            if orig_brightness is None:
                logger.warning("Refusing Privacy Dim: initial brightness unavailable")
                return
            self._saved_brightness.setdefault(display_id, float(orig_brightness))
            if await self._ensure_helper_running():
                ok = await self._send_cmd(
                    {"cmd": "set_brightness", "display_id": display_id, "value": 0.0}
                )
                if ok:
                    self._privacy_dim_active = True
        else:
            await self.restore_privacy_dim()

    async def restore_privacy_dim(self) -> None:
        if self.dry_run:
            self._saved_brightness.clear()
            self._privacy_dim_active = False
            return
        if not self._privacy_dim_active and not self._saved_brightness:
            return
        for did, val in list(self._saved_brightness.items()):
            await self._send_cmd({"cmd": "set_brightness", "display_id": did, "value": float(val)})
        self._saved_brightness.clear()
        self._privacy_dim_active = False

    def _apply_mute_mac(self, enable: bool) -> None:
        if self.dry_run:
            if enable and not self._mute_active:
                self._saved_muted = False
                self._mute_active = True
            elif not enable:
                self._saved_muted = None
                self._mute_active = False
            return

        if enable:
            if not self._mute_active:
                self._saved_muted = parse_system_mute()
            if set_system_mute(True):
                self._mute_active = True
        else:
            self.restore_mute_mac()

    def restore_mute_mac(self) -> None:
        if self.dry_run:
            self._saved_muted = None
            self._mute_active = False
            return
        if self._mute_active:
            prev = False if self._saved_muted is None else self._saved_muted
            set_system_mute(prev)
            self._saved_muted = None
            self._mute_active = False

    async def restore_environment(self) -> None:
        await self.restore_privacy_dim()
        self.restore_mute_mac()

    async def create_webrtc_answer(
        self,
        *,
        sdp: str,
        sdp_type: str,
        display_id: int = 1,
        quality: str = "auto",
        audio: bool = False,
        show_cursor: bool | None = None,
        session_id: str | None = None,
        on_control_msg: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None,
        on_closed: Callable[[], None] | None = None,
    ) -> dict[str, str]:
        """Handle WebRTC SDP offer -> answer (dry-run returns synthetic valid answer)."""
        if self.dry_run:
            return {
                "sdp": "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=MacRemoteDryRun\r\nt=0 0\r\n",
                "type": "answer",
            }

        import av
        from aiortc import (
            MediaStreamTrack,
            RTCConfiguration,
            RTCPeerConnection,
            RTCSessionDescription,
        )

        want_audio = bool(audio and self.enable_audio)
        async with self._lock:
            if self._idle_task and not self._idle_task.done():
                self._idle_task.cancel()
            self._display_id = int(display_id)
            if quality in QUALITY_PRESETS:
                self._quality = quality
            if show_cursor is not None:
                self._show_cursor = bool(show_cursor)

        pc = RTCPeerConnection(configuration=RTCConfiguration(iceServers=[]))
        h264_q: asyncio.Queue[tuple[bytes, int, bool]] = asyncio.Queue(maxsize=8)
        audio_q: asyncio.Queue[tuple[bytes, int]] = asyncio.Queue(maxsize=12)

        self._peer_connections.add(pc)
        if session_id:
            self._pc_session_ids[pc] = session_id
        if on_closed is not None:
            self._pc_cleanup_callbacks[pc] = on_closed
        self._h264_queues.add(h264_q)
        if want_audio:
            self._audio_queues.add(audio_q)

        # True hardware H.264 passthrough: return av.Packet so aiortc calls H264Encoder.pack()
        # instead of re-encoding with software libx264.
        class H264PassthroughTrack(MediaStreamTrack):
            kind = "video"

            def __init__(self, codec_q: asyncio.Queue[tuple[bytes, int, bool]]) -> None:
                super().__init__()
                self._codec_q = codec_q
                self._base_pts_us: int | None = None
                self._last_pts = -1
                self._waiting_keyframe = True

            async def recv(self) -> av.Packet:
                while True:
                    data, pts_us, is_kf = await self._codec_q.get()
                    if self._waiting_keyframe:
                        if not is_kf:
                            continue
                        self._waiting_keyframe = False
                    if self._base_pts_us is None:
                        self._base_pts_us = pts_us
                    rel_us = max(0, pts_us - self._base_pts_us)
                    # Exact 90kHz clock without drifting +3000 jumps.
                    pts_90k = int(round(rel_us * 0.09))
                    if pts_90k <= self._last_pts:
                        pts_90k = self._last_pts + 1
                    self._last_pts = pts_90k
                    pkt = av.Packet(data)
                    pkt.pts = pts_90k
                    pkt.dts = pts_90k
                    pkt.time_base = Fraction(1, 90000)
                    return pkt

        class SystemAudioTrack(MediaStreamTrack):
            kind = "audio"

            def __init__(self, q: asyncio.Queue[tuple[bytes, int]]) -> None:
                super().__init__()
                self._q = q
                self._pts = 0

            async def recv(self) -> av.AudioFrame:
                pcm, _ = await self._q.get()
                samples = len(pcm) // 4  # 16-bit stereo
                frame = av.AudioFrame(format="s16", layout="stereo", samples=max(1, samples))
                frame.sample_rate = 48000
                frame.planes[0].update(pcm[: max(1, samples) * 4])
                frame.pts = self._pts
                frame.time_base = Fraction(1, 48000)
                self._pts += max(1, samples)
                return frame

        async def _cleanup_pc() -> None:
            r = reaper_ref[0]
            if r is not None and not r.done():
                r.cancel()
            cb: Callable[[], None] | None = None
            async with self._lock:
                self._peer_connections.discard(pc)
                self._pc_session_ids.pop(pc, None)
                cb = self._pc_cleanup_callbacks.pop(pc, None)
                self._h264_queues.discard(h264_q)
                self._h264_wait_kf.discard(h264_q)
                self._audio_queues.discard(audio_q)
                if self.streaming_clients > 0:
                    await self._configure_capture()
                else:
                    await self._schedule_idle_stop_if_empty()
            if cb is not None:
                with contextlib.suppress(Exception):
                    cb()

        disconnect_task: asyncio.Task[None] | None = None
        reaper_ref: list[asyncio.Task[None] | None] = [None]

        @pc.on("iceconnectionstatechange")
        async def _on_ice_change() -> None:
            logger.info(
                "WebRTC ICE state=%s (conn=%s)",
                pc.iceConnectionState,
                pc.connectionState,
            )

        @pc.on("connectionstatechange")
        async def _on_state_change() -> None:
            nonlocal disconnect_task
            logger.info(
                "WebRTC peer state=%s ice=%s",
                pc.connectionState,
                pc.iceConnectionState,
            )
            if pc.connectionState == "connected":
                if disconnect_task and not disconnect_task.done():
                    disconnect_task.cancel()
                    disconnect_task = None
            elif pc.connectionState == "disconnected":
                if disconnect_task is None or disconnect_task.done():

                    async def _grace_cleanup() -> None:
                        await asyncio.sleep(6.5)
                        if pc.connectionState in ("disconnected", "failed", "closed"):
                            with contextlib.suppress(Exception):
                                await pc.close()
                            await _cleanup_pc()

                    disconnect_task = asyncio.create_task(_grace_cleanup())
            elif pc.connectionState in ("failed", "closed"):
                if disconnect_task and not disconnect_task.done():
                    disconnect_task.cancel()
                if not reaper.done():
                    reaper.cancel()
                await _cleanup_pc()

        # Reap stale PCs that never finish ICE negotiation (avoid leaking clients).
        async def _reap_unconnected() -> None:
            await asyncio.sleep(12.0)
            if pc.connectionState not in ("connected", "completed"):
                logger.warning(
                    "Closing stale WebRTC peer (state=%s ice=%s)",
                    pc.connectionState,
                    pc.iceConnectionState,
                )
                with contextlib.suppress(Exception):
                    await pc.close()
                await _cleanup_pc()

        reaper = asyncio.create_task(_reap_unconnected())
        reaper_ref[0] = reaper

        def _cancel_reaper_on_connect() -> None:
            if pc.connectionState in ("connected", "completed") and not reaper.done():
                reaper.cancel()

        pc.on("connectionstatechange")(_cancel_reaper_on_connect)

        # Support unordered low-latency WebRTC DataChannel for pointer moves.
        @pc.on("datachannel")
        def _on_datachannel(channel: Any) -> None:
            if getattr(channel, "label", "") != "control":
                return

            @channel.on("message")
            def _on_msg(message: Any) -> None:
                if not on_control_msg or not isinstance(message, str):
                    return
                with contextlib.suppress(Exception):
                    msg = json.loads(message)
                    if isinstance(msg, dict):
                        reply = on_control_msg(msg)
                        if reply is not None and channel.readyState == "open":
                            channel.send(json.dumps(reply))

        video_sender = pc.addTrack(H264PassthroughTrack(h264_q))
        # Prefer H.264 codec for hardware passthrough.
        with contextlib.suppress(Exception):
            from aiortc import RTCRtpSender

            caps = RTCRtpSender.getCapabilities("video")
            h264_codecs = [c for c in caps.codecs if c.mimeType.lower() == "video/h264"]
            if h264_codecs:
                for t in pc.getTransceivers():
                    if t.sender is video_sender:
                        t.setCodecPreferences(h264_codecs)
                        break

        # Forward RTCP PLI/FIR keyframe requests to the Swift VideoToolbox helper.
        with contextlib.suppress(Exception):
            orig_send_kf = video_sender._send_keyframe
            loop = asyncio.get_running_loop()

            def _wrapped_send_kf() -> None:
                orig_send_kf()
                loop.create_task(self._send_cmd({"cmd": "request_keyframe"}))

            video_sender._send_keyframe = _wrapped_send_kf

        if want_audio:
            pc.addTrack(SystemAudioTrack(audio_q))

        await self._ensure_helper_running()
        await self._configure_capture()
        await self._send_cmd({"cmd": "request_keyframe"})

        await pc.setRemoteDescription(RTCSessionDescription(sdp=sdp, type=sdp_type))
        answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)

        return {"sdp": pc.localDescription.sdp, "type": pc.localDescription.type}

    async def close_peer_connections(self, session_id: str | None = None) -> int:
        """Close active WebRTC peer connections (all, or matching a session_id)."""
        targets = [
            pc
            for pc in list(self._peer_connections)
            if session_id is None or self._pc_session_ids.get(pc) == session_id
        ]
        closed = 0
        for pc in targets:
            with contextlib.suppress(Exception):
                await pc.close()
                closed += 1
            self._peer_connections.discard(pc)
            self._pc_session_ids.pop(pc, None)
            cb = self._pc_cleanup_callbacks.pop(pc, None)
            if cb is not None:
                with contextlib.suppress(Exception):
                    cb()
        if session_id is None:
            self._h264_queues.clear()
            self._h264_wait_kf.clear()
            self._audio_queues.clear()
        if self.streaming_clients == 0:
            await self._schedule_idle_stop_if_empty()
        return closed

    async def shutdown(self) -> None:
        await self.close_peer_connections(None)
        self._jpeg_subscribers.clear()
        self._latest_jpeg = None
        await self.restore_environment()
        await self._stop_helper()

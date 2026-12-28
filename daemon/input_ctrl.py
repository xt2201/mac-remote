"""macOS input injection adapter (CoreGraphics + AppKit) with DryRun backend."""

from __future__ import annotations

import base64
import contextlib
import hashlib
import logging
import subprocess
import threading
import time
import unicodedata
from typing import Any, Protocol

from daemon.config import CLIPBOARD_RESTORE_DELAY_SEC
from daemon.trackpad_prefs import TrackpadProfile

logger = logging.getLogger("macremote.input")

VALID_GESTURES = frozenset(
    {
        "mission_control",
        "app_expose",
        "space_left",
        "space_right",
        "show_desktop",
        "launchpad",
        "lookup",
        "nav_back",
        "nav_forward",
        "zoom_in",
        "zoom_out",
    }
)

VALID_BUTTONS = frozenset({"left", "right", "middle"})

# macOS HID media keys (IOKit/ev_keymap NX_KEYTYPE_*)
MEDIA_KEYS: dict[str, int] = {
    "sound_up": 0,
    "sound_down": 1,
    "mute": 7,
    "play_pause": 16,
    "next": 17,
    "previous": 18,
}

# macOS virtual keycodes (ANSI US layout)
KEYCODES: dict[str, int] = {
    "a": 0,
    "s": 1,
    "d": 2,
    "f": 3,
    "h": 4,
    "g": 5,
    "z": 6,
    "x": 7,
    "c": 8,
    "v": 9,
    "b": 11,
    "q": 12,
    "w": 13,
    "e": 14,
    "r": 15,
    "y": 16,
    "t": 17,
    "1": 18,
    "2": 19,
    "3": 20,
    "4": 21,
    "6": 22,
    "5": 23,
    "=": 24,
    "plus": 24,
    "9": 25,
    "7": 26,
    "-": 27,
    "minus": 27,
    "8": 28,
    "0": 29,
    "]": 30,
    "o": 31,
    "u": 32,
    "[": 33,
    "i": 34,
    "p": 35,
    "return": 36,
    "enter": 36,
    "l": 37,
    "j": 38,
    "'": 39,
    "k": 40,
    ";": 41,
    "\\": 42,
    ",": 43,
    "/": 44,
    "n": 45,
    "m": 46,
    ".": 47,
    "tab": 48,
    "space": 49,
    "`": 50,
    "backspace": 51,
    "delete": 51,
    "esc": 53,
    "escape": 53,
    "forwarddelete": 117,
    "home": 115,
    "end": 119,
    "pageup": 116,
    "pagedown": 121,
    "left": 123,
    "right": 124,
    "down": 125,
    "up": 126,
    "f1": 122,
    "f2": 120,
    "f3": 99,
    "f4": 118,
    "f5": 96,
    "f6": 97,
    "f7": 98,
    "f8": 100,
    "f9": 101,
    "f10": 109,
    "f11": 103,
    "f12": 111,
}

# Shifted US ANSI symbols mapping to base key name in KEYCODES
_SHIFTED_SYMBOLS: dict[str, str] = {
    "!": "1",
    "@": "2",
    "#": "3",
    "$": "4",
    "%": "5",
    "^": "6",
    "&": "7",
    "*": "8",
    "(": "9",
    ")": "0",
    "_": "-",
    "+": "=",
    "{": "[",
    "}": "]",
    "|": "\\",
    ":": ";",
    '"': "'",
    "<": ",",
    ">": ".",
    "?": "/",
    "~": "`",
}

# Bitmask matching Quartz kCGEventFlagMask*
MOD_FLAG_MAP: dict[str, int] = {
    "shift": 1 << 17,
    "ctrl": 1 << 18,
    "control": 1 << 18,
    "opt": 1 << 19,
    "option": 1 << 19,
    "alt": 1 << 19,
    "cmd": 1 << 20,
    "command": 1 << 20,
    "meta": 1 << 20,
    "fn": 1 << 23,
}


def _sanitize_mods(mods: list[str] | None) -> list[str]:
    if not mods:
        return []
    return [
        m.strip().lower() for m in mods if isinstance(m, str) and m.strip().lower() in MOD_FLAG_MAP
    ]


class InputBackend(Protocol):
    def move_rel(self, dx: float, dy: float) -> None: ...
    def move_abs(self, nx: float, ny: float, display_id: int | None = None) -> None: ...
    def click(self, btn: str, count: int = 1, mods: list[str] | None = None) -> None: ...
    def mouse_down(self, btn: str, mods: list[str] | None = None) -> None: ...
    def mouse_up(self, btn: str, mods: list[str] | None = None) -> None: ...
    def scroll(self, dx: float, dy: float) -> None: ...
    def key(self, key: str, mods: list[str] | None = None) -> None: ...
    def media_key(self, name: str) -> None: ...
    def gesture(self, name: str, profile: TrackpadProfile | None = None) -> None: ...
    def type_text(
        self, value: str, enter: bool = False, *, direct: bool = False, backspaces: int = 0
    ) -> None: ...
    def type_unlock_secret(self, password: str) -> None: ...
    def get_cursor_normalized(
        self, display_id: int | None = None, *, prefer_virtual: bool = True
    ) -> dict[str, Any]: ...
    def get_cursor_shape(self) -> dict[str, Any] | None: ...
    def get_focus_info(self) -> dict[str, Any]: ...
    def release_all(self) -> None: ...


class DryRunInputBackend:
    """In-memory backend used when MACREMOTE_DRY_RUN=1 (no macOS side effects)."""

    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []
        self._held_buttons: set[str] = set()
        self.clipboard_snapshot: str | None = "preserved-item"
        self.clipboard_restored: bool = False
        self._cursor_nx: float = 0.5
        self._cursor_ny: float = 0.5

    def move_rel(self, dx: float, dy: float) -> None:
        self._cursor_nx = max(0.0, min(1.0, self._cursor_nx + dx / 1512.0))
        self._cursor_ny = max(0.0, min(1.0, self._cursor_ny + dy / 982.0))
        self.events.append({"t": "move", "dx": dx, "dy": dy})

    def move_abs(self, nx: float, ny: float, display_id: int | None = None) -> None:
        self._cursor_nx = max(0.0, min(1.0, nx))
        self._cursor_ny = max(0.0, min(1.0, ny))
        self.events.append({"t": "move_abs", "nx": nx, "ny": ny, "display_id": display_id})

    def click(self, btn: str, count: int = 1, mods: list[str] | None = None) -> None:
        self._held_buttons.discard(btn)
        ev: dict[str, Any] = {"t": "click", "btn": btn, "count": count}
        clean_mods = _sanitize_mods(mods)
        if clean_mods:
            ev["mods"] = clean_mods
        self.events.append(ev)

    def mouse_down(self, btn: str, mods: list[str] | None = None) -> None:
        self._held_buttons.add(btn)
        ev: dict[str, Any] = {"t": "down", "btn": btn}
        clean_mods = _sanitize_mods(mods)
        if clean_mods:
            ev["mods"] = clean_mods
        self.events.append(ev)

    def mouse_up(self, btn: str, mods: list[str] | None = None) -> None:
        self._held_buttons.discard(btn)
        ev: dict[str, Any] = {"t": "up", "btn": btn}
        clean_mods = _sanitize_mods(mods)
        if clean_mods:
            ev["mods"] = clean_mods
        self.events.append(ev)

    def scroll(self, dx: float, dy: float) -> None:
        self.events.append({"t": "scroll", "dx": dx, "dy": dy})

    def key(self, key: str, mods: list[str] | None = None) -> None:
        self.events.append({"t": "key", "key": key, "mods": list(mods or [])})

    def media_key(self, name: str) -> None:
        if name not in MEDIA_KEYS:
            raise ValueError(f"Unknown media key: {name}")
        self.events.append({"t": "media_key", "key": name})

    def gesture(self, name: str, profile: TrackpadProfile | None = None) -> None:
        self.events.append({"t": "gesture", "name": name})

    def type_text(
        self, value: str, enter: bool = False, *, direct: bool = False, backspaces: int = 0
    ) -> None:
        # Never store or log the actual text in logs; store length only in event record.
        normalized = unicodedata.normalize("NFC", value)
        bs_count = max(0, min(128, int(backspaces)))
        self.clipboard_restored = True
        self.events.append(
            {
                "t": "text",
                "length": len(normalized),
                "enter": enter,
                "direct": direct,
                "backspaces": bs_count,
            }
        )

    def type_unlock_secret(self, password: str) -> None:
        # Never retain password value.
        length = len(password)
        del password
        self.events.append({"t": "unlock", "length": length})

    def get_cursor_normalized(
        self, display_id: int | None = None, *, prefer_virtual: bool = True
    ) -> dict[str, Any]:
        _ = prefer_virtual
        return {
            "nx": round(self._cursor_nx, 4),
            "ny": round(self._cursor_ny, 4),
            "w": 1512,
            "h": 982,
            "display_id": display_id or 1,
        }

    def get_cursor_shape(self) -> dict[str, Any] | None:
        return {
            "id": "dry_arrow",
            "w": 18,
            "h": 18,
            "hot_x": 1,
            "hot_y": 1,
            "png_b64": "",
            "is_ibeam": False,
        }

    def get_focus_info(self) -> dict[str, Any]:
        return {"is_text": False, "secure": False, "role": "", "locked": False}

    def release_all(self) -> None:
        for btn in list(self._held_buttons):
            self.events.append({"t": "up", "btn": btn})
        self._held_buttons.clear()


class NativeInputBackend:
    """Real macOS input injection using Quartz CGEvent and AppKit NSPasteboard."""

    # Keep accumulating relative moves in floating point while remote input is active
    # so macOS WindowServer's async CGEventPost never drops or resets rapid swipes.
    _VIRTUAL_CURSOR_TTL_SEC = 0.18
    _virt_x: float = 0.0
    _virt_y: float = 0.0
    _virt_ts: float = 0.0

    def __init__(self) -> None:
        import AppKit
        import Quartz

        self._AppKit = AppKit
        self._Quartz = Quartz
        self._held_buttons: set[str] = set()
        self._type_lock = threading.RLock()
        self._paste_lock = threading.Lock()
        self._cursor_lock = threading.Lock()
        self._shape_cache: dict[str, dict[str, Any]] = {}
        self._last_shape_sig: bytes | None = None
        self._last_shape_id: str | None = None
        self._virt_x = 0.0
        self._virt_y = 0.0
        self._virt_ts = 0.0
        self._source = Quartz.CGEventSourceCreate(
            getattr(
                Quartz,
                "kCGEventSourceStatePrivate",
                Quartz.kCGEventSourceStateHIDSystemState,
            )
        )

    def _mouse_pos(self) -> tuple[float, float]:
        ev = self._Quartz.CGEventCreate(None)
        loc = self._Quartz.CGEventGetLocation(ev)
        return float(loc.x), float(loc.y)

    def _get_type_lock(self) -> threading.RLock:
        lock = getattr(self, "_type_lock", None)
        if lock is None:
            lock = threading.RLock()
            self._type_lock = lock
        return lock

    def _clear_event_flags(self, *events: Any) -> None:
        set_flags = getattr(self._Quartz, "CGEventSetFlags", None)
        if set_flags is None:
            return
        for ev in events:
            if ev is not None:
                set_flags(ev, 0)

    def _apply_event_flags(self, *events: Any, mods: list[str] | None = None) -> None:
        set_flags = getattr(self._Quartz, "CGEventSetFlags", None)
        if set_flags is None:
            return
        flags = 0
        for m in mods or []:
            if isinstance(m, str):
                flags |= MOD_FLAG_MAP.get(m.strip().lower(), 0)
        if flags:
            for ev in events:
                if ev is not None:
                    set_flags(ev, flags)
        else:
            self._clear_event_flags(*events)

    def _effective_mouse_pos(self) -> tuple[float, float]:
        lock = getattr(self, "_cursor_lock", None)
        if lock is not None:
            with lock:
                if (time.monotonic() - self._virt_ts) <= self._VIRTUAL_CURSOR_TTL_SEC:
                    return self._virt_x, self._virt_y
        elif (time.monotonic() - self._virt_ts) <= self._VIRTUAL_CURSOR_TTL_SEC:
            return self._virt_x, self._virt_y
        return self._mouse_pos()

    def _button_constants(self, btn: str) -> tuple[int, int, int]:
        Q = self._Quartz
        if btn == "right":
            return (
                Q.kCGMouseButtonRight,
                Q.kCGEventRightMouseDown,
                Q.kCGEventRightMouseUp,
            )
        if btn == "middle":
            return (
                Q.kCGMouseButtonCenter,
                Q.kCGEventOtherMouseDown,
                Q.kCGEventOtherMouseUp,
            )
        return (
            Q.kCGMouseButtonLeft,
            Q.kCGEventLeftMouseDown,
            Q.kCGEventLeftMouseUp,
        )

    def _drag_event_type(self) -> int | None:
        Q = self._Quartz
        if "left" in self._held_buttons:
            return Q.kCGEventLeftMouseDragged
        if "right" in self._held_buttons:
            return Q.kCGEventRightMouseDragged
        if "middle" in self._held_buttons:
            return Q.kCGEventOtherMouseDragged
        return None

    def _clamp_to_displays(self, x: float, y: float) -> tuple[float, float]:
        Q = self._Quartz
        err, ids, count = Q.CGGetActiveDisplayList(16, None, None)
        if err != 0 or not count:
            return x, y
        min_x = min_y = float("inf")
        max_x = max_y = float("-inf")
        for did in ids[:count]:
            b = Q.CGDisplayBounds(did)
            min_x = min(min_x, b.origin.x)
            min_y = min(min_y, b.origin.y)
            max_x = max(max_x, b.origin.x + b.size.width - 1)
            max_y = max(max_y, b.origin.y + b.size.height - 1)
        return max(min_x, min(max_x, x)), max(min_y, min(max_y, y))

    def move_rel(self, dx: float, dy: float) -> None:
        Q = self._Quartz
        with self._cursor_lock:
            now = time.monotonic()
            if (now - self._virt_ts) <= self._VIRTUAL_CURSOR_TTL_SEC:
                cx, cy = self._virt_x, self._virt_y
            else:
                cx, cy = self._mouse_pos()
            nx, ny = self._clamp_to_displays(cx + dx, cy + dy)
            self._virt_x, self._virt_y, self._virt_ts = nx, ny, now
        ev_type = self._drag_event_type() or Q.kCGEventMouseMoved
        btn = (
            Q.kCGMouseButtonLeft
            if "left" in self._held_buttons
            else Q.kCGMouseButtonRight
            if "right" in self._held_buttons
            else Q.kCGMouseButtonCenter
        )
        ev = Q.CGEventCreateMouseEvent(self._source, ev_type, (nx, ny), btn)
        if ev is not None:
            self._clear_event_flags(ev)
            Q.CGEventSetIntegerValueField(ev, Q.kCGMouseEventDeltaX, int(round(dx)))
            Q.CGEventSetIntegerValueField(ev, Q.kCGMouseEventDeltaY, int(round(dy)))
            Q.CGEventPost(Q.kCGHIDEventTap, ev)

    def move_abs(self, nx: float, ny: float, display_id: int | None = None) -> None:
        Q = self._Quartz
        nx = max(0.0, min(1.0, nx))
        ny = max(0.0, min(1.0, ny))
        target_id = display_id if display_id is not None else Q.CGMainDisplayID()
        bounds = Q.CGDisplayBounds(int(target_id))
        x = bounds.origin.x + nx * bounds.size.width
        y = bounds.origin.y + ny * bounds.size.height
        with self._cursor_lock:
            self._virt_x, self._virt_y, self._virt_ts = float(x), float(y), time.monotonic()
        ev_type = self._drag_event_type() or Q.kCGEventMouseMoved
        btn = Q.kCGMouseButtonLeft
        ev = Q.CGEventCreateMouseEvent(self._source, ev_type, (x, y), btn)
        if ev is not None:
            self._clear_event_flags(ev)
            Q.CGEventPost(Q.kCGHIDEventTap, ev)

    def click(self, btn: str, count: int = 1, mods: list[str] | None = None) -> None:
        Q = self._Quartz
        self._held_buttons.discard(btn)
        pos = self._effective_mouse_pos()
        button, down_type, up_type = self._button_constants(btn)
        click_state = max(1, min(3, int(count)))
        for state_i in range(1, click_state + 1):
            down = Q.CGEventCreateMouseEvent(self._source, down_type, pos, button)
            up = Q.CGEventCreateMouseEvent(self._source, up_type, pos, button)
            if down is not None and up is not None:
                self._apply_event_flags(down, up, mods=mods)
                Q.CGEventSetIntegerValueField(down, Q.kCGMouseEventClickState, state_i)
                Q.CGEventSetIntegerValueField(up, Q.kCGMouseEventClickState, state_i)
                Q.CGEventPost(Q.kCGHIDEventTap, down)
                Q.CGEventPost(Q.kCGHIDEventTap, up)

    def mouse_down(self, btn: str, mods: list[str] | None = None) -> None:
        Q = self._Quartz
        pos = self._effective_mouse_pos()
        button, down_type, _ = self._button_constants(btn)
        ev = Q.CGEventCreateMouseEvent(self._source, down_type, pos, button)
        if ev is not None:
            self._apply_event_flags(ev, mods=mods)
            Q.CGEventPost(Q.kCGHIDEventTap, ev)
            self._held_buttons.add(btn)

    def mouse_up(self, btn: str, mods: list[str] | None = None) -> None:
        Q = self._Quartz
        pos = self._effective_mouse_pos()
        button, _, up_type = self._button_constants(btn)
        ev = Q.CGEventCreateMouseEvent(self._source, up_type, pos, button)
        if ev is not None:
            self._apply_event_flags(ev, mods=mods)
            Q.CGEventPost(Q.kCGHIDEventTap, ev)
            self._held_buttons.discard(btn)

    def scroll(self, dx: float, dy: float) -> None:
        Q = self._Quartz
        ev = Q.CGEventCreateScrollWheelEvent(
            self._source,
            Q.kCGScrollEventUnitPixel,
            2,
            int(round(dy)),
            int(round(dx)),
        )
        if ev is not None:
            Q.CGEventPost(Q.kCGHIDEventTap, ev)

    def _text_event_tap(self) -> int:
        Q = self._Quartz
        hid_tap = getattr(Q, "kCGHIDEventTap", 0)
        if self._is_locked():
            return hid_tap
        return getattr(Q, "kCGAnnotatedSessionEventTap", hid_tap)

    def _post_keycode(self, keycode: int, flags: int = 0) -> None:
        Q = self._Quartz
        tap = getattr(self, "_active_text_tap", None)
        if tap is None:
            tap = Q.kCGHIDEventTap
        down = Q.CGEventCreateKeyboardEvent(self._source, keycode, True)
        up = Q.CGEventCreateKeyboardEvent(self._source, keycode, False)
        if down is not None and up is not None:
            # Always reset flags explicitly so a prior Cmd/Shift chord (e.g. Cmd+V paste)
            # cannot leak onto a subsequent plain key like Return.
            Q.CGEventSetFlags(down, flags)
            Q.CGEventSetFlags(up, flags)
            Q.CGEventPost(tap, down)
            Q.CGEventPost(tap, up)

    def key(self, key: str, mods: list[str] | None = None) -> None:
        k = key.strip().lower()
        flags = 0
        for m in mods or []:
            flags |= MOD_FLAG_MAP.get(m.strip().lower(), 0)
        keycode = KEYCODES.get(k)
        if keycode is None and len(key) != 1:
            raise ValueError(f"Unknown key: {key}")
        with self._get_type_lock():
            if keycode is None:
                self._post_unicode(key, flags)
                return
            self._post_keycode(keycode, flags)

    def media_key(self, name: str) -> None:
        key_id = MEDIA_KEYS.get(name.strip().lower())
        if key_id is None:
            raise ValueError(f"Unknown media key: {name}")
        Q = self._Quartz
        AppKit = self._AppKit
        for flags, state_byte in ((0xA00, 0xA), (0xB00, 0xB)):
            ev = AppKit.NSEvent.otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2_(
                AppKit.NSEventTypeSystemDefined,
                (0, 0),
                flags,
                0,
                0,
                None,
                8,
                (key_id << 16) | (state_byte << 8),
                -1,
            )
            if ev is not None:
                cgev = ev.CGEvent()
                if cgev is not None:
                    Q.CGEventPost(Q.kCGHIDEventTap, cgev)

    def _post_unicode(self, text: str, flags: int = 0) -> None:
        Q = self._Quartz
        hid_tap = getattr(Q, "kCGHIDEventTap", 0)
        tap = getattr(self, "_active_text_tap", None)
        if tap is None:
            tap = self._text_event_tap()
        # Group into chunks of <= 16 UTF-16 code units without splitting surrogate pairs,
        # and post via kCGAnnotatedSessionEventTap when unlocked so session IME taps
        # (e.g., mkey/EVKey) cannot intercept virtualKey=0 ('a') and corrupt text.
        chunks: list[tuple[str, int]] = []
        cur = ""
        cur_u16 = 0
        for ch in text:
            ch_u16 = len(ch.encode("utf-16-le")) // 2
            if cur and cur_u16 + ch_u16 > 16:
                chunks.append((cur, cur_u16))
                cur = ch
                cur_u16 = ch_u16
            else:
                cur += ch
                cur_u16 += ch_u16
        if cur:
            chunks.append((cur, cur_u16))

        for idx, (chunk, utf16_len) in enumerate(chunks):
            down = Q.CGEventCreateKeyboardEvent(self._source, 0, True)
            up = Q.CGEventCreateKeyboardEvent(self._source, 0, False)
            if down is None or up is None:
                continue
            Q.CGEventSetFlags(down, flags)
            Q.CGEventSetFlags(up, flags)
            Q.CGEventKeyboardSetUnicodeString(down, utf16_len, chunk)
            Q.CGEventKeyboardSetUnicodeString(up, utf16_len, chunk)
            Q.CGEventPost(tap, down)
            Q.CGEventPost(tap, up)
            if idx < len(chunks) - 1 and tap == hid_tap:
                time.sleep(0.005)

    def _symbolic_hotkey(
        self,
        name: str,
        profile: TrackpadProfile | None,
        default_keycode: int,
        default_flags: int,
    ) -> None:
        if profile and name in profile.symbolic_hotkeys:
            params = profile.symbolic_hotkeys[name].get("parameters")
            if isinstance(params, list) and len(params) >= 3:
                try:
                    kc = int(params[1])
                    fl = int(params[2])
                    if 0 <= kc < 200:
                        self._post_keycode(kc, fl)
                        return
                except (TypeError, ValueError):
                    pass
        self._post_keycode(default_keycode, default_flags)

    def _send_dock_notification(self, notif: str) -> bool:
        """Send native Dock notification (Mission Control, App Expose, Show Desktop)."""
        try:
            import ctypes

            cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
            as_lib = ctypes.CDLL(
                "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"
            )
            fn = getattr(as_lib, "CoreDockSendNotification", None)
            if fn is None:
                return False
            cf.CFStringCreateWithCString.argtypes = [
                ctypes.c_void_p,
                ctypes.c_char_p,
                ctypes.c_uint32,
            ]
            cf.CFStringCreateWithCString.restype = ctypes.c_void_p
            cf.CFRelease.argtypes = [ctypes.c_void_p]
            fn.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
            fn.restype = ctypes.c_int32
            cf_str = cf.CFStringCreateWithCString(None, notif.encode("utf-8"), 0x08000100)
            if not cf_str:
                return False
            try:
                fn(cf_str, None)
                return True
            finally:
                cf.CFRelease(cf_str)
        except Exception:
            return False

    def gesture(self, name: str, profile: TrackpadProfile | None = None) -> None:
        ctrl_fn = MOD_FLAG_MAP["ctrl"] | MOD_FLAG_MAP["fn"]
        if name == "mission_control":
            if not self._send_dock_notification("com.apple.expose.awake"):
                self._symbolic_hotkey("mission_control", profile, KEYCODES["up"], ctrl_fn)
        elif name == "app_expose":
            if not self._send_dock_notification("com.apple.expose.front.awake"):
                self._symbolic_hotkey("app_expose", profile, KEYCODES["down"], ctrl_fn)
        elif name == "space_left":
            self._symbolic_hotkey("space_left", profile, KEYCODES["left"], ctrl_fn)
        elif name == "space_right":
            self._symbolic_hotkey("space_right", profile, KEYCODES["right"], ctrl_fn)
        elif name == "show_desktop":
            if not self._send_dock_notification("com.apple.showdesktop.awake"):
                self._symbolic_hotkey("show_desktop", profile, KEYCODES["f11"], MOD_FLAG_MAP["fn"])
        elif name == "launchpad":
            # On macOS 26+, Launchpad is replaced by Apps (/System/Applications/Apps.app).
            major = profile.macos_major_version if profile else 0
            app = "Apps" if major >= 26 else "Launchpad"
            subprocess.Popen(["/usr/bin/open", "-a", app], shell=False)
        elif name == "lookup":
            self.key("d", ["cmd", "ctrl"])
        elif name == "nav_back":
            self.key("[", ["cmd"])
        elif name == "nav_forward":
            self.key("]", ["cmd"])
        elif name == "zoom_in":
            self.key("=", ["cmd"])
        elif name == "zoom_out":
            self.key("-", ["cmd"])
        else:
            raise ValueError(f"Unsupported gesture: {name}")

    def _snapshot_pasteboard(self) -> list[list[tuple[str, Any]]]:
        pb = self._AppKit.NSPasteboard.generalPasteboard()
        snapshot: list[list[tuple[str, Any]]] = []
        items = pb.pasteboardItems() or []
        for item in items:
            entries: list[tuple[str, Any]] = []
            for ptype in item.types() or []:
                data = item.dataForType_(ptype)
                if data is not None:
                    entries.append((str(ptype), bytes(data)))
            if entries:
                snapshot.append(entries)
        return snapshot

    def _restore_pasteboard(self, snapshot: list[list[tuple[str, Any]]]) -> None:
        pb = self._AppKit.NSPasteboard.generalPasteboard()
        pb.clearContents()
        if not snapshot:
            return
        NSData = self._AppKit.NSData
        NSPasteboardItem = self._AppKit.NSPasteboardItem
        new_items = []
        for entries in snapshot:
            item = NSPasteboardItem.alloc().init()
            for ptype, raw in entries:
                nsdata = NSData.dataWithBytes_length_(raw, len(raw))
                item.setData_forType_(nsdata, ptype)
            new_items.append(item)
        pb.writeObjects_(new_items)

    def _is_locked(self) -> bool:
        try:
            session = self._Quartz.CGSessionCopyCurrentDictionary()
            if session is None:
                return False
            raw = session.get("CGSSessionScreenIsLocked")
            return isinstance(raw, (bool, int)) and int(raw) == 1
        except Exception:
            return False

    def type_text(
        self, value: str, enter: bool = False, *, direct: bool = False, backspaces: int = 0
    ) -> None:
        normalized = unicodedata.normalize("NFC", value)
        bs_count = max(0, min(128, int(backspaces)))
        with self._get_type_lock():
            prev_tap = getattr(self, "_active_text_tap", None)
            self._active_text_tap = self._text_event_tap()
            try:
                for i in range(bs_count):
                    self._post_keycode(KEYCODES["backspace"])
                    if i < bs_count - 1:
                        time.sleep(0.008)
                if bs_count > 0 and (normalized or enter):
                    time.sleep(0.012)
                if not normalized:
                    if enter:
                        self.key("return")
                    return
                # macOS Lock Screen blocks NSPasteboard/Cmd+V paste; also prefer direct Unicode
                # events for short ASCII keystrokes so live typing never touches clipboard.
                use_direct = (
                    direct or self._is_locked() or (len(normalized) <= 6 and normalized.isascii())
                )
                if use_direct:
                    parts = normalized.split("\n")
                    for idx, part in enumerate(parts):
                        if part:
                            self._post_unicode(part)
                        if idx < len(parts) - 1:
                            self._post_keycode(KEYCODES["return"])
                    if enter:
                        time.sleep(0.02)
                        self._post_keycode(KEYCODES["return"])
                    return
                with self._paste_lock:
                    pb = self._AppKit.NSPasteboard.generalPasteboard()
                    snapshot = self._snapshot_pasteboard()
                    try:
                        pb.clearContents()
                        pb.setString_forType_(normalized, self._AppKit.NSPasteboardTypeString)
                        self.key("v", ["cmd"])
                        if enter:
                            time.sleep(0.03)
                            self.key("return")
                        time.sleep(CLIPBOARD_RESTORE_DELAY_SEC)
                    finally:
                        try:
                            self._restore_pasteboard(snapshot)
                        except Exception:
                            logger.warning("Failed to restore clipboard after text paste")
            finally:
                self._active_text_tap = prev_tap

    def _wake_display_for_unlock(self) -> bool:
        """Wake sleeping Mac display before typing into loginwindow. Returns True if it was asleep."""
        Q = self._Quartz
        was_asleep = False
        with contextlib.suppress(Exception):
            if hasattr(Q, "CGDisplayIsAsleep") and hasattr(Q, "CGMainDisplayID"):
                was_asleep = bool(Q.CGDisplayIsAsleep(Q.CGMainDisplayID()))
        with contextlib.suppress(Exception):
            subprocess.run(
                ["/usr/bin/caffeinate", "-u", "-t", "1"],
                check=False,
                timeout=2.5,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        if was_asleep:
            deadline = time.monotonic() + 1.5
            while time.monotonic() < deadline:
                try:
                    if not Q.CGDisplayIsAsleep(Q.CGMainDisplayID()):
                        break
                except Exception:
                    break
                time.sleep(0.08)
        return was_asleep

    def _post_hid_keycode(self, keycode: int, flags: int = 0) -> None:
        Q = self._Quartz
        hid_tap = getattr(Q, "kCGHIDEventTap", 0)
        down = Q.CGEventCreateKeyboardEvent(self._source, keycode, True)
        up = Q.CGEventCreateKeyboardEvent(self._source, keycode, False)
        if down is not None and up is not None:
            Q.CGEventSetFlags(down, flags)
            Q.CGEventSetFlags(up, flags)
            Q.CGEventPost(hid_tap, down)
            Q.CGEventPost(hid_tap, up)

    def type_unlock_secret(self, password: str) -> None:
        # Wake display & type real ANSI keycodes on kCGHIDEventTap so macOS loginwindow
        # accepts the password reliably (multi-char virtualKey=0 unicode chunks are often dropped).
        # Never touch clipboard or log password/length.
        Q = self._Quartz
        shift_mask = getattr(Q, "kCGEventFlagMaskShift", 1 << 17)
        key_delay = getattr(self, "_unlock_key_delay_sec", 0.018)
        settle_override = getattr(self, "_unlock_settle_sec", None)
        try:
            with self._get_type_lock():
                was_asleep = self._wake_display_for_unlock()
                if settle_override is not None:
                    settle = float(settle_override)
                else:
                    settle = 0.45 if was_asleep else 0.12
                if settle > 0:
                    time.sleep(settle)
                # Harmless Shift tap wakes the password input field if lock clock/screensaver is up.
                self._post_hid_keycode(56, 0)
                if settle > 0:
                    time.sleep(min(settle, 0.25))

                prev_tap = getattr(self, "_active_text_tap", None)
                self._active_text_tap = getattr(Q, "kCGHIDEventTap", 0)
                try:
                    for ch in password:
                        if ch in _SHIFTED_SYMBOLS:
                            kc = KEYCODES.get(_SHIFTED_SYMBOLS[ch])
                            if kc is not None:
                                self._post_hid_keycode(kc, shift_mask)
                        elif "A" <= ch <= "Z":
                            kc = KEYCODES.get(ch.lower())
                            if kc is not None:
                                self._post_hid_keycode(kc, shift_mask)
                        elif ch in KEYCODES:
                            self._post_hid_keycode(KEYCODES[ch], 0)
                        else:
                            self._post_unicode(ch, 0)
                        if key_delay > 0:
                            time.sleep(key_delay)
                    if key_delay > 0:
                        time.sleep(0.06)
                    self._post_hid_keycode(KEYCODES["return"], 0)
                finally:
                    self._active_text_tap = prev_tap
        finally:
            del password

    def get_cursor_normalized(
        self, display_id: int | None = None, *, prefer_virtual: bool = True
    ) -> dict[str, Any]:
        Q = self._Quartz
        cx, cy = self._effective_mouse_pos() if prefer_virtual else self._mouse_pos()
        target_id = int(display_id) if display_id is not None else int(Q.CGMainDisplayID())
        err, ids, count = Q.CGGetActiveDisplayList(16, None, None)
        if err == 0 and count:
            active = {int(did) for did in ids[:count]}
            if target_id not in active:
                target_id = int(Q.CGMainDisplayID())
        bounds = Q.CGDisplayBounds(target_id)
        w = max(1.0, float(bounds.size.width))
        h = max(1.0, float(bounds.size.height))
        nx = max(0.0, min(1.0, (cx - float(bounds.origin.x)) / w))
        ny = max(0.0, min(1.0, (cy - float(bounds.origin.y)) / h))
        return {
            "nx": round(nx, 4),
            "ny": round(ny, 4),
            "w": int(round(w)),
            "h": int(round(h)),
            "display_id": target_id,
        }

    def get_cursor_shape(self) -> dict[str, Any] | None:
        """Read current macOS cursor image & hotspot (cached by TIFF hash)."""
        try:
            AppKit = self._AppKit
            cur = AppKit.NSCursor.currentSystemCursor()
            if cur is None:
                return None
            img = cur.image()
            if img is None:
                return None
            tiff = img.TIFFRepresentation()
            if tiff is None:
                return None
            tiff_bytes = bytes(tiff)
            if not tiff_bytes:
                return None
            shape_id = hashlib.sha1(tiff_bytes).hexdigest()[:12]
            ibeam_hashes = getattr(self, "_ibeam_hashes", None)
            if not ibeam_hashes:
                ibeam_hashes = set()
                with contextlib.suppress(Exception):
                    ns_app = AppKit.NSApplication.sharedApplication()
                    if hasattr(ns_app, "setActivationPolicy_"):
                        ns_app.setActivationPolicy_(
                            getattr(AppKit, "NSApplicationActivationPolicyProhibited", 2)
                        )
                for getter_name in ("IBeamCursor", "IBeamCursorForVerticalLayout"):
                    getter = getattr(AppKit.NSCursor, getter_name, None)
                    if getter is None:
                        continue
                    try:
                        c = getter()
                        ci = c.image() if c is not None else None
                        ct = ci.TIFFRepresentation() if ci is not None else None
                        if ct is not None:
                            ibeam_hashes.add(hashlib.sha1(bytes(ct)).hexdigest()[:12])
                    except Exception:
                        pass
                if ibeam_hashes:
                    self._ibeam_hashes = ibeam_hashes
            is_ibeam = shape_id in ibeam_hashes
            hot = cur.hotSpot()
            size = img.size()
            pt_w = max(1, int(round(float(size.width))))
            pt_h = max(1, int(round(float(size.height))))
            hot_x = round(float(hot.x), 1)
            hot_y = round(float(hot.y), 1)
            cache_key = f"{shape_id}:{pt_w}x{pt_h}:{hot_x},{hot_y}"
            cached = self._shape_cache.get(cache_key)
            if cached is not None:
                return cached
            rep = AppKit.NSBitmapImageRep.imageRepWithData_(tiff)
            if rep is None:
                return None
            png_data = rep.representationUsingType_properties_(
                AppKit.NSBitmapImageFileTypePNG, None
            )
            if png_data is None:
                return None
            png_b64 = base64.b64encode(bytes(png_data)).decode("ascii")
            # Guard against abnormally huge custom cursors
            if len(png_b64) > 128_000:
                return None
            entry: dict[str, Any] = {
                "id": cache_key,
                "w": pt_w,
                "h": pt_h,
                "hot_x": hot_x,
                "hot_y": hot_y,
                "png_b64": png_b64,
                "is_ibeam": is_ibeam,
            }
            if len(self._shape_cache) > 64:
                self._shape_cache.clear()
            self._shape_cache[cache_key] = entry
            return entry
        except Exception:
            return None

    def get_focus_info(self) -> dict[str, Any]:
        """Inspect macOS focused UI element via Accessibility API (and lock-screen state)."""
        if self._is_locked():
            return {
                "is_text": True,
                "secure": True,
                "role": "AXSecureTextField",
                "locked": True,
            }
        try:
            import ApplicationServices as AS

            sys_el = AS.AXUIElementCreateSystemWide()
            err, el = AS.AXUIElementCopyAttributeValue(sys_el, "AXFocusedUIElement", None)
            if err != 0 or el is None:
                return {"is_text": False, "secure": False, "role": "", "locked": False}

            e_role, role = AS.AXUIElementCopyAttributeValue(el, "AXRole", None)
            e_sub, subrole = AS.AXUIElementCopyAttributeValue(el, "AXSubrole", None)
            e_ed, editable = AS.AXUIElementCopyAttributeValue(el, "AXEditable", None)
            role_s = str(role) if e_role == 0 and role is not None else ""
            sub_s = str(subrole) if e_sub == 0 and subrole is not None else ""
            is_editable = bool(editable) if e_ed == 0 and editable is not None else False
            secure = sub_s == "AXSecureTextField" or role_s == "AXSecureTextField"
            text_roles = {
                "AXTextField",
                "AXTextArea",
                "AXComboBox",
                "AXSearchField",
            }
            is_text = secure or role_s in text_roles or is_editable
            return {
                "is_text": bool(is_text),
                "secure": bool(secure),
                "role": role_s,
                "locked": False,
            }
        except Exception:
            return {"is_text": False, "secure": False, "role": "", "locked": False}

    def release_all(self) -> None:
        for btn in list(self._held_buttons):
            try:
                self.mouse_up(btn)
            except Exception:
                logger.warning("Failed to release mouse button %s", btn)


class InputController:
    """High-level input controller wrapping either Native or DryRun backend."""

    def __init__(self, *, dry_run: bool = False) -> None:
        self.dry_run = dry_run
        self.backend: InputBackend = DryRunInputBackend() if dry_run else NativeInputBackend()

    def move_rel(self, dx: float, dy: float) -> None:
        self.backend.move_rel(float(dx), float(dy))

    def move_abs(self, nx: float, ny: float, display_id: int | None = None) -> None:
        self.backend.move_abs(float(nx), float(ny), display_id)

    def click(self, btn: str = "left", count: int = 1, mods: list[str] | None = None) -> None:
        if btn not in VALID_BUTTONS:
            raise ValueError(f"Invalid button: {btn}")
        self.backend.click(btn, int(count), mods=mods)

    def mouse_down(self, btn: str = "left", mods: list[str] | None = None) -> None:
        if btn not in VALID_BUTTONS:
            raise ValueError(f"Invalid button: {btn}")
        self.backend.mouse_down(btn, mods=mods)

    def mouse_up(self, btn: str = "left", mods: list[str] | None = None) -> None:
        if btn not in VALID_BUTTONS:
            raise ValueError(f"Invalid button: {btn}")
        self.backend.mouse_up(btn, mods=mods)

    def scroll(self, dx: float, dy: float) -> None:
        self.backend.scroll(float(dx), float(dy))

    def key(self, key: str, mods: list[str] | None = None) -> None:
        self.backend.key(key, mods)

    def media_key(self, name: str) -> None:
        self.backend.media_key(name)

    def gesture(self, name: str, profile: TrackpadProfile | None = None) -> None:
        if name not in VALID_GESTURES:
            raise ValueError(f"Invalid gesture: {name}")
        self.backend.gesture(name, profile)

    def type_text(
        self, value: str, enter: bool = False, *, direct: bool = False, backspaces: int = 0
    ) -> None:
        self.backend.type_text(
            value, bool(enter), direct=bool(direct), backspaces=max(0, int(backspaces))
        )

    def type_unlock_secret(self, password: str) -> None:
        self.backend.type_unlock_secret(password)

    def get_cursor_normalized(
        self, display_id: int | None = None, *, prefer_virtual: bool = True
    ) -> dict[str, Any]:
        return self.backend.get_cursor_normalized(display_id, prefer_virtual=prefer_virtual)

    def get_cursor_shape(self) -> dict[str, Any] | None:
        return self.backend.get_cursor_shape()

    def get_focus_info(self) -> dict[str, Any]:
        return self.backend.get_focus_info()

    def release_all(self) -> None:
        self.backend.release_all()

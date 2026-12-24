"""Read macOS Trackpad, Dock, and SymbolicHotkeys preferences."""

from __future__ import annotations

import platform
import plistlib
import subprocess
from dataclasses import asdict, dataclass, field
from typing import Any

# Symbolic hotkey IDs per macOS defaults
SYMBOLIC_HOTKEY_MAP = {
    32: "mission_control",
    33: "app_expose",
    36: "show_desktop",
    79: "space_left",
    81: "space_right",
}


@dataclass
class TrackpadProfile:
    natural_scroll: bool = True
    tap_to_click: bool = True
    two_finger_right_click: bool = True
    momentum_scroll: bool = True
    three_finger_drag: bool = False
    three_finger_horiz_swipe: int = 2
    three_finger_vert_swipe: int = 2
    three_finger_tap: int = 2
    four_finger_horiz_swipe: int = 2
    four_finger_vert_swipe: int = 2
    four_finger_pinch: int = 2
    five_finger_pinch: int = 2
    show_mission_control_gesture: bool = True
    show_app_expose_gesture: bool = True
    show_desktop_gesture: bool = True
    show_launchpad_gesture: bool = True
    macos_major_version: int = 0
    launchpad_label: str = "Launchpad"
    # Derived effective mapping matching macOS behavior
    gesture_finger_count: int = 3
    gesture_map: dict[str, str] = field(default_factory=dict)
    symbolic_hotkeys: dict[str, dict[str, Any]] = field(default_factory=dict)
    source: str = "defaults"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _read_defaults_plist(domain: str, key: str | None = None) -> Any:
    """Run `defaults export <domain> -` (or read key) and parse XML plist safely."""
    try:
        if key is None:
            proc = subprocess.run(
                ["/usr/bin/defaults", "export", domain, "-"],
                capture_output=True,
                timeout=3.0,
                check=False,
            )
            if proc.returncode != 0 or not proc.stdout:
                return None
            return plistlib.loads(proc.stdout)
        proc = subprocess.run(
            ["/usr/bin/defaults", "read", domain, key],
            capture_output=True,
            text=True,
            timeout=3.0,
            check=False,
        )
        if proc.returncode != 0:
            return None
        return proc.stdout.strip()
    except (OSError, subprocess.SubprocessError, plistlib.InvalidFileException):
        return None


def _as_bool(val: Any, default: bool) -> bool:
    if val is None:
        return default
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return val != 0
    s = str(val).strip().lower()
    if s in {"1", "true", "yes"}:
        return True
    if s in {"0", "false", "no"}:
        return False
    return default


def _as_int(val: Any, default: int) -> int:
    if val is None:
        return default
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


def _detect_macos_major() -> int:
    ver = platform.mac_ver()[0]
    if not ver:
        return 0
    try:
        return int(ver.split(".", 1)[0])
    except ValueError:
        return 0


def _extract_symbolic_hotkeys(raw: Any) -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    if not isinstance(raw, dict):
        return result
    hotkeys = raw.get("AppleSymbolicHotKeys")
    if not isinstance(hotkeys, dict):
        return result
    for hk_id, name in SYMBOLIC_HOTKEY_MAP.items():
        entry = hotkeys.get(str(hk_id))
        if not isinstance(entry, dict):
            continue
        enabled = _as_bool(entry.get("enabled"), True)
        params = None
        value = entry.get("value")
        if isinstance(value, dict) and isinstance(value.get("parameters"), list):
            params = value["parameters"]
        result[name] = {"id": hk_id, "enabled": enabled, "parameters": params}
    return result


def build_gesture_map(profile: TrackpadProfile) -> dict[str, str]:
    """Compute effective PWA multi-touch gesture bindings from macOS settings."""
    if profile.three_finger_drag:
        # macOS rule: 3 fingers drag; 4 fingers take over Spaces / Mission Control / App Expose.
        profile.gesture_finger_count = 4
        mapping = {
            "3_drag": "drag",
            "3_tap": "lookup" if profile.three_finger_tap != 0 else "none",
            "4_swipe_left": "space_right" if profile.four_finger_horiz_swipe != 0 else "none",
            "4_swipe_right": "space_left" if profile.four_finger_horiz_swipe != 0 else "none",
            "4_swipe_up": "mission_control"
            if (profile.four_finger_vert_swipe != 0 and profile.show_mission_control_gesture)
            else "none",
            "4_swipe_down": "app_expose"
            if (profile.four_finger_vert_swipe != 0 and profile.show_app_expose_gesture)
            else "none",
            "4_pinch": "launchpad"
            if (profile.four_finger_pinch != 0 and profile.show_launchpad_gesture)
            else "none",
            "4_spread": "show_desktop"
            if (profile.four_finger_pinch != 0 and profile.show_desktop_gesture)
            else "none",
        }
    else:
        profile.gesture_finger_count = 3
        mapping = {
            "3_drag": "none",
            "3_tap": "lookup" if profile.three_finger_tap != 0 else "none",
            "3_swipe_left": "space_right" if profile.three_finger_horiz_swipe != 0 else "none",
            "3_swipe_right": "space_left" if profile.three_finger_horiz_swipe != 0 else "none",
            "3_swipe_up": "mission_control"
            if (profile.three_finger_vert_swipe != 0 and profile.show_mission_control_gesture)
            else "none",
            "3_swipe_down": "app_expose"
            if (profile.three_finger_vert_swipe != 0 and profile.show_app_expose_gesture)
            else "none",
            "4_swipe_left": "space_right" if profile.four_finger_horiz_swipe != 0 else "none",
            "4_swipe_right": "space_left" if profile.four_finger_horiz_swipe != 0 else "none",
            "4_swipe_up": "mission_control" if profile.four_finger_vert_swipe != 0 else "none",
            "4_swipe_down": "app_expose" if profile.four_finger_vert_swipe != 0 else "none",
            "4_pinch": "launchpad"
            if (profile.four_finger_pinch != 0 and profile.show_launchpad_gesture)
            else "none",
            "4_spread": "show_desktop"
            if (profile.four_finger_pinch != 0 and profile.show_desktop_gesture)
            else "none",
        }
    profile.gesture_map = mapping
    return mapping


def read_trackpad_profile(*, dry_run: bool = False) -> TrackpadProfile:
    """Read live macOS trackpad preferences (or safe defaults in dry-run)."""
    major = _detect_macos_major()
    launchpad_label = "Apps" if major >= 26 else "Launchpad"

    if dry_run:
        profile = TrackpadProfile(
            macos_major_version=major or 15,
            launchpad_label=launchpad_label,
            source="dry_run_defaults",
        )
        build_gesture_map(profile)
        return profile

    global_plist = _read_defaults_plist("NSGlobalDomain") or {}
    apple_tp = _read_defaults_plist("com.apple.AppleMultitouchTrackpad") or {}
    bt_tp = _read_defaults_plist("com.apple.driver.AppleBluetoothMultitouch.trackpad") or {}
    dock = _read_defaults_plist("com.apple.dock") or {}
    hotkeys_raw = _read_defaults_plist("com.apple.symbolichotkeys") or {}

    def tp_val(key: str, default: Any) -> Any:
        if key in apple_tp:
            return apple_tp[key]
        if key in bt_tp:
            return bt_tp[key]
        return default

    profile = TrackpadProfile(
        natural_scroll=_as_bool(global_plist.get("com.apple.swipescrolldirection"), True),
        tap_to_click=_as_bool(tp_val("Clicking", 1), True),
        two_finger_right_click=_as_bool(tp_val("TrackpadRightClick", 1), True),
        momentum_scroll=_as_bool(tp_val("TrackpadMomentumScroll", 1), True),
        three_finger_drag=_as_bool(tp_val("TrackpadThreeFingerDrag", 0), False),
        three_finger_horiz_swipe=_as_int(tp_val("TrackpadThreeFingerHorizSwipeGesture", 2), 2),
        three_finger_vert_swipe=_as_int(tp_val("TrackpadThreeFingerVertSwipeGesture", 2), 2),
        three_finger_tap=_as_int(tp_val("TrackpadThreeFingerTapGesture", 2), 2),
        four_finger_horiz_swipe=_as_int(tp_val("TrackpadFourFingerHorizSwipeGesture", 2), 2),
        four_finger_vert_swipe=_as_int(tp_val("TrackpadFourFingerVertSwipeGesture", 2), 2),
        four_finger_pinch=_as_int(tp_val("TrackpadFourFingerPinchGesture", 2), 2),
        five_finger_pinch=_as_int(tp_val("TrackpadFiveFingerPinchGesture", 2), 2),
        show_mission_control_gesture=_as_bool(dock.get("showMissionControlGestureEnabled"), True),
        show_app_expose_gesture=_as_bool(dock.get("showAppExposeGestureEnabled"), True),
        show_desktop_gesture=_as_bool(dock.get("showDesktopGestureEnabled"), True),
        show_launchpad_gesture=_as_bool(dock.get("showLaunchpadGestureEnabled"), True),
        macos_major_version=major,
        launchpad_label=launchpad_label,
        symbolic_hotkeys=_extract_symbolic_hotkeys(hotkeys_raw),
        source="macos_defaults",
    )
    build_gesture_map(profile)
    return profile

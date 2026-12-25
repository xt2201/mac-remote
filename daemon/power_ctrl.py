"""Power management, battery, Wake-on-LAN MAC info, and macOS permission checks."""

from __future__ import annotations

import contextlib
import logging
import re
import subprocess
from typing import Any

logger = logging.getLogger("macremote.power")

VALID_POWER_ACTIONS = frozenset(
    {
        "lock",
        "sleep",
        "display_sleep",
        "keep_awake_on",
        "keep_awake_off",
    }
)

_BATTERY_PCT_RE = re.compile(r"(\d{1,3})%")
_MAC_ADDR_RE = re.compile(r"Ethernet Address:\s*([0-9a-fA-F:]{17})")


def parse_screen_locked(session_dict: Any) -> bool:
    """Return True ONLY when macOS session dict explicitly confirms screen is locked.

    Fail closed on None, missing keys, non-bool/int values, or errors so Unlock
    never types a password into an unlocked foreground app.
    """
    if not isinstance(session_dict, dict):
        # PyObjC NSDictionary proxies implement Mapping/get but may not subclass dict.
        getter = getattr(session_dict, "get", None)
        if not callable(getter):
            return False
        raw = getter("CGSSessionScreenIsLocked")
    else:
        raw = session_dict.get("CGSSessionScreenIsLocked")
    return isinstance(raw, (bool, int)) and int(raw) == 1


def is_screen_locked(*, dry_run: bool = False) -> bool:
    """Query macOS Quartz session state; fail closed (False) on any uncertainty."""
    if dry_run:
        return False
    try:
        import Quartz

        session = Quartz.CGSessionCopyCurrentDictionary()
        return parse_screen_locked(session)
    except Exception:
        return False


def check_accessibility_permission(*, dry_run: bool = False) -> bool:
    if dry_run:
        return True
    try:
        import ApplicationServices

        return bool(ApplicationServices.AXIsProcessTrusted())
    except Exception:
        return False


def check_screen_recording_permission(*, dry_run: bool = False) -> bool:
    if dry_run:
        return True
    try:
        import Quartz

        if hasattr(Quartz, "CGPreflightScreenCaptureAccess"):
            return bool(Quartz.CGPreflightScreenCaptureAccess())
        return False
    except Exception:
        return False


def parse_battery_output(text: str) -> dict[str, Any]:
    pct_match = _BATTERY_PCT_RE.search(text)
    percent = int(pct_match.group(1)) if pct_match else None
    lower = text.lower()
    charging = "charging" in lower and "not charging" not in lower and "discharging" not in lower
    ac_attached = "ac power" in lower or "ac attached" in lower
    return {
        "percent": percent,
        "charging": charging,
        "ac_power": ac_attached,
    }


def read_battery_info(*, dry_run: bool = False) -> dict[str, Any]:
    if dry_run:
        return {"percent": 84, "charging": True, "ac_power": True}
    try:
        proc = subprocess.run(
            ["/usr/bin/pmset", "-g", "batt"],
            capture_output=True,
            text=True,
            timeout=2.0,
            check=False,
        )
        if proc.returncode != 0:
            return {"percent": None, "charging": False, "ac_power": False}
        return parse_battery_output(proc.stdout)
    except (OSError, subprocess.SubprocessError):
        return {"percent": None, "charging": False, "ac_power": False}


def read_primary_mac_address(*, dry_run: bool = False) -> str | None:
    if dry_run:
        return "aa:bb:cc:dd:ee:ff"
    try:
        proc = subprocess.run(
            ["/usr/sbin/networksetup", "-listallhardwareports"],
            capture_output=True,
            text=True,
            timeout=3.0,
            check=False,
        )
        if proc.returncode != 0:
            return None
        # Prefer Wi-Fi (en0) or Ethernet if present.
        blocks = proc.stdout.split("\n\n")
        fallback: str | None = None
        for block in blocks:
            m = _MAC_ADDR_RE.search(block)
            if not m:
                continue
            addr = m.group(1).lower()
            if "wi-fi" in block.lower() or "device: en0" in block.lower():
                return addr
            if fallback is None:
                fallback = addr
        return fallback
    except (OSError, subprocess.SubprocessError):
        return None


class PowerController:
    """Handles Mac power actions and caffeinate keep-awake process."""

    def __init__(self, *, dry_run: bool = False) -> None:
        self.dry_run = dry_run
        self._caffeinate_proc: subprocess.Popen[bytes] | None = None
        self._dry_keep_awake = False
        self.history: list[str] = []

    @property
    def keep_awake(self) -> bool:
        if self.dry_run:
            return self._dry_keep_awake
        if self._caffeinate_proc is None:
            return False
        if self._caffeinate_proc.poll() is not None:
            self._caffeinate_proc = None
            return False
        return True

    def execute(self, action: str) -> dict[str, Any]:
        if action not in VALID_POWER_ACTIONS:
            raise ValueError(f"Unsupported power action: {action}")

        self.history.append(action)
        if self.dry_run:
            if action == "keep_awake_on":
                self._dry_keep_awake = True
            elif action == "keep_awake_off":
                self._dry_keep_awake = False
            return {"ok": True, "action": action, "keep_awake": self.keep_awake, "dry_run": True}

        if action == "keep_awake_on":
            if not self.keep_awake:
                self._caffeinate_proc = subprocess.Popen(
                    ["/usr/bin/caffeinate", "-d", "-i", "-m"],
                    shell=False,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
        elif action == "keep_awake_off":
            self.stop_keep_awake()
        elif action == "lock":
            locked_ok = False
            try:
                import ctypes

                login_lib = ctypes.CDLL("/System/Library/PrivateFrameworks/login.framework/login")
                lock_fn = getattr(login_lib, "SACLockScreenImmediate", None)
                if lock_fn is not None:
                    lock_fn.restype = ctypes.c_int32
                    locked_ok = int(lock_fn()) == 0
            except Exception:
                locked_ok = False
            if not locked_ok:
                subprocess.Popen(
                    [
                        "/usr/bin/osascript",
                        "-e",
                        'tell application "System Events" to keystroke "q" using {command down, control down}',
                    ],
                    shell=False,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
        elif action == "display_sleep":
            subprocess.Popen(
                ["/usr/bin/pmset", "displaysleepnow"],
                shell=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        elif action == "sleep":
            subprocess.Popen(
                ["/usr/bin/pmset", "sleepnow"],
                shell=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )

        logger.info("Power action executed: %s", action)
        return {"ok": True, "action": action, "keep_awake": self.keep_awake}

    def stop_keep_awake(self) -> None:
        if self.dry_run:
            self._dry_keep_awake = False
            return
        if self._caffeinate_proc is not None:
            try:
                self._caffeinate_proc.terminate()
                self._caffeinate_proc.wait(timeout=2.0)
            except (OSError, subprocess.SubprocessError):
                with contextlib.suppress(OSError):
                    self._caffeinate_proc.kill()
            finally:
                self._caffeinate_proc = None

    def shutdown(self) -> None:
        self.stop_keep_awake()

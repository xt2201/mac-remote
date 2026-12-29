"""Centralized configuration and constants for MacRemote."""

from __future__ import annotations

import ipaddress
import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parent.parent
DAEMON_DIR = REPO_ROOT / "daemon"
WEB_DIR = REPO_ROOT / "web"
BUILD_DIR = REPO_ROOT / "build"
ENV_FILE = DAEMON_DIR / ".env"
SHORTCUTS_FILE = DAEMON_DIR / "shortcuts.json"
VERSION_FILE = REPO_ROOT / "VERSION"
HELPER_BINARY = BUILD_DIR / "macremote-capture"
LOG_DIR = Path.home() / "Library" / "Logs" / "MacRemote"

PROTOCOL_VERSION = 1

# Timeouts & limits
WS_AUTH_TIMEOUT_SEC = 3.0
WS_MAX_MESSAGE_BYTES = 65_536
CLIPBOARD_RESTORE_DELAY_SEC = 0.15
CAPTURE_IDLE_SHUTDOWN_SEC = 2.0

# Rate limits
AUTH_RATE_LIMIT_MAX = 10
AUTH_RATE_LIMIT_WINDOW_SEC = 60.0
PIN_RATE_LIMIT_MAX = 5
PIN_RATE_LIMIT_WINDOW_SEC = 300.0
UNLOCK_RATE_LIMIT_MAX = 5
UNLOCK_RATE_LIMIT_WINDOW_SEC = 60.0

# Stream quality presets (H.264 scale & separate JPEG fallback scale for low latency)
QUALITY_PRESETS: dict[str, dict[str, int | float]] = {
    "auto": {
        "fps": 30,
        "bitrate": 3_000_000,
        "scale": 0.75,
        "jpeg_scale": 0.55,
        "jpeg_quality": 48,
        "jpeg_fps": 12,
    },
    "sharp": {
        "fps": 24,
        "bitrate": 5_000_000,
        "scale": 1.0,
        "jpeg_scale": 0.8,
        "jpeg_quality": 70,
        "jpeg_fps": 6,
    },
    "smooth": {
        "fps": 30,
        "bitrate": 3_500_000,
        "scale": 0.65,
        "jpeg_scale": 0.5,
        "jpeg_quality": 42,
        "jpeg_fps": 15,
    },
    "low": {
        "fps": 15,
        "bitrate": 1_000_000,
        "scale": 0.5,
        "jpeg_scale": 0.42,
        "jpeg_quality": 38,
        "jpeg_fps": 8,
    },
}

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765


def read_version() -> str:
    """Return SemVer string from VERSION file."""
    try:
        v = VERSION_FILE.read_text(encoding="utf-8").strip()
        return v or "0.0.0"
    except OSError:
        return "0.0.0"


def _is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def read_pin_hash_from_env(env_path: Path) -> str:
    """Read MAC_REMOTE_PIN_HASH from a .env file without mutating os.environ."""
    try:
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() == "MAC_REMOTE_PIN_HASH":
                return v.strip()
    except OSError:
        pass
    return ""


def save_pin_hash_to_env(env_path: Path, pin_hash: str) -> None:
    """Persist or clear MAC_REMOTE_PIN_HASH in a .env file while preserving mode 600."""
    _set_env_value(env_path, "MAC_REMOTE_PIN_HASH", pin_hash)


def save_token_to_env(env_path: Path, token: str) -> None:
    """Persist a rotated MAC_REMOTE_TOKEN in a .env file while preserving mode 600."""
    if not token:
        raise ValueError("Token must not be empty")
    _set_env_value(env_path, "MAC_REMOTE_TOKEN", token)


def save_auto_privacy_to_env(
    env_path: Path,
    *,
    auto_privacy: bool | None = None,
    auto_mute: bool | None = None,
) -> None:
    """Persist auto-privacy flags in a .env file while preserving mode 600."""
    if auto_privacy is not None:
        _set_env_value(env_path, "MAC_REMOTE_AUTO_PRIVACY", "1" if auto_privacy else "0")
    if auto_mute is not None:
        _set_env_value(env_path, "MAC_REMOTE_AUTO_MUTE", "1" if auto_mute else "0")


def _set_env_value(env_path: Path, key: str, value: str) -> None:
    env_path.parent.mkdir(parents=True, exist_ok=True)
    prefix = f"{key}="
    lines: list[str] = []
    if env_path.exists():
        lines = [
            line
            for line in env_path.read_text(encoding="utf-8").splitlines()
            if not line.strip().startswith(prefix)
        ]
    if value:
        lines.append(f"{key}={value}")
    tmp_path = env_path.with_suffix(".env.tmp")
    tmp_path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
    os.chmod(tmp_path, 0o600)
    tmp_path.replace(env_path)


@dataclass(frozen=True)
class Settings:
    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT
    token: str = ""
    pin_hash: str = ""
    dry_run: bool = False
    allowed_origins: tuple[str, ...] = ()
    enable_unlock: bool = False
    enable_privacy_dim: bool = True
    enable_keep_quiet: bool = True
    enable_audio: bool = True
    enable_watch: bool = False
    auto_privacy: bool = False
    auto_mute: bool = False
    helper_path: Path = HELPER_BINARY
    shortcuts_path: Path = SHORTCUTS_FILE
    env_path: Path = ENV_FILE
    version: str = field(default_factory=read_version)
    protocol: int = PROTOCOL_VERSION

    def validate(self) -> None:
        if not _is_loopback(self.host):
            raise ValueError(
                f"Refusing to bind non-loopback host {self.host!r}; "
                "MacRemote must bind 127.0.0.1 and use `tailscale serve`."
            )
        if not (1 <= self.port <= 65535):
            raise ValueError(f"Invalid port: {self.port}")


def load_settings(*, load_env_file: bool = True) -> Settings:
    """Load Settings from environment (and daemon/.env if present)."""
    if load_env_file and ENV_FILE.exists():
        load_dotenv(ENV_FILE, override=False)

    raw_origins = os.getenv("ALLOWED_ORIGINS", "")
    origins = tuple(o.strip().rstrip("/") for o in raw_origins.split(",") if o.strip())

    helper_override = os.getenv("MACREMOTE_HELPER_PATH", "")
    shortcuts_override = os.getenv("MACREMOTE_SHORTCUTS_PATH", "")

    settings = Settings(
        host=os.getenv("HOST", DEFAULT_HOST).strip() or DEFAULT_HOST,
        port=int(os.getenv("PORT", str(DEFAULT_PORT))),
        token=os.getenv("MAC_REMOTE_TOKEN", "").strip(),
        pin_hash=os.getenv("MAC_REMOTE_PIN_HASH", "").strip(),
        dry_run=_parse_bool(os.getenv("MACREMOTE_DRY_RUN"), default=False),
        allowed_origins=origins,
        enable_unlock=_parse_bool(os.getenv("ENABLE_UNLOCK"), default=False),
        enable_privacy_dim=_parse_bool(os.getenv("ENABLE_PRIVACY_DIM"), default=True),
        enable_keep_quiet=_parse_bool(os.getenv("ENABLE_KEEP_QUIET"), default=True),
        enable_audio=_parse_bool(os.getenv("ENABLE_AUDIO"), default=True),
        enable_watch=_parse_bool(os.getenv("ENABLE_WATCH"), default=False),
        auto_privacy=_parse_bool(os.getenv("MAC_REMOTE_AUTO_PRIVACY"), default=False),
        auto_mute=_parse_bool(os.getenv("MAC_REMOTE_AUTO_MUTE"), default=False),
        helper_path=Path(helper_override) if helper_override else HELPER_BINARY,
        shortcuts_path=Path(shortcuts_override) if shortcuts_override else SHORTCUTS_FILE,
        env_path=ENV_FILE,
    )
    settings.validate()
    return settings

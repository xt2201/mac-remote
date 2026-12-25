"""Logging setup with rotating files and sensitive-data redaction."""

from __future__ import annotations

import logging
import re
from logging.handlers import RotatingFileHandler
from pathlib import Path

from daemon.config import LOG_DIR

# Patterns that must never appear unredacted in logs.
_KEY_VALUE_RE = re.compile(
    r"""(?i)\b(token|password|passwd|secret|authorization|bearer|sdp|text|pin|code)\b(\s*[:=]\s*)(["']?)([^"',\s}]+)\3"""
)
_BEARER_RE = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._\-+/=]+")
_HEX_TOKEN_RE = re.compile(r"\b[0-9a-f]{40,}\b")
_SCRYPT_RE = re.compile(r"\bscrypt\$[0-9a-f]+\$[0-9a-f]+\b")


class SensitiveDataFilter(logging.Filter):
    """Scrubs secrets, passwords, tokens, text payloads, and SDP from log records."""

    def __init__(self, extra_secrets: tuple[str, ...] = ()) -> None:
        super().__init__()
        self._extra_secrets = tuple(s for s in extra_secrets if s and len(s) >= 6)

    def redact(self, value: str) -> str:
        text = value
        for secret in self._extra_secrets:
            if secret in text:
                text = text.replace(secret, "[REDACTED]")
        text = _BEARER_RE.sub("Bearer [REDACTED]", text)
        text = _SCRYPT_RE.sub("[REDACTED]", text)
        text = _KEY_VALUE_RE.sub(r"\1\2[REDACTED]", text)
        text = _HEX_TOKEN_RE.sub("[REDACTED]", text)
        return text

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
            redacted = self.redact(msg)
            if redacted != msg:
                record.msg = redacted
                record.args = ()
        except Exception:
            record.msg = "[LOG REDACTION ERROR]"
            record.args = ()
        return True


def configure_logging(
    *,
    level: int = logging.INFO,
    token: str = "",
    log_dir: Path | None = LOG_DIR,
    enable_file: bool = True,
) -> logging.Logger:
    """Configure MacRemote logger with redaction and optional rotating file log."""
    logger = logging.getLogger("macremote")
    logger.setLevel(level)
    logger.propagate = True

    redactor = SensitiveDataFilter(extra_secrets=(token,) if token else ())
    formatter = logging.Formatter(
        fmt="%(asctime)s %(levelname)s %(name)s: %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%S",
    )

    # Clear existing filters/handlers attached by us to stay idempotent.
    for handler in list(logger.handlers):
        logger.removeHandler(handler)
    for flt in list(logger.filters):
        logger.removeFilter(flt)
    logger.addFilter(redactor)

    stream = logging.StreamHandler()
    stream.setFormatter(formatter)
    stream.addFilter(redactor)
    logger.addHandler(stream)

    if enable_file and log_dir is not None:
        try:
            log_dir.mkdir(parents=True, exist_ok=True)
            log_file = log_dir / "macremote.log"
            fh = RotatingFileHandler(
                log_file,
                maxBytes=5 * 1024 * 1024,
                backupCount=3,
                encoding="utf-8",
            )
            fh.setFormatter(formatter)
            fh.addFilter(redactor)
            logger.addHandler(fh)
        except OSError:
            pass

    # Prevent Uvicorn access logs from leaking WebSocket query strings or headers.
    uv_access = logging.getLogger("uvicorn.access")
    uv_access.addFilter(redactor)
    uv_error = logging.getLogger("uvicorn.error")
    uv_error.addFilter(redactor)

    # Surface aiortc / aioice warnings (never SDP) into macremote.log for WebRTC tracing.
    for rtc_name in ("aiortc", "aioice"):
        rtc_log = logging.getLogger(rtc_name)
        rtc_log.setLevel(logging.WARNING)
        rtc_log.addFilter(redactor)
        for handler in logger.handlers:
            if handler not in rtc_log.handlers:
                rtc_log.addHandler(handler)

    return logger

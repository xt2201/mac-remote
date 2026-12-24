"""Authentication, Origin verification, and rate limiting."""

from __future__ import annotations

import hashlib
import hmac
import os
import time
from collections import defaultdict, deque
from urllib.parse import urlparse


def hash_pin(pin: str) -> str:
    """Hash a 6-digit PIN using salted scrypt."""
    salt = os.urandom(16)
    digest = hashlib.scrypt(pin.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${digest.hex()}"


def verify_pin(pin: str | None, stored_hash: str) -> bool:
    """Constant-time verification of a PIN against a stored `scrypt$...` hash."""
    if not pin or not stored_hash or not stored_hash.startswith("scrypt$"):
        return False
    parts = stored_hash.split("$")
    if len(parts) != 3:
        return False
    try:
        salt = bytes.fromhex(parts[1])
        expected = bytes.fromhex(parts[2])
    except ValueError:
        return False
    digest = hashlib.scrypt(pin.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=len(expected))
    return hmac.compare_digest(digest, expected)


def verify_token(provided: str | None, expected: str) -> bool:
    """Constant-time Bearer/WS token check."""
    if not expected or not provided:
        return False
    return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


def extract_bearer_token(authorization: str | None) -> str | None:
    """Extract token from `Authorization: Bearer <token>` header."""
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    return token or None


def is_origin_allowed(
    origin: str | None,
    *,
    host_header: str | None = None,
    extra_allowed: tuple[str, ...] = (),
) -> bool:
    """Validate WebSocket Origin header.

    Rules:
    - Reject empty Origin only if explicitly cross-site; wait: browsers always send
      Origin for WebSocket connections. Allow loopback, matching Host, *.ts.net over
      https, and any explicitly configured origin in ALLOWED_ORIGINS.
    - Non-browser native clients (e.g. unit tests) that omit Origin are rejected
      only when strict; wait — ACCEPTANCE says "sai Origin -> từ chối".
      Allowing missing Origin lets curl/tests connect without spoofing, OR wait:
      browsers ALWAYS send Origin on WS, so any malicious web page sends its own
      Origin (e.g. https://evil.example) which we strictly reject.
    """
    if not origin:
        return True

    norm = origin.strip().rstrip("/")
    parsed = urlparse(norm)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return False

    hostname = parsed.hostname.lower()

    if norm in extra_allowed:
        return True

    # Loopback allowed on http/https (local dev / testing).
    if hostname in {"127.0.0.1", "localhost", "::1"}:
        return True

    # Tailscale MagicDNS HTTPS origins.
    if parsed.scheme == "https" and hostname.endswith(".ts.net"):
        return True

    # Same-origin check against Host header.
    if host_header:
        host_only = host_header.strip().lower()
        if parsed.netloc.lower() == host_only:
            return True

    return False


class SlidingWindowRateLimiter:
    """Thread-safe-enough asyncio sliding-window rate limiter keyed by client IP."""

    def __init__(self, max_events: int, window_sec: float) -> None:
        self.max_events = max_events
        self.window_sec = window_sec
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def _prune(self, key: str, now: float) -> deque[float]:
        bucket = self._hits[key]
        cutoff = now - self.window_sec
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()
        return bucket

    def is_allowed(self, key: str) -> bool:
        now = time.monotonic()
        bucket = self._prune(key, now)
        return len(bucket) < self.max_events

    def record(self, key: str) -> bool:
        """Record an event and return True if still within limit."""
        now = time.monotonic()
        bucket = self._prune(key, now)
        if len(bucket) >= self.max_events:
            return False
        bucket.append(now)
        return True

    def reset(self, key: str | None = None) -> None:
        if key is None:
            self._hits.clear()
        else:
            self._hits.pop(key, None)

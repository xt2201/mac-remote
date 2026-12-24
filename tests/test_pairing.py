"""Tests for persistent 6-digit PIN setup, exchange, rate limiting, and log redaction."""

from __future__ import annotations

import logging
import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

os.environ["MACREMOTE_DRY_RUN"] = "1"

from daemon.config import Settings
from daemon.server import create_app

TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef"


def _auth() -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}"}


def test_set_pin_persists_hash_and_exchanges_reusably(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    caplog.set_level(logging.DEBUG)
    env_file = tmp_path / ".env"
    env_file.write_text(f"HOST=127.0.0.1\nPORT=8766\nMAC_REMOTE_TOKEN={TOKEN}\n", encoding="utf-8")

    settings = Settings(
        host="127.0.0.1",
        port=8765,
        token=TOKEN,
        dry_run=True,
        env_path=env_file,
    )
    app = create_app(settings)
    with TestClient(app) as client:
        # Setting PIN requires valid Bearer token
        assert client.post("/api/pair/pin", json={"pin": "246810"}).status_code == 401

        # Reject non-6-digit PIN
        assert client.post("/api/pair/pin", headers=_auth(), json={"pin": "123"}).status_code == 400

        # Set persistent 6-digit PIN
        res = client.post("/api/pair/pin", headers=_auth(), json={"pin": "246810"})
        assert res.status_code == 200
        assert res.json()["pin_configured"] is True

        # Status reports pin_configured=True without exposing PIN or hash
        st = client.get("/api/status", headers=_auth()).json()
        assert st["pin_configured"] is True
        assert "246810" not in str(st)

        # .env stores salted hash, never plaintext PIN
        env_text = env_file.read_text(encoding="utf-8")
        assert "MAC_REMOTE_PIN_HASH=scrypt$" in env_text
        assert "246810" not in env_text

        # iPhone can exchange the same 6-digit PIN repeatedly (e.g. Safari + Home Screen PWA)
        ex1 = client.post("/api/pair/exchange", json={"code": "246810"})
        assert ex1.status_code == 200
        assert ex1.json()["token"] == TOKEN

        ex2 = client.post("/api/pair/exchange", json={"code": "246810"})
        assert ex2.status_code == 200
        assert ex2.json()["token"] == TOKEN

    # Restarting daemon reloads MAC_REMOTE_PIN_HASH from .env
    from daemon.config import read_pin_hash_from_env

    reloaded_hash = read_pin_hash_from_env(env_file)
    app2 = create_app(
        Settings(
            host="127.0.0.1",
            port=8765,
            token=TOKEN,
            dry_run=True,
            pin_hash=reloaded_hash,
            env_path=env_file,
        )
    )
    with TestClient(app2) as client2:
        ex3 = client2.post("/api/pair/exchange", json={"code": "246810"})
        assert ex3.status_code == 200
        assert ex3.json()["token"] == TOKEN

        # Disable PIN cleanly
        off = client2.post("/api/pair/pin", headers=_auth(), json={"pin": ""})
        assert off.status_code == 200
        assert off.json()["pin_configured"] is False
        assert client2.post("/api/pair/exchange", json={"code": "246810"}).status_code == 401

    combined = "\n".join(rec.getMessage() for rec in caplog.records)
    assert TOKEN not in combined
    assert "246810" not in combined
    assert "scrypt$" not in combined


def test_pin_exchange_strict_rate_limit(tmp_path: Path):
    env_file = tmp_path / ".env"
    app = create_app(
        Settings(host="127.0.0.1", port=8765, token=TOKEN, dry_run=True, env_path=env_file)
    )
    with TestClient(app) as client:
        client.post("/api/pair/pin", headers=_auth(), json={"pin": "654321"})
        statuses = [
            client.post("/api/pair/exchange", json={"code": "000000"}).status_code for _ in range(7)
        ]
        assert statuses[:5] == [401, 401, 401, 401, 401]
        assert 429 in statuses[5:]

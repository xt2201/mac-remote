"""Tests for deduplicated /api/sessions, per-session disconnect, WebRTC close, and daemon auto-privacy."""

from __future__ import annotations

import asyncio
import os
import stat
from pathlib import Path
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient

from daemon.config import Settings
from daemon.server import create_app

TOKEN = "test-token-sessions-123456"


def _make_app(tmp_path: Path, *, auto_privacy: bool = False, auto_mute: bool = False):
    env_path = tmp_path / ".env"
    env_path.write_text(f"MAC_REMOTE_TOKEN={TOKEN}\n", encoding="utf-8")
    os.chmod(env_path, 0o600)
    sc_path = tmp_path / "shortcuts.json"
    sc_path.write_text('{"shortcuts": []}\n', encoding="utf-8")
    cfg = Settings(
        host="127.0.0.1",
        port=8765,
        token=TOKEN,
        dry_run=True,
        auto_privacy=auto_privacy,
        auto_mute=auto_mute,
        shortcuts_path=sc_path,
        env_path=env_path,
    )
    app = create_app(cfg)
    return app, TestClient(app), env_path


def _auth() -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}"}


def test_session_deduplicates_control_and_screen_ws(tmp_path: Path) -> None:
    _app, client, _env = _make_app(tmp_path)
    headers = {
        "origin": "http://testserver",
        "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)",
    }

    with client.websocket_connect("/ws", headers=headers) as ws_ctrl:
        ws_ctrl.send_json({"t": "auth", "token": TOKEN, "protocol": 1})
        assert ws_ctrl.receive_json()["t"] == "auth_ok"

        with client.websocket_connect("/ws/screen", headers=headers) as ws_scr:
            ws_scr.send_json({"t": "auth", "token": TOKEN, "protocol": 1})
            assert ws_scr.receive_json()["t"] == "auth_ok"

            sessions = client.get("/api/sessions", headers=_auth()).json()["sessions"]
            assert len(sessions) == 1
            s = sessions[0]
            assert s["device"] == "iPhone"
            assert s["kind"] == "screen"
            assert s["channels"] == ["control", "screen"]
            assert s["is_local"] is True

        # After screen closes, control remains
        sessions_after_scr = client.get("/api/sessions", headers=_auth()).json()["sessions"]
        assert len(sessions_after_scr) == 1
        assert sessions_after_scr[0]["kind"] == "control"
        assert sessions_after_scr[0]["channels"] == ["control"]


def test_delete_single_session_and_disconnect_all_close_webrtc(tmp_path: Path) -> None:
    app, client, _env = _make_app(tmp_path)
    state = app.state.macremote

    # Attach fake WebRTC peer connection mock to verify close_peer_connections is called
    mock_close = AsyncMock(return_value=1)
    state.screen_ctrl.close_peer_connections = mock_close  # type: ignore[method-assign]

    headers = {
        "origin": "http://testserver",
        "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)",
    }
    with client.websocket_connect("/ws", headers=headers) as ws:
        ws.send_json({"t": "auth", "token": TOKEN, "protocol": 1})
        assert ws.receive_json()["t"] == "auth_ok"
        sessions = client.get("/api/sessions", headers=_auth()).json()["sessions"]
        assert len(sessions) == 1
        sid = sessions[0]["id"]

        res = client.delete(f"/api/sessions/{sid}", headers=_auth())
        assert res.status_code == 200
        mock_close.assert_awaited_with(sid)

    assert client.delete("/api/sessions/does-not-exist", headers=_auth()).status_code == 404

    mock_close.reset_mock()
    res_all = client.post("/api/sessions/disconnect-all", headers=_auth())
    assert res_all.status_code == 200
    mock_close.assert_awaited_with(None)


def test_daemon_auto_privacy_and_mute_trigger_and_restore(tmp_path: Path) -> None:
    app, client, env_path = _make_app(tmp_path, auto_privacy=False, auto_mute=False)

    # Enable both via API and verify persistence + /api/status reflection
    upd = client.post(
        "/api/privacy/auto",
        headers=_auth(),
        json={"auto_privacy": True, "auto_mute": True},
    )
    assert upd.status_code == 200
    assert upd.json()["auto_privacy"] is True
    assert upd.json()["auto_mute"] is True
    assert stat.S_IMODE(env_path.stat().st_mode) == 0o600
    env_text = env_path.read_text(encoding="utf-8")
    assert "MAC_REMOTE_AUTO_PRIVACY=1" in env_text
    assert "MAC_REMOTE_AUTO_MUTE=1" in env_text

    st_before = client.get("/api/status", headers=_auth()).json()
    assert st_before["auto_privacy"] is True
    assert st_before["auto_mute"] is True
    assert st_before["privacy_dim_active"] is False
    assert st_before["mute_mac_active"] is False

    headers = {
        "origin": "http://testserver",
        "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)",
    }
    with client.websocket_connect("/ws", headers=headers) as ws:
        ws.send_json({"t": "auth", "token": TOKEN, "protocol": 1})
        assert ws.receive_json()["t"] == "auth_ok"

        st_during = client.get("/api/status", headers=_auth()).json()
        assert st_during["privacy_dim_active"] is True
        assert st_during["mute_mac_active"] is True

    # After last client disconnects, daemon automatically restores environment
    st_after = client.get("/api/status", headers=_auth()).json()
    assert st_after["privacy_dim_active"] is False
    assert st_after["mute_mac_active"] is False
    assert asyncio.iscoroutinefunction(app.state.macremote.on_client_disconnected)

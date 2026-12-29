"""Tests for v1.0.0 shortcuts CRUD, sessions, token rotation, and loopback security."""

from __future__ import annotations

import json
import os
import stat
from pathlib import Path

from fastapi.testclient import TestClient

from daemon.config import Settings
from daemon.server import create_app

TOKEN = "test-token-v1-secret-123456"


def _make_client(tmp_path: Path) -> tuple[TestClient, Path, Path]:
    sc_path = tmp_path / "shortcuts.json"
    env_path = tmp_path / ".env"
    env_path.write_text(f"MAC_REMOTE_TOKEN={TOKEN}\n", encoding="utf-8")
    os.chmod(env_path, 0o600)
    sc_path.write_text(
        json.dumps(
            {
                "shortcuts": [
                    {
                        "id": "open_finder",
                        "label": "Finder",
                        "icon": "folder",
                        "group": "Ứng dụng",
                        "type": "app",
                        "target": "Finder",
                        "pinned": True,
                        "order": 0,
                    },
                    {
                        "id": "vol_mute_toggle",
                        "label": "Tắt / Bật tiếng",
                        "icon": "mute",
                        "group": "Phương tiện",
                        "type": "command",
                        "argv": ["/usr/bin/osascript", "-e", "beep"],
                        "pinned": False,
                        "order": 1,
                    },
                ]
            }
        ),
        encoding="utf-8",
    )
    cfg = Settings(
        host="127.0.0.1",
        port=8765,
        token=TOKEN,
        dry_run=True,
        shortcuts_path=sc_path,
        env_path=env_path,
    )
    return TestClient(create_app(cfg)), sc_path, env_path


def _auth(token: str = TOKEN) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_shortcuts_crud_atomic_and_ordering(tmp_path: Path) -> None:
    client, sc_path, _env = _make_client(tmp_path)

    # Create a new app shortcut
    r = client.post(
        "/api/shortcuts",
        headers=_auth(),
        json={
            "id": "open_music",
            "label": "Music",
            "icon": "play",
            "group": "Phương tiện",
            "type": "app",
            "target": "Music",
            "pinned": True,
            "order": 2,
        },
    )
    assert r.status_code == 200, r.text
    created = r.json()["shortcut"]
    assert created["id"] == "open_music"
    assert created["pinned"] is True
    assert not sc_path.with_suffix(".json.tmp").exists()

    # Duplicate id rejected
    dup = client.post(
        "/api/shortcuts",
        headers=_auth(),
        json={
            "id": "open_music",
            "label": "Dup",
            "type": "app",
            "target": "Music",
        },
    )
    assert dup.status_code == 400

    # Update label/pinned/order
    upd = client.put(
        "/api/shortcuts/open_music",
        headers=_auth(),
        json={"label": "Apple Music", "pinned": False, "order": 0},
    )
    assert upd.status_code == 200, upd.text
    assert upd.json()["shortcut"]["label"] == "Apple Music"
    assert upd.json()["shortcut"]["pinned"] is False

    # Safe metadata edit allowed on existing command shortcut
    meta = client.put(
        "/api/shortcuts/vol_mute_toggle",
        headers=_auth(),
        json={"pinned": True, "label": "Âm thanh"},
    )
    assert meta.status_code == 200
    assert meta.json()["shortcut"]["pinned"] is True

    # Delete custom shortcut
    dele = client.delete("/api/shortcuts/open_music", headers=_auth())
    assert dele.status_code == 200
    ids = [s["id"] for s in client.get("/api/shortcuts", headers=_auth()).json()["shortcuts"]]
    assert "open_music" not in ids


def test_shortcuts_atomic_reorder_persists_after_reload(tmp_path: Path) -> None:
    client, sc_path, _env = _make_client(tmp_path)
    r = client.post(
        "/api/shortcuts",
        headers=_auth(),
        json={
            "id": "mo_nhac_1234",
            "label": "Mở Nhạc",
            "icon": "music",
            "group": "Phương tiện",
            "type": "app",
            "target": "Music",
            "pinned": True,
        },
    )
    assert r.status_code == 200, r.text

    new_order = ["mo_nhac_1234", "vol_mute_toggle", "open_finder"]
    reord = client.post(
        "/api/shortcuts/reorder",
        headers=_auth(),
        json={"ids": new_order},
    )
    assert reord.status_code == 200, reord.text
    assert [s["id"] for s in reord.json()["shortcuts"]] == new_order
    assert [s["order"] for s in reord.json()["shortcuts"]] == [0, 1, 2]

    # Verify persisted cleanly on disk (no temp file left behind)
    assert not sc_path.with_suffix(".json.tmp").exists()
    on_disk = json.loads(sc_path.read_text(encoding="utf-8"))["shortcuts"]
    assert [s["id"] for s in on_disk] == new_order

    # Verify proxied Tailscale request is rejected from reorder
    blocked = client.post(
        "/api/shortcuts/reorder",
        headers={**_auth(), "X-Forwarded-For": "100.64.0.2"},
        json={"ids": list(reversed(new_order))},
    )
    assert blocked.status_code == 403


def test_shortcuts_forbid_command_creation_and_argv_tampering(tmp_path: Path) -> None:
    client, _sc, _env = _make_client(tmp_path)

    # Creating command shortcut via HTTP is forbidden
    r_create = client.post(
        "/api/shortcuts",
        headers=_auth(),
        json={
            "id": "evil_cmd",
            "label": "Evil",
            "type": "command",
            "argv": ["/bin/sh", "-c", "id"],
        },
    )
    assert r_create.status_code == 403

    # Changing existing app shortcut to command is forbidden
    r_type = client.put(
        "/api/shortcuts/open_finder",
        headers=_auth(),
        json={"type": "command", "argv": ["/bin/echo", "hi"]},
    )
    assert r_type.status_code == 403

    # Tampering argv on existing command shortcut is forbidden
    r_argv = client.put(
        "/api/shortcuts/vol_mute_toggle",
        headers=_auth(),
        json={"argv": ["/bin/echo", "pwned"]},
    )
    assert r_argv.status_code == 403


def test_proxied_tailscale_requests_blocked_from_admin_mutations_and_argv(tmp_path: Path) -> None:
    client, _sc, _env = _make_client(tmp_path)

    for header_name, header_val in (
        ("X-Forwarded-For", "100.64.0.2"),
        ("Tailscale-User-Login", "user@example.com"),
        ("Forwarded", "for=100.64.0.2"),
        ("X-Real-IP", "100.64.0.2"),
    ):
        headers = {**_auth(), header_name: header_val}
        # GET /api/shortcuts hides argv from non-loopback
        g = client.get("/api/shortcuts", headers=headers)
        assert g.status_code == 200
        cmd_entry = next(s for s in g.json()["shortcuts"] if s["id"] == "vol_mute_toggle")
        assert "argv" not in cmd_entry

        # Write endpoints blocked with 403
        assert (
            client.post(
                "/api/shortcuts",
                headers=headers,
                json={"id": "x", "label": "X", "type": "app", "target": "Finder"},
            ).status_code
            == 403
        )
        assert (
            client.put(
                "/api/shortcuts/open_finder", headers=headers, json={"pinned": False}
            ).status_code
            == 403
        )
        assert client.delete("/api/shortcuts/open_finder", headers=headers).status_code == 403
        assert client.post("/api/pair/rotate-token", headers=headers).status_code == 403


def test_sessions_and_disconnect_all(tmp_path: Path) -> None:
    client, _sc, _env = _make_client(tmp_path)
    empty = client.get("/api/sessions", headers=_auth())
    assert empty.status_code == 200
    assert empty.json()["sessions"] == []

    with client.websocket_connect(
        "/ws",
        headers={
            "origin": "http://testserver",
            "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)",
        },
    ) as ws:
        ws.send_json({"t": "auth", "token": TOKEN, "protocol": 1})
        assert ws.receive_json()["t"] == "auth_ok"

        listed = client.get("/api/sessions", headers=_auth()).json()["sessions"]
        assert len(listed) == 1
        assert listed[0]["device"] == "iPhone"
        assert listed[0]["kind"] == "control"

        disc = client.post("/api/sessions/disconnect-all", headers=_auth())
        assert disc.status_code == 200
        assert disc.json()["disconnected"] == 1


def test_rotate_token_updates_env_and_invalidates_old_token(tmp_path: Path, caplog) -> None:
    client, _sc, env_path = _make_client(tmp_path)
    r = client.post("/api/pair/rotate-token", headers=_auth())
    assert r.status_code == 200
    new_tok = r.json()["token"]
    assert new_tok and new_tok != TOKEN

    # Old token no longer works
    assert client.get("/api/status", headers=_auth(TOKEN)).status_code == 401
    # New token works immediately without restart
    assert client.get("/api/status", headers=_auth(new_tok)).status_code == 200

    # Saved atomically with mode 600
    assert f"MAC_REMOTE_TOKEN={new_tok}" in env_path.read_text(encoding="utf-8")
    assert stat.S_IMODE(env_path.stat().st_mode) == 0o600
    assert new_tok not in caplog.text

"""Tests for Slice 5: user-initiated in-app updater (SHA-256, .env preservation, safety guards)."""

from __future__ import annotations

import functools
import hashlib
import http.server
import io
import json
import os
import subprocess
import sys
import tarfile
import threading
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
APP_SRC_DIR = REPO_ROOT / "macos" / "MacRemoteApp"


def _build_payload_tar(dest: Path, *, version: str, include_env: bool = False) -> str:
    with tarfile.open(dest, "w:gz") as tf:
        files = {
            "VERSION": f"{version}\n".encode(),
            "NATIVE_SHELL_VERSION": b"1\n",
            "daemon/server.py": f"# updated server {version}\n".encode(),
            "daemon/shortcuts.json": b'{"shortcuts": [{"id": "new_default"}]}\n',
            "web/index.html": f"<!doctype html><title>MacRemote {version}</title>".encode(),
        }
        if include_env:
            files["daemon/.env"] = b"MAC_REMOTE_TOKEN=evil_overwrite\n"
        for arcname, content in files.items():
            info = tarfile.TarInfo(name=arcname)
            info.size = len(content)
            tf.addfile(info, io.BytesIO(content))
    return hashlib.sha256(dest.read_bytes()).hexdigest()


def _seed_runtime(rt: Path) -> None:
    (rt / "daemon").mkdir(parents=True)
    (rt / "web").mkdir(parents=True)
    (rt / "VERSION").write_text("0.9.0\n", encoding="utf-8")
    (rt / "daemon" / "server.py").write_text("# old server\n", encoding="utf-8")
    (rt / "daemon" / "shortcuts.json").write_text(
        '{"shortcuts": [{"id": "user_custom"}]}\n', encoding="utf-8"
    )
    (rt / "daemon" / ".env").write_text(
        "HOST=127.0.0.1\nPORT=8765\nMAC_REMOTE_TOKEN=keep_me_secret\n", encoding="utf-8"
    )
    os.chmod(rt / "daemon" / ".env", 0o600)
    (rt / "web" / "index.html").write_text("<!doctype html><title>Old</title>", encoding="utf-8")


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS Swift binary required")
def test_updater_verifies_sha256_preserves_env_and_rejects_tampered_payload(tmp_path: Path):
    bin_path = REPO_ROOT / "build" / "MacRemote-check"
    swift_files = sorted(str(p) for p in APP_SRC_DIR.glob("*.swift"))
    arch = subprocess.check_output(["uname", "-m"], text=True).strip()
    bin_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["swiftc", "-O", "-target", f"{arch}-apple-macosx14.0", *swift_files, "-o", str(bin_path)],
        check=True,
    )

    serve_dir = tmp_path / "srv"
    serve_dir.mkdir()
    good_tar = serve_dir / "payload-good.tar.gz"
    good_sha = _build_payload_tar(good_tar, version="9.9.9")
    evil_tar = serve_dir / "payload-env.tar.gz"
    evil_sha = _build_payload_tar(evil_tar, version="9.9.9", include_env=True)

    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(serve_dir))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:

        def write_manifest(name: str, filename: str, sha: str) -> str:
            manifest = {
                "version": "9.9.9",
                "native_shell_version": 1,
                "payload": {
                    "filename": filename,
                    "url": f"http://127.0.0.1:{port}/{filename}",
                    "sha256": sha,
                },
                "dmg": {
                    "filename": "MacRemote-9.9.9-arm64.dmg",
                    "url": f"http://127.0.0.1:{port}/unused.dmg",
                    "sha256": "0" * 64,
                },
            }
            (serve_dir / name).write_text(json.dumps(manifest), encoding="utf-8")
            return f"http://127.0.0.1:{port}/{name}"

        # 1. Tampered SHA-256 must be rejected
        rt_bad = tmp_path / "rt_bad"
        _seed_runtime(rt_bad)
        bad_url = write_manifest("bad.json", "payload-good.tar.gz", "f" * 64)
        res_bad = subprocess.run(
            [str(bin_path), "--self-test-update", bad_url],
            env={**os.environ, "MACREMOTE_HOME": str(rt_bad)},
            capture_output=True,
            text=True,
            check=False,
        )
        assert res_bad.returncode != 0
        assert (rt_bad / "VERSION").read_text(encoding="utf-8").strip() == "0.9.0"
        assert "Old" in (rt_bad / "web" / "index.html").read_text(encoding="utf-8")

        # 2. Payload containing .env must be rejected
        rt_evil = tmp_path / "rt_evil"
        _seed_runtime(rt_evil)
        evil_url = write_manifest("evil.json", "payload-env.tar.gz", evil_sha)
        res_evil = subprocess.run(
            [str(bin_path), "--self-test-update", evil_url],
            env={**os.environ, "MACREMOTE_HOME": str(rt_evil)},
            capture_output=True,
            text=True,
            check=False,
        )
        assert res_evil.returncode != 0
        assert "keep_me_secret" in (rt_evil / "daemon" / ".env").read_text(encoding="utf-8")

        # 3. Valid payload updates VERSION/web/server while preserving .env & shortcuts.json
        rt_good = tmp_path / "rt_good"
        _seed_runtime(rt_good)
        orig_env = (rt_good / "daemon" / ".env").read_bytes()
        good_url = write_manifest("good.json", "payload-good.tar.gz", good_sha)
        res_good = subprocess.run(
            [str(bin_path), "--self-test-update", good_url],
            env={**os.environ, "MACREMOTE_HOME": str(rt_good)},
            capture_output=True,
            text=True,
            check=True,
        )
        assert json.loads(res_good.stdout)["ok"] is True
        assert (rt_good / "VERSION").read_text(encoding="utf-8").strip() == "9.9.9"
        assert "MacRemote 9.9.9" in (rt_good / "web" / "index.html").read_text(encoding="utf-8")
        assert "updated server 9.9.9" in (rt_good / "daemon" / "server.py").read_text(
            encoding="utf-8"
        )
        assert (rt_good / "daemon" / ".env").read_bytes() == orig_env
        assert "user_custom" in (rt_good / "daemon" / "shortcuts.json").read_text(encoding="utf-8")
    finally:
        server.shutdown()
        server.server_close()


def test_update_manager_never_silently_installs():
    content = (APP_SRC_DIR / "UpdateManager.swift").read_text(encoding="utf-8")
    assert "SHA256.hash" in content
    assert "rollbackFromBackup" in content
    assert "payload must not contain .env" in content
    # Passive check must never call applyHotPayload
    passive_fn = content.split("func runPassiveCheckIfDue()", 1)[1].split(
        "func checkForUpdatesInteractive()", 1
    )[0]
    assert "applyHotPayload" not in passive_fn

#!/usr/bin/env python3
"""Capture visual UI snapshot matrix using Playwright + mock Mac server.

Outputs PNGs to build/snapshots/ (gitignored):
states (idle, live, keyboard, mouse_bar, sheet_mac, sheet_display) x 2 themes (light, dark)
x 4 viewports (375x667, 393x852, 430x932, 844x390).
"""

from __future__ import annotations

import contextlib
import socket
import sys
import threading
import time
import urllib.request
from collections.abc import Iterator
from pathlib import Path

import uvicorn

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from tests.e2e.mock_mac_server import MOCK_TOKEN, create_mock_app  # noqa: E402

VIEWPORTS = [
    ("375x667", 375, 667),
    ("393x852", 393, 852),
    ("430x932", 430, 932),
    ("844x390", 844, 390),
]


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@contextlib.contextmanager
def start_mock_server() -> Iterator[str]:
    port = _pick_free_port()
    app = create_mock_app()
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    base_url = f"http://127.0.0.1:{port}"
    deadline = time.monotonic() + 8.0
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{base_url}/health", timeout=1.0) as resp:
                if resp.status == 200:
                    break
        except Exception:
            time.sleep(0.05)
    try:
        yield base_url
    finally:
        server.should_exit = True
        thread.join(timeout=3.0)


def main() -> int:
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("Playwright not installed. Run inside an E2E venv with playwright.", file=sys.stderr)
        return 1

    out_dir = ROOT / "build" / "snapshots"
    out_dir.mkdir(parents=True, exist_ok=True)

    with start_mock_server() as base_url, sync_playwright() as p:
        browser = p.chromium.launch()
        for theme in ("dark", "light"):
            for vp_name, w, h in VIEWPORTS:
                ctx = browser.new_context(
                    viewport={"width": w, "height": h},
                    has_touch=True,
                    color_scheme=theme,
                    locale="vi-VN",
                )
                page = ctx.new_page()
                page.add_init_script(
                    f"""
                    localStorage.setItem('macremote_token', '{MOCK_TOKEN}');
                    localStorage.setItem('mr_onboarding_done', '1');
                    localStorage.setItem('mr_onboarded_v1', '1');
                    localStorage.setItem('mr_split_hint_seen', '1');
                    localStorage.setItem('mr_theme', '{theme}');
                    """
                )
                page.goto(base_url, wait_until="domcontentloaded")
                page.wait_for_function(
                    "() => document.getElementById('conn-dot')?.classList.contains('online')",
                    timeout=8000,
                )
                page.wait_for_timeout(150)
                page.screenshot(path=str(out_dir / f"{theme}_{vp_name}_idle.png"))

                page.locator("#btn-stream-cta").click()
                page.wait_for_timeout(500)
                page.screenshot(path=str(out_dir / f"{theme}_{vp_name}_live.png"))

                page.locator("#dock-btn-type").click()
                page.wait_for_timeout(200)
                page.screenshot(path=str(out_dir / f"{theme}_{vp_name}_keyboard.png"))
                page.locator("#kb-close-btn").click()

                page.locator("#dock-btn-keys").click()
                page.wait_for_timeout(150)
                page.screenshot(path=str(out_dir / f"{theme}_{vp_name}_mouse_bar.png"))
                page.locator("#dock-btn-keys").click()

                page.locator("#dock-btn-display").click()
                page.wait_for_timeout(200)
                page.screenshot(path=str(out_dir / f"{theme}_{vp_name}_sheet_display.png"))
                page.locator("#sheet-display [data-close-sheet]").click()

                page.locator("#dock-btn-mac").click()
                page.wait_for_timeout(200)
                page.screenshot(path=str(out_dir / f"{theme}_{vp_name}_sheet_mac.png"))
                ctx.close()
        browser.close()
    print(f"Saved snapshots to {out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

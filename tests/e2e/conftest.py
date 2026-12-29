"""Pytest fixtures for Playwright E2E tests against the mock Mac server."""

from __future__ import annotations

import json
import socket
import threading
import time
import urllib.request
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
import uvicorn

from tests.e2e.mock_mac_server import MOCK_TOKEN, create_mock_app

try:
    from playwright.sync_api import Browser, Page, sync_playwright
except ImportError:  # pragma: no cover - surfaced clearly at test runtime
    Browser = Any  # type: ignore[misc,assignment]
    Page = Any  # type: ignore[misc,assignment]
    sync_playwright = None  # type: ignore[assignment]


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@dataclass
class MockServerHandle:
    base_url: str
    port: int
    token: str = MOCK_TOKEN

    def messages(self) -> dict[str, Any]:
        resp = httpx.get(f"{self.base_url}/__mock__/messages", timeout=5.0)
        resp.raise_for_status()
        return resp.json()

    def ws_messages(self) -> list[dict[str, Any]]:
        return list(self.messages().get("ws_messages", []))

    def http_actions(self) -> list[dict[str, Any]]:
        return list(self.messages().get("http_actions", []))

    def clear(self) -> None:
        httpx.post(f"{self.base_url}/__mock__/clear", timeout=5.0).raise_for_status()

    def reset(self) -> None:
        httpx.post(f"{self.base_url}/__mock__/reset", timeout=5.0).raise_for_status()

    def set_state(self, **kwargs: Any) -> dict[str, Any]:
        resp = httpx.post(f"{self.base_url}/__mock__/state", json=kwargs, timeout=5.0)
        resp.raise_for_status()
        return resp.json()

    def push_ws(self, payload: dict[str, Any]) -> dict[str, Any]:
        resp = httpx.post(f"{self.base_url}/__mock__/push_ws", json=payload, timeout=5.0)
        resp.raise_for_status()
        return resp.json()

    def disconnect_ws(self) -> dict[str, Any]:
        resp = httpx.post(f"{self.base_url}/__mock__/disconnect_ws", timeout=5.0)
        resp.raise_for_status()
        return resp.json()


@pytest.fixture(scope="session")
def mock_server() -> Iterator[MockServerHandle]:
    port = _pick_free_port()
    app = create_mock_app()
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    base_url = f"http://127.0.0.1:{port}"
    deadline = time.monotonic() + 10.0
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{base_url}/health", timeout=0.5) as resp:
                if resp.status == 200:
                    break
        except Exception:
            time.sleep(0.05)
    else:
        server.should_exit = True
        thread.join(timeout=3.0)
        raise RuntimeError(f"Mock server failed to start on {base_url}")

    try:
        yield MockServerHandle(base_url=base_url, port=port)
    finally:
        server.should_exit = True
        thread.join(timeout=5.0)


@pytest.fixture(scope="session")
def browser() -> Iterator[Browser]:
    if sync_playwright is None:
        pytest.skip("playwright is not installed in .venv")
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        try:
            yield b
        finally:
            b.close()


@pytest.fixture
def make_page(
    browser: Browser,
    mock_server: MockServerHandle,
) -> Iterator[Callable[..., Page]]:
    contexts: list[tuple[Any, list[str], list[str], bool]] = []
    mock_server.reset()

    def _factory(
        *,
        viewport: dict[str, int] | None = None,
        safe_top: int = 0,
        safe_bottom: int = 0,
        token: str | None = MOCK_TOKEN,
        onboarding_done: bool = True,
        auto_keyboard: bool | None = None,
        extra_local_storage: dict[str, str] | None = None,
        allow_console_errors: bool = False,
        wait_ws: bool = True,
    ) -> Page:
        vp = viewport or {"width": 390, "height": 844}
        ctx = browser.new_context(
            viewport=vp,
            has_touch=True,
            is_mobile=vp["width"] < 768,
            device_scale_factor=2,
            locale="vi-VN",
        )
        page_errors: list[str] = []
        console_errors: list[str] = []

        seed: dict[str, str] = {}
        if token is not None:
            seed["macremote_token"] = token
        if onboarding_done:
            seed["mr_onboarding_done"] = "1"
        if auto_keyboard is not None:
            seed["macremote_auto_keyboard"] = "1" if auto_keyboard else "0"
        if extra_local_storage:
            seed.update(extra_local_storage)

        seed_js = """
        ([storage, sat, sab]) => {
            if (!window.__mr_seeded) {
                window.__mr_seeded = true;
                for (const [k, v] of Object.entries(storage)) {
                    localStorage.setItem(k, v);
                }
            }
            const applySafeVars = () => {
                if (document.documentElement) {
                    document.documentElement.style.setProperty('--sat', `${sat}px`);
                    document.documentElement.style.setProperty('--sab', `${sab}px`);
                }
            };
            applySafeVars();
            document.addEventListener('DOMContentLoaded', applySafeVars);
        }
        """
        ctx.add_init_script(f"({seed_js})({json.dumps([seed, safe_top, safe_bottom])});")

        page = ctx.new_page()
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on(
            "console",
            lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
        )
        page.goto(mock_server.base_url, wait_until="domcontentloaded")
        if safe_top or safe_bottom:
            page.evaluate(
                "([sat, sab]) => {"
                " document.documentElement.style.setProperty('--sat', `${sat}px`);"
                " document.documentElement.style.setProperty('--sab', `${sab}px`);"
                "}",
                [safe_top, safe_bottom],
            )
        if wait_ws and token:
            page.wait_for_function(
                "() => document.getElementById('conn-dot')?.classList.contains('online')",
                timeout=8000,
            )
            mock_server.clear()

        contexts.append((ctx, page_errors, console_errors, allow_console_errors))
        return page

    try:
        yield _factory
    finally:
        for ctx, page_errors, console_errors, allow_console in contexts:
            ctx.close()
            if not allow_console:
                assert not page_errors, f"Unexpected pageerror(s): {page_errors}"
                assert not console_errors, f"Unexpected console error(s): {console_errors}"


@pytest.fixture
def app_page(make_page: Callable[..., Page]) -> Page:
    return make_page()

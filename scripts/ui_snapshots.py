#!/usr/bin/env python3
"""Capture visual UI snapshot matrix using Playwright + mock Mac server.

Outputs PNGs to build/snapshots/ (gitignored):
5 states (idle, live, keyboard, mouse_bar, sheets) x 2 themes (light, dark)
x 4 viewports (375x667, 393x852, 430x932, 844x390).
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from tests.e2e.mock_mac_server import start_mock_server  # noqa: E402

VIEWPORTS = [
    ("375x667", 375, 667),
    ("393x852", 393, 852),
    ("430x932", 430, 932),
    ("844x390", 844, 390),
]


def main() -> int:
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("Playwright not installed. Run inside an E2E venv with playwright.", file=sys.stderr)
        return 1

    out_dir = ROOT / "build" / "snapshots"
    out_dir.mkdir(parents=True, exist_ok=True)

    with start_mock_server() as srv, sync_playwright() as p:
        browser = p.chromium.launch()
        for theme in ("dark", "light"):
            for vp_name, w, h in VIEWPORTS:
                ctx = browser.new_context(
                    viewport={"width": w, "height": h},
                    has_touch=True,
                    color_scheme=theme,
                )
                page = ctx.new_page()
                page.add_init_script(
                    f"""
                    localStorage.setItem('macremote_token', 'mock-token');
                    localStorage.setItem('mr_onboarding_done', '1');
                    localStorage.setItem('mr_theme', '{theme}');
                    """
                )
                page.goto(srv.base_url, wait_until="domcontentloaded")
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

                page.locator("#dock-btn-mac").click()
                page.wait_for_timeout(200)
                page.screenshot(path=str(out_dir / f"{theme}_{vp_name}_sheet_mac.png"))
                ctx.close()
        browser.close()
    print(f"Saved snapshots to {out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

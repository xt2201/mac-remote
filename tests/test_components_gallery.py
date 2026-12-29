"""Checks for frontend Tailwind v4 theme, UI primitives, and service worker shell."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SW_JS = ROOT / "frontend" / "public" / "sw.js"
UI_DIR = ROOT / "frontend" / "src" / "components" / "ui"


def test_sw_caches_vite_shell_and_assets_without_legacy_files() -> None:
    sw = SW_JS.read_text(encoding="utf-8")
    for required in (
        "./",
        "./index.html",
        "./manifest.json",
        "./icon.svg",
        "./favicon.ico",
        "./apple-touch-icon.png",
        "./icon-192.png",
        "./icon-512.png",
    ):
        assert required in sw, f"{required} missing from sw.js APP_SHELL"
    for legacy in ("./style.css", "./app.js", "./screen.js", "./gestures.js", "./gallery.html"):
        assert legacy not in sw, f"Legacy asset {legacy} should not be in sw.js"


def test_react_ui_primitives_exist() -> None:
    for fname in (
        "cn.ts",
        "useFocusTrap.ts",
        "useHoldConfirm.ts",
        "Button.tsx",
        "Switch.tsx",
        "Sheet.tsx",
        "Modal.tsx",
        "OtpInput.tsx",
        "TickRuler.tsx",
        "ToastHud.tsx",
        "ErrorBoundary.tsx",
        "ShortcutIcon.tsx",
    ):
        assert (UI_DIR / fname).is_file(), f"Missing UI primitive: {fname}"
    app_css = (ROOT / "frontend" / "src" / "styles" / "app.css").read_text(encoding="utf-8")
    assert '@import "tailwindcss";' in app_css
    assert "@theme inline" in app_css

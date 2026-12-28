"""Checks for Layer 3 component CSS library and web/gallery.html."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SW_JS = ROOT / "web" / "sw.js"
GALLERY_HTML = ROOT / "web" / "gallery.html"


def test_component_css_files_cached_in_sw() -> None:
    sw = SW_JS.read_text(encoding="utf-8")
    index_html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
    for folder in ("theme", "components", "screens"):
        css_files = sorted((ROOT / "web" / folder).glob("*.css"))
        assert css_files, f"Expected CSS files in web/{folder}"
        for f in css_files:
            rel = f"./{folder}/{f.name}"
            assert rel in sw, f"{rel} missing from sw.js APP_SHELL"
            assert rel in index_html, f"{rel} not linked in web/index.html"
    assert "./gallery.html" in sw
    assert not (ROOT / "web" / "style.css").exists(), "Legacy web/style.css should be removed"
    assert "./style.css" not in sw
    assert "./style.css" not in index_html


def test_gallery_covers_all_core_components() -> None:
    html = GALLERY_HTML.read_text(encoding="utf-8")
    for cls in (
        "ui-btn",
        "ui-icon-btn",
        "ui-circle-btn",
        "ui-key",
        "ui-chip",
        "ui-toggle-group",
        "ui-quality-picker",
        "ui-switch",
        "ui-input",
        "ui-otp-wrap",
        "ui-tick-ruler",
        "ui-list",
        "ui-stat-tile",
        "ui-badge",
        "ui-toast",
        "ui-dock",
        "ui-gesture-grid",
        "ui-sheet-header",
        "ui-alert-dialog",
    ):
        assert cls in html, f"gallery.html must showcase .{cls}"

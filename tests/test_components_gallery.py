"""Checks for Layer 3 component CSS library and web/gallery.html."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
COMPONENTS_DIR = ROOT / "web" / "components"
SW_JS = ROOT / "web" / "sw.js"
GALLERY_HTML = ROOT / "web" / "gallery.html"


def test_component_css_files_cached_in_sw() -> None:
    sw = SW_JS.read_text(encoding="utf-8")
    css_files = sorted(COMPONENTS_DIR.glob("*.css"))
    assert len(css_files) >= 5
    for f in css_files:
        assert f"./components/{f.name}" in sw, f"{f.name} missing from sw.js APP_SHELL"
    assert "./gallery.html" in sw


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

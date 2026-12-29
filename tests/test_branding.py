"""Tests for MacRemote branding assets (favicons, PWA manifest, icons, sw.js)."""

from __future__ import annotations

import json
import os
import re
import xml.etree.ElementTree as ET
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

os.environ["MACREMOTE_DRY_RUN"] = "1"

from daemon.config import Settings
from daemon.server import create_app

REPO_ROOT = Path(__file__).resolve().parent.parent
PUBLIC_DIR = REPO_ROOT / "frontend" / "public"
WEB_DIR = REPO_ROOT / "web"


def test_single_master_svg_valid():
    svgs = list(PUBLIC_DIR.glob("*.svg"))
    assert [p.name for p in svgs] == ["icon.svg"]
    root = ET.fromstring((PUBLIC_DIR / "icon.svg").read_text(encoding="utf-8"))
    assert root.tag.endswith("svg")
    assert root.attrib.get("viewBox") == "0 0 1024 1024"


def test_html_title_and_icon_links():
    html = (REPO_ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert "<title>MacRemote</title>" in html
    assert '<meta name="apple-mobile-web-app-title" content="MacRemote"' in html
    assert 'href="./favicon.ico"' in html
    assert 'href="./icon.svg"' in html
    assert 'href="./apple-touch-icon.png"' in html


def test_manifest_and_png_icons():
    manifest = json.loads((WEB_DIR / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["name"] == "MacRemote"
    assert manifest["short_name"] == "MacRemote"

    by_pair = {(item["sizes"], item["purpose"]): item["src"] for item in manifest["icons"]}
    assert ("192x192", "any") in by_pair
    assert ("512x512", "any") in by_pair
    assert ("192x192", "maskable") in by_pair
    assert ("512x512", "maskable") in by_pair

    for src in by_pair.values():
        rel = src.removeprefix("./")
        assert (WEB_DIR / rel).is_file()

    # iOS apple-touch-icon: 180x180, solid background (no pre-rounded transparent corners)
    touch_im = Image.open(WEB_DIR / "apple-touch-icon.png").convert("RGBA")
    assert touch_im.size == (180, 180)
    for pt in [(0, 0), (179, 0), (0, 179), (179, 179)]:
        assert touch_im.getpixel(pt)[3] == 255

    # Maskable icons must also have full-bleed opaque corners
    for size, name in [(192, "icon-192-maskable.png"), (512, "icon-512-maskable.png")]:
        im = Image.open(WEB_DIR / name).convert("RGBA")
        assert im.size == (size, size)
        assert im.getpixel((0, 0))[3] == 255
        assert im.getpixel((size - 1, size - 1))[3] == 255

    for size, name in [(192, "icon-192.png"), (512, "icon-512.png")]:
        im = Image.open(WEB_DIR / name).convert("RGBA")
        assert im.size == (size, size)

    ico = Image.open(WEB_DIR / "favicon.ico")
    ico_sizes = ico.info.get("sizes", set())
    assert (16, 16) in ico_sizes
    assert (32, 32) in ico_sizes


def test_sw_cache_bumped_and_assets_served():
    sw = (WEB_DIR / "sw.js").read_text(encoding="utf-8")
    m = re.search(r'CACHE_NAME\s*=\s*"macremote-shell-\d+\.\d+\.\d+-r(\d+)"', sw)
    assert m is not None and int(m.group(1)) >= 5
    for asset in ("./favicon.ico", "./apple-touch-icon.png", "./icon-192.png", "./icon-512.png"):
        assert asset in sw

    app = create_app(Settings(host="127.0.0.1", port=8765, token="t" * 32, dry_run=True))
    with TestClient(app) as client:
        for path in (
            "/icon.svg",
            "/favicon.ico",
            "/apple-touch-icon.png",
            "/icon-192.png",
            "/manifest.json",
        ):
            resp = client.get(path)
            assert resp.status_code == 200, path

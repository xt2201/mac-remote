#!/usr/bin/env python3
"""Generate all browser, iOS PWA, and macOS .icns icons from the single master frontend/public/icon.svg."""

from __future__ import annotations

import argparse
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageFilter

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SVG = REPO_ROOT / "frontend" / "public" / "icon.svg"
DEFAULT_WEB_DIR = REPO_ROOT / "frontend" / "public"
DEFAULT_BUILD_DIR = REPO_ROOT / "build"


def _ensure_renderer(build_dir: Path, swift_src: Path) -> Path:
    build_dir.mkdir(parents=True, exist_ok=True)
    bin_path = build_dir / "macremote-svg-render"
    if not bin_path.exists() or swift_src.stat().st_mtime > bin_path.stat().st_mtime:
        subprocess.run(
            ["swiftc", "-O", str(swift_src), "-o", str(bin_path)],
            check=True,
        )
    return bin_path


def _solid_square_svg(svg_text: str) -> str:
    """Convert master rounded-tile SVG into a full-bleed solid-background SVG (no rounded corners)."""
    out = re.sub(r'(<rect\s+id="bg-rect"[^>]*?)\s+rx="[^"]*"', r"\1", svg_text)
    out = re.sub(r'<rect\s+id="bg-rim"[^>]*/>\s*', "", out)
    return out


def _render_svg(renderer: Path, svg_path: Path, size: int, out_png: Path) -> None:
    subprocess.run([str(renderer), str(svg_path), str(size), str(out_png)], check=True)


def _make_macos_tile(master_rounded_png: Path, out_1024_png: Path) -> None:
    """Frame the 1024px rounded tile in standard macOS app-icon proportions (824px inside 1024px)."""
    tile = Image.open(master_rounded_png).convert("RGBA")
    inner_size = 824
    offset = (1024 - inner_size) // 2
    tile_resized = tile.resize((inner_size, inner_size), Image.Resampling.LANCZOS)

    # Soft macOS icon drop shadow matching native Dock/Applications proportions
    alpha = tile_resized.getchannel("A")
    shadow_layer = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    shadow_fill = Image.new("RGBA", (inner_size, inner_size), (0, 0, 0, 110))
    shadow_layer.paste(shadow_fill, (offset, offset + 18), alpha)
    shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(radius=22))

    canvas = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    canvas.alpha_composite(shadow_layer)
    canvas.alpha_composite(tile_resized, (offset, offset))
    canvas.save(out_1024_png, "PNG")


def _build_icns(master_1024_png: Path, icns_out: Path, work_dir: Path) -> None:
    iconset = work_dir / "AppIcon.iconset"
    if iconset.exists():
        shutil.rmtree(iconset)
    iconset.mkdir(parents=True)

    master = Image.open(master_1024_png).convert("RGBA")
    specs = [
        ("icon_16x16.png", 16),
        ("icon_16x16@2x.png", 32),
        ("icon_32x32.png", 32),
        ("icon_32x32@2x.png", 64),
        ("icon_128x128.png", 128),
        ("icon_128x128@2x.png", 256),
        ("icon_256x256.png", 256),
        ("icon_256x256@2x.png", 512),
        ("icon_512x512.png", 512),
        ("icon_512x512@2x.png", 1024),
    ]
    for name, px in specs:
        resized = master if px == 1024 else master.resize((px, px), Image.Resampling.LANCZOS)
        resized.save(iconset / name, "PNG")

    icns_out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(icns_out)], check=True)


def generate_all(
    *,
    svg_path: Path = DEFAULT_SVG,
    web_dir: Path = DEFAULT_WEB_DIR,
    build_dir: Path = DEFAULT_BUILD_DIR,
    icns_only: bool = False,
) -> None:
    swift_src = Path(__file__).resolve().parent / "svg_render.swift"
    renderer = _ensure_renderer(build_dir, swift_src)
    svg_text = svg_path.read_text(encoding="utf-8")

    with tempfile.TemporaryDirectory(prefix="macremote-icons-") as tmp:
        tmp_dir = Path(tmp)
        rounded_1024 = tmp_dir / "rounded-1024.png"
        _render_svg(renderer, svg_path, 1024, rounded_1024)

        macos_1024 = tmp_dir / "macos-1024.png"
        _make_macos_tile(rounded_1024, macos_1024)
        _build_icns(macos_1024, build_dir / "AppIcon.icns", tmp_dir)

        if icns_only:
            return

        solid_svg = tmp_dir / "solid.svg"
        solid_svg.write_text(_solid_square_svg(svg_text), encoding="utf-8")

        # iOS Home Screen apple-touch-icon (180x180, solid background, no pre-rounded corners)
        _render_svg(renderer, solid_svg, 180, web_dir / "apple-touch-icon.png")

        # PWA manifest icons: "any" (rounded dark tile) + "maskable" (solid full-bleed background)
        _render_svg(renderer, svg_path, 192, web_dir / "icon-192.png")
        _render_svg(renderer, svg_path, 512, web_dir / "icon-512.png")
        _render_svg(renderer, solid_svg, 192, web_dir / "icon-192-maskable.png")
        _render_svg(renderer, solid_svg, 512, web_dir / "icon-512-maskable.png")

        # Browser favicon.ico (16, 32, 48px)
        ico_48 = tmp_dir / "ico-48.png"
        ico_32 = tmp_dir / "ico-32.png"
        ico_16 = tmp_dir / "ico-16.png"
        _render_svg(renderer, svg_path, 48, ico_48)
        _render_svg(renderer, svg_path, 32, ico_32)
        _render_svg(renderer, svg_path, 16, ico_16)

        im48 = Image.open(ico_48).convert("RGBA")
        im32 = Image.open(ico_32).convert("RGBA")
        im16 = Image.open(ico_16).convert("RGBA")
        im48.save(
            web_dir / "favicon.ico",
            format="ICO",
            append_images=[im32, im16],
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate MacRemote icons from web/icon.svg")
    parser.add_argument("--svg", type=Path, default=DEFAULT_SVG)
    parser.add_argument("--web-dir", type=Path, default=DEFAULT_WEB_DIR)
    parser.add_argument("--build-dir", type=Path, default=DEFAULT_BUILD_DIR)
    parser.add_argument("--icns-only", action="store_true")
    args = parser.parse_args()
    generate_all(
        svg_path=args.svg,
        web_dir=args.web_dir,
        build_dir=args.build_dir,
        icns_only=args.icns_only,
    )
    print(
        f"Generated icons in {args.build_dir / 'AppIcon.icns'}"
        + ("" if args.icns_only else f" and {args.web_dir}")
    )


if __name__ == "__main__":
    main()

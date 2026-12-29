#!/usr/bin/env python3
"""Verify WCAG contrast ratios for MacRemote theme tokens in both light and dark modes.

Checks:
- Text foreground/background pairs >= 4.5:1
- Non-text control border / icon pairs >= 3.0:1
"""

from __future__ import annotations

import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
THEME_CSS = ROOT / "frontend" / "src" / "styles" / "theme" / "theme.css"
TOKENS_CSS = ROOT / "frontend" / "src" / "styles" / "theme" / "tokens.css"

VAR_RE = re.compile(r"(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);")
BLOCK_RE = re.compile(r"([^{}]+)\{([^{}]*)\}", re.S)


def parse_theme_vars(css: str, target: str) -> dict[str, str]:
    css_clean = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
    out: dict[str, str] = {}
    for m in BLOCK_RE.finditer(css_clean):
        selector = " ".join(m.group(1).split())
        body = m.group(2)
        selectors = [s.strip() for s in selector.split(",")]
        matches = (
            (":root" in selectors)
            if target == "light"
            else any(s in (".dark", ':root[data-theme="dark"]') for s in selectors)
        )
        if not matches:
            continue
        for vm in VAR_RE.finditer(body):
            out[vm.group(1)] = vm.group(2).strip()
    return out


def clamp01(x: float) -> float:
    return max(0.0, min(1.0, x))


def oklch_to_rgba(
    L: float, C: float, H_deg: float, alpha: float = 1.0
) -> tuple[float, float, float, float]:
    h = math.radians(H_deg)
    a = C * math.cos(h)
    b = C * math.sin(h)
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.2914855480 * b
    ll, mm, ss = l_**3, m_**3, s_**3
    r = +4.0767416621 * ll - 3.3077115913 * mm + 0.2309699292 * ss
    g = -1.2684380046 * ll + 2.6097574011 * mm - 0.3413193965 * ss
    bl = -0.0041960863 * ll - 0.7034186147 * mm + 1.7076147010 * ss

    def gamma(v: float) -> float:
        v = clamp01(v)
        return 12.92 * v if v <= 0.0031308 else 1.055 * (v ** (1 / 2.4)) - 0.055

    return (gamma(r), gamma(g), gamma(bl), clamp01(alpha))


def hex_to_rgba(hx: str) -> tuple[float, float, float, float]:
    h = hx.lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) == 6:
        return (int(h[0:2], 16) / 255, int(h[2:4], 16) / 255, int(h[4:6], 16) / 255, 1.0)
    if len(h) == 8:
        return (
            int(h[0:2], 16) / 255,
            int(h[2:4], 16) / 255,
            int(h[4:6], 16) / 255,
            int(h[6:8], 16) / 255,
        )
    raise ValueError(f"Unsupported hex color: {hx}")


def blend(
    fg: tuple[float, float, float, float], bg: tuple[float, float, float, float]
) -> tuple[float, float, float, float]:
    fa = fg[3]
    ba = bg[3]
    out_a = fa + ba * (1.0 - fa)
    if out_a <= 0:
        return (0.0, 0.0, 0.0, 0.0)
    return (
        (fg[0] * fa + bg[0] * ba * (1.0 - fa)) / out_a,
        (fg[1] * fa + bg[1] * ba * (1.0 - fa)) / out_a,
        (fg[2] * fa + bg[2] * ba * (1.0 - fa)) / out_a,
        out_a,
    )


def resolve_color(
    val: str,
    vars_map: dict[str, str],
    bg_fallback: tuple[float, float, float, float] | None = None,
    depth: int = 0,
) -> tuple[float, float, float, float]:
    if depth > 8:
        raise ValueError(f"Cyclic var resolution: {val}")
    s = val.strip()
    if s == "transparent":
        return (0.0, 0.0, 0.0, 0.0)
    if s.startswith("var(") and s.endswith(")"):
        inner = s[4:-1].split(",", 1)[0].strip()
        if inner not in vars_map:
            raise KeyError(f"Unknown CSS variable: {inner}")
        return resolve_color(vars_map[inner], vars_map, bg_fallback, depth + 1)
    if s.startswith("#"):
        return hex_to_rgba(s)
    m_oklch = re.match(
        r"oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:\s*/\s*([\d.]+)(%?))?\s*\)",
        s,
    )
    if m_oklch:
        L = float(m_oklch.group(1)) / (100.0 if m_oklch.group(2) == "%" else 1.0)
        C = float(m_oklch.group(3))
        H = float(m_oklch.group(4))
        a = 1.0
        if m_oklch.group(5) is not None:
            a = float(m_oklch.group(5)) / (100.0 if m_oklch.group(6) == "%" else 1.0)
        return oklch_to_rgba(L, C, H, a)
    m_mix = re.match(r"color-mix\(\s*in\s+\w+\s*,\s*(.+)\s+([\d.]+)%\s*,\s*(.+)\s*\)", s)
    if m_mix:
        c1 = resolve_color(m_mix.group(1), vars_map, bg_fallback, depth + 1)
        pct = float(m_mix.group(2)) / 100.0
        c2 = resolve_color(m_mix.group(3), vars_map, bg_fallback, depth + 1)
        if c2[3] == 0.0:
            mixed = (c1[0], c1[1], c1[2], c1[3] * pct)
            return blend(mixed, bg_fallback) if bg_fallback else mixed
        w1 = c1[3] * pct
        w2 = c2[3] * (1.0 - pct)
        tot = w1 + w2
        if tot == 0:
            return (0.0, 0.0, 0.0, 0.0)
        return (
            (c1[0] * w1 + c2[0] * w2) / tot,
            (c1[1] * w1 + c2[1] * w2) / tot,
            (c1[2] * w1 + c2[2] * w2) / tot,
            tot,
        )
    raise ValueError(f"Unsupported color syntax: {s}")


def luminance(rgb: tuple[float, float, float, float]) -> float:
    def lin(v: float) -> float:
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4

    return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])


def contrast_ratio(
    fg: tuple[float, float, float, float], bg: tuple[float, float, float, float]
) -> float:
    c_fg = blend(fg, bg) if fg[3] < 1.0 else fg
    l1 = luminance(c_fg)
    l2 = luminance(bg)
    return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)


TEXT_PAIRS = [
    ("--foreground", "--background"),
    ("--foreground", "--card"),
    ("--card-foreground", "--card"),
    ("--popover-foreground", "--popover"),
    ("--secondary-foreground", "--secondary"),
    ("--muted-foreground", "--background"),
    ("--muted-foreground", "--card"),
    ("--muted-foreground", "--muted"),
    ("--muted-foreground", "--trackpad-surface"),
    ("--primary-foreground", "--primary"),
    ("--accent-foreground", "--accent"),
    ("--primary-text", "--card"),
    ("--primary-text", "--background"),
    ("--destructive-foreground", "--destructive"),
    ("--destructive-text", "--destructive-bg"),
    ("--warning-text", "--warning-bg"),
    ("--warning-text", "--card"),
    ("--destructive-text", "--card"),
    ("--stage-foreground", "--stage"),
    ("--stage-foreground", "--glass-hud"),
    ("--stat-light-fg", "--stat-light-bg"),
    ("--stat-light-muted", "--stat-light-bg"),
    ("--stat-dark-fg", "--stat-dark-bg"),
    ("--stat-dark-muted", "--stat-dark-bg"),
    ("--stat-accent-light", "--stat-light-bg"),
    ("--stat-accent-dark", "--stat-dark-bg"),
    ("--foreground", "--popover"),
    ("--muted-foreground", "--popover"),
    ("--foreground", "--sheet-wash-a"),
    ("--muted-foreground", "--sheet-wash-a"),
    ("--selected-fg", "--selected-bg"),
]

UI_PAIRS = [
    ("--border-strong", "--card"),
    ("--border-strong", "--background"),
    ("--ring", "--card"),
    ("--primary", "--card"),
    ("--destructive", "--card"),
    ("--success", "--card"),
    ("--warning", "--card"),
]


def main() -> int:
    theme_css = THEME_CSS.read_text(encoding="utf-8")
    tokens_css = TOKENS_CSS.read_text(encoding="utf-8")
    failures: list[str] = []

    for mode in ("light", "dark"):
        merged = {
            **parse_theme_vars(theme_css, "light"),
            **parse_theme_vars(tokens_css, "light"),
        }
        if mode == "dark":
            merged.update(parse_theme_vars(theme_css, "dark"))
            merged.update(parse_theme_vars(tokens_css, "dark"))
        print(f"=== Theme: {mode} ===")
        for fg_var, bg_var in TEXT_PAIRS:
            bg_raw = resolve_color(merged[bg_var], merged, (0.0, 0.0, 0.0, 1.0))
            if bg_raw[3] < 1.0:
                base = resolve_color(
                    merged["--stage" if bg_var == "--glass-hud" else "--background"], merged
                )
                bg_raw = blend(bg_raw, base)
            fg_raw = resolve_color(merged[fg_var], merged, bg_raw)
            r = contrast_ratio(fg_raw, bg_raw)
            ok = r >= 4.5
            status = "PASS" if ok else "FAIL"
            print(f"  [{status}] TEXT {fg_var} on {bg_var}: {r:.2f}:1")
            if not ok:
                failures.append(f"{mode}: TEXT {fg_var} on {bg_var} = {r:.2f}:1 (< 4.5)")

        for fg_var, bg_var in UI_PAIRS:
            bg_raw = resolve_color(merged[bg_var], merged)
            fg_raw = resolve_color(merged[fg_var], merged, bg_raw)
            r = contrast_ratio(fg_raw, bg_raw)
            ok = r >= 3.0
            status = "PASS" if ok else "FAIL"
            print(f"  [{status}] UI   {fg_var} on {bg_var}: {r:.2f}:1")
            if not ok:
                failures.append(f"{mode}: UI {fg_var} on {bg_var} = {r:.2f}:1 (< 3.0)")

    if failures:
        print("\nContrast check FAILED:", file=sys.stderr)
        for f in failures:
            print(f"  - {f}", file=sys.stderr)
        return 1
    print("\nALL THEME CONTRAST CHECKS PASSED.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

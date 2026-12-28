"""Tests for MacRemote UI/UX v6 — Obsidian & Luminous Glass Craft."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _run_node(script: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=15,
    )


def test_concave_notch_sheet_replaces_legacy_wave() -> None:
    html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
    overlays = (ROOT / "web" / "components" / "overlays.css").read_text(encoding="utf-8")
    assert "ui-sheet-wave" not in html
    assert "ui-sheet-wave" not in overlays
    assert html.count('class="ui-sheet-cap"') == 3
    assert html.count('class="ui-sheet-rim"') == 3
    assert html.count('class="ui-sheet-surface"') == 3
    assert "has-luminous-wash" in html
    assert "has-luminous-wash" in overlays
    assert "mask-image:" in overlays


def test_vernier_rulers_and_telemetry_sparkline_replace_static_bars() -> None:
    html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
    surfaces = (ROOT / "web" / "components" / "surfaces.css").read_text(encoding="utf-8")
    assert "ui-stat-bars" not in html
    assert "ui-stat-bar " not in surfaces
    assert 'id="mac-telemetry-wave"' in html
    assert 'id="stat-battery-ruler"' in html
    assert 'id="stat-latency-ruler"' in html
    assert ".ui-stat-ruler" in surfaces
    assert ".ui-stat-needle" in surfaces
    assert ".ui-telemetry-wave" in surfaces


def test_sheet_rows_use_icon_medallions() -> None:
    html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
    for sheet_id in ("sheet-mac", "sheet-display"):
        m = re.search(rf'id="{sheet_id}"(.*?)<!-- (?:Sheet|Keyboard)', html, re.S)
        assert m, f"Could not isolate {sheet_id}"
        chunk = m.group(1)
        assert "ui-row-icon" in chunk, f"{sheet_id} rows must include .ui-row-icon medallions"
        assert "ui-row-trail" in chunk, f"{sheet_id} nav rows must include .ui-row-trail"


def test_telemetry_helpers_via_node() -> None:
    js = r"""
import assert from 'node:assert/strict';
import {
  computeBatteryNeedlePct,
  computeLatencyNeedlePct,
  buildSparklinePath,
} from './web/modules/store.js';

const appSrc = await import('node:fs').then(fs => fs.readFileSync('./web/app.js', 'utf8'));
assert.match(appSrc, /export\s*\{[^}]*computeBatteryNeedlePct/);
assert.match(appSrc, /export\s*\{[^}]*computeLatencyNeedlePct/);
assert.match(appSrc, /export\s*\{[^}]*buildSparklinePath/);

// Battery needle
assert.equal(computeBatteryNeedlePct(null), null);
assert.equal(computeBatteryNeedlePct(undefined), null);
assert.equal(computeBatteryNeedlePct(''), null);
assert.equal(computeBatteryNeedlePct(NaN), null);
assert.equal(computeBatteryNeedlePct(0), 4);
assert.equal(computeBatteryNeedlePct(80), 80);
assert.equal(computeBatteryNeedlePct(100), 96);

// Latency needle
assert.equal(computeLatencyNeedlePct(null), null);
assert.equal(computeLatencyNeedlePct(0), null);
assert.equal(computeLatencyNeedlePct(-5), null);
const fast = computeLatencyNeedlePct(18);
const med = computeLatencyNeedlePct(65);
const slow = computeLatencyNeedlePct(250);
assert.ok(fast >= 10 && fast < med && med < slow && slow <= 92, `${fast}, ${med}, ${slow}`);

// Sparkline edge cases
const empty = buildSparklinePath([]);
assert.ok(empty.linePath.startsWith('M0 ') && empty.points.length === 0);

const single = buildSparklinePath([24]);
assert.equal(single.points.length, 1);
assert.equal(single.highlights.length, 1);

const many = buildSparklinePath([18, 22, 19, 35, 28, 16, 20, 24, 21, 30, 27, 15, 18, 22, 20, 19]);
assert.equal(many.points.length, 16);
assert.ok(many.linePath.includes(' Q') && many.linePath.includes(' T'));
assert.ok(many.areaPath.endsWith('Z'));
assert.ok(many.highlights.length >= 2 && many.highlights.length <= 3);
"""
    proc = _run_node(js)
    assert proc.returncode == 0, f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"


def test_tactile_trackpad_and_orbital_cta_present() -> None:
    html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "web" / "screens" / "control.css").read_text(encoding="utf-8")
    assert "cta-ring mid" in html
    assert "#trackpad::before" in css
    assert "var(--trackpad-dot)" in css

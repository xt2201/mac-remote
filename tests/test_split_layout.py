"""Tests for 3-detent split layout, fitMinScale(), and zero-letterbox math."""

from __future__ import annotations

import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def _run_node(script: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        timeout=15,
    )


def test_split_mode_defaults_to_screen_and_validates_detents() -> None:
    js = r"""
import assert from 'node:assert/strict';
import { getDefaultState, createStore } from './web/modules/store.js';

assert.equal(getDefaultState().splitMode, 'screen');
const st = createStore();
st.setState({ splitMode: 'full' });
assert.equal(st.getState().splitMode, 'full');
st.setState({ splitMode: 'balanced' });
assert.equal(st.getState().splitMode, 'balanced');
"""
    proc = _run_node(js)
    assert proc.returncode == 0, f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"


def test_compute_fit_scale_eliminates_vertical_letterboxing_in_screen_and_full_modes() -> None:
    js = r"""
import assert from 'node:assert/strict';
import { computeFitScale, ZOOM_MAX } from './web/modules/stream.js';

// Tall portrait stage (390x480) with 16:10 video (drawW=390, drawH=243.75)
const screenScale = computeFitScale(390, 480, 390, 243.75, 'screen');
assert.ok(screenScale > 1.9 && screenScale < 2.05, `Expected ~1.97, got ${screenScale}`);

const fullScale = computeFitScale(390, 620, 390, 243.75, 'full');
assert.ok(fullScale > 2.5 && fullScale < 2.6, `Expected ~2.54, got ${fullScale}`);

// Balanced mode stays at 1x
assert.equal(computeFitScale(390, 244, 390, 243.75, 'balanced'), 1);

// Landscape (video fills height already) stays at 1x
assert.equal(computeFitScale(844, 390, 624, 390, 'screen'), 1);

// Never exceeds ZOOM_MAX
assert.equal(computeFitScale(390, 4000, 390, 200, 'full'), ZOOM_MAX);
"""
    proc = _run_node(js)
    assert proc.returncode == 0, f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"


def test_split_handle_markup_and_css_present() -> None:
    html = (REPO_ROOT / "web" / "index.html").read_text(encoding="utf-8")
    css = (REPO_ROOT / "web" / "screens" / "control.css").read_text(encoding="utf-8")
    assert 'id="split-handle"' in html
    assert 'role="separator"' in html
    assert 'data-split="screen"' in html
    assert '[data-split="balanced"]' in css
    assert '[data-split="screen"]' in css
    assert '[data-split="full"]' in css

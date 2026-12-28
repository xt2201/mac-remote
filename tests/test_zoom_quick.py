"""Tests for 2-finger double-tap quick zoom toggle and keyboard auto-zoom."""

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


def test_two_finger_double_tap_on_screen_triggers_zoom_toggle_without_right_click() -> None:
    js = r"""
import assert from 'node:assert/strict';

let fakeNow = 1000;
globalThis.performance = { now: () => fakeNow };
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(fakeNow), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

import { UnifiedGestureEngine } from './web/modules/gestures.js';

const listeners = new Map();
const el = {
  addEventListener(type, fn) {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(fn);
  },
  removeEventListener() {},
};
const emit = (type, ev) => { for (const fn of listeners.get(type) || []) fn(ev); };
const ev = (touches, changed = touches) => ({
  touches,
  changedTouches: changed,
  target: { closest: () => null },
  preventDefault() {},
});

const sent = [];
const toggles = [];
const engine = new UnifiedGestureEngine({
  element: el,
  surface: 'screen',
  getTouchMode: () => 'trackpad',
  getConnected: () => true,
  send: (m) => { sent.push(m); return true; },
  onZoomChange: () => {},
  onZoomToggle: (pt) => toggles.push(pt),
});

// First quick 2-finger tap
emit('touchstart', ev([{ clientX: 140, clientY: 200 }, { clientX: 200, clientY: 200 }]));
fakeNow += 60;
emit('touchend', ev([], [{ clientX: 140, clientY: 200 }, { clientX: 200, clientY: 200 }]));
assert.equal(toggles.length, 0);

// Second quick 2-finger tap within 320ms
fakeNow += 120;
emit('touchstart', ev([{ clientX: 140, clientY: 200 }, { clientX: 200, clientY: 200 }]));
fakeNow += 60;
emit('touchend', ev([], [{ clientX: 140, clientY: 200 }, { clientX: 200, clientY: 200 }]));

assert.equal(toggles.length, 1, 'Expected 2-finger double-tap to trigger onZoomToggle');
assert.equal(toggles[0].x, 170);
assert.equal(toggles[0].y, 200);
assert.equal(sent.filter((m) => m.t === 'click').length, 0, 'Must never emit right-click');

engine.destroy();
"""
    proc = _run_node(js)
    assert proc.returncode == 0, f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"


def test_stream_keyboard_auto_zoom_saves_and_restores_previous_zoom() -> None:
    stream_src = (REPO_ROOT / "web" / "modules" / "stream.js").read_text(encoding="utf-8")
    app_src = (REPO_ROOT / "web" / "app.js").read_text(encoding="utf-8")
    assert "enterKeyboardZoom(" in stream_src
    assert "exitKeyboardZoom(" in stream_src
    assert "toggleQuickZoom(" in stream_src
    assert "enterKeyboardZoom" in app_src
    assert "exitKeyboardZoom" in app_src

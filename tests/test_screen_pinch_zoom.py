"""Regression tests for smooth 2-finger screen pinch-zoom/pan and default trackpad touch mode."""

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


def test_default_screen_touch_mode_is_trackpad() -> None:
    js = r"""
import assert from 'node:assert/strict';
import { getDefaultState } from './web/modules/store.js';

const defaults = getDefaultState();
assert.equal(defaults.screenTouchMode, 'trackpad');
"""
    proc = _run_node(js)
    assert proc.returncode == 0, f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"


def test_screen_two_finger_always_zooms_smoothly_in_both_modes_and_blocks_scroll_and_right_click() -> (
    None
):
    js = r"""
import assert from 'node:assert/strict';

globalThis.performance = globalThis.performance || { now: () => Date.now() };
const rafQueue = [];
globalThis.requestAnimationFrame = (cb) => {
  const id = rafQueue.length + 1;
  rafQueue.push({ id, cb });
  return id;
};
globalThis.cancelAnimationFrame = (id) => {
  const idx = rafQueue.findIndex((item) => item.id === id);
  if (idx >= 0) rafQueue.splice(idx, 1);
};
function flushRaf() {
  const pending = rafQueue.splice(0, rafQueue.length);
  for (const item of pending) item.cb(performance.now());
}

import { UnifiedGestureEngine } from './web/modules/gestures.js';
import { ZOOM_MIN, ZOOM_MAX, rubberBandScale } from './web/modules/stream.js';

assert.equal(ZOOM_MIN, 1);
assert.equal(ZOOM_MAX, 6);
assert.ok(rubberBandScale(0.4) < 1 && rubberBandScale(0.4) >= 0.8, 'rubber-band below 1x');
assert.equal(rubberBandScale(1), 1);
assert.equal(rubberBandScale(3.5), 3.5);
assert.equal(rubberBandScale(6), 6);
assert.ok(rubberBandScale(9) > 6 && rubberBandScale(9) <= 6.85, 'rubber-band above 6x');

function makeFakeElement() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    emit(type, ev) {
      for (const fn of listeners.get(type) || []) fn(ev);
    },
  };
}

function ev(touches, changed = touches) {
  return {
    touches,
    changedTouches: changed,
    target: { closest: () => null },
    preventDefault() {},
  };
}

for (const mode of ['trackpad', 'direct']) {
  const el = makeFakeElement();
  const sent = [];
  const zooms = [];
  let zoomEnded = 0;
  let zoomState = { scale: 1, tx: 0, ty: 0 };

  const engine = new UnifiedGestureEngine({
    element: el,
    surface: 'screen',
    getTouchMode: () => mode,
    getConnected: () => true,
    getZoomState: () => zoomState,
    send: (msg) => { sent.push(msg); return true; },
    onZoomChange: (payload) => {
      zooms.push(payload);
      zoomState = { scale: Math.max(0.82, Math.min(6.8, payload.scale)), tx: payload.startTx, ty: payload.startTy };
    },
    onZoomEnd: () => { zoomEnded += 1; },
  });

  // 1. Multi-frame smooth continuous pinch zoom from 1x up toward 5x (NO freeze after frame 1!)
  el.emit('touchstart', ev([{ clientX: 100, clientY: 200 }, { clientX: 200, clientY: 200 }]));
  el.emit('touchmove', ev([{ clientX: 90, clientY: 200 }, { clientX: 210, clientY: 200 }]));
  flushRaf();
  el.emit('touchmove', ev([{ clientX: 50, clientY: 200 }, { clientX: 250, clientY: 200 }]));
  flushRaf();
  el.emit('touchmove', ev([{ clientX: 0, clientY: 200 }, { clientX: 350, clientY: 200 }]));
  flushRaf();
  el.emit('touchend', ev([], [{ clientX: 0, clientY: 200 }, { clientX: 350, clientY: 200 }]));

  assert.equal(zooms.length, 3, `${mode}: expected 3 continuous zoom frames, got ${zooms.length}`);
  assert.ok(zooms[0].scale > 1.1 && zooms[1].scale > zooms[0].scale && zooms[2].scale > zooms[1].scale, `${mode}: scale must increase smoothly`);
  assert.equal(zooms[0].live, true);
  assert.equal(zoomEnded, 1, `${mode}: onZoomEnd must fire on touchend`);
  assert.equal(sent.filter((m) => m.t === 'scroll').length, 0, `${mode}: screen 2-finger must never scroll Mac`);

  // 2. Parallel 2-finger drag pans via onZoomChange (never emits Mac scroll)
  zooms.length = 0;
  sent.length = 0;
  el.emit('touchstart', ev([{ clientX: 100, clientY: 100 }, { clientX: 180, clientY: 100 }]));
  el.emit('touchmove', ev([{ clientX: 130, clientY: 140 }, { clientX: 210, clientY: 140 }]));
  flushRaf();
  el.emit('touchend', ev([], [{ clientX: 130, clientY: 140 }, { clientX: 210, clientY: 140 }]));
  assert.equal(zooms.length, 1, `${mode}: parallel 2-finger drag must pan through onZoomChange`);
  assert.equal(zooms[0].curMid.x - zooms[0].startMid.x, 30);
  assert.equal(zooms[0].curMid.y - zooms[0].startMid.y, 40);
  assert.equal(sent.filter((m) => m.t === 'scroll').length, 0, `${mode}: parallel 2-finger drag must never scroll Mac`);

  // 3. Quick 2-finger tap on screen surface NEVER triggers right-click
  sent.length = 0;
  zoomEnded = 0;
  el.emit('touchstart', ev([{ clientX: 120, clientY: 120 }, { clientX: 170, clientY: 120 }]));
  el.emit('touchend', ev([], [{ clientX: 120, clientY: 120 }, { clientX: 170, clientY: 120 }]));
  assert.equal(sent.filter((m) => m.t === 'click').length, 0, `${mode}: 2-finger tap on screen must not right-click`);

  // 4. Pinch below 1x allows rubber-band live scale and calls onZoomEnd
  zooms.length = 0;
  zoomEnded = 0;
  zoomState = { scale: 1, tx: 0, ty: 0 };
  el.emit('touchstart', ev([{ clientX: 50, clientY: 200 }, { clientX: 250, clientY: 200 }]));
  el.emit('touchmove', ev([{ clientX: 100, clientY: 200 }, { clientX: 200, clientY: 200 }]));
  flushRaf();
  el.emit('touchend', ev([], [{ clientX: 100, clientY: 200 }, { clientX: 200, clientY: 200 }]));
  assert.ok(zooms[0].scale < 1, `${mode}: pinch below 1x passes raw <1 scale for rubber-band`);
  assert.equal(zoomEnded, 1);

  engine.destroy();
}

// 5. Trackpad surface below RETAINS 2-finger scroll and 2-finger right-click tap
const tpEl = makeFakeElement();
const tpSent = [];
const tpEngine = new UnifiedGestureEngine({
  element: tpEl,
  surface: 'trackpad',
  getConnected: () => true,
  send: (msg) => { tpSent.push(msg); return true; },
});
tpEl.emit('touchstart', ev([{ clientX: 100, clientY: 100 }, { clientX: 160, clientY: 100 }]));
tpEl.emit('touchmove', ev([{ clientX: 100, clientY: 150 }, { clientX: 160, clientY: 150 }]));
flushRaf();
tpEl.emit('touchend', ev([], [{ clientX: 100, clientY: 150 }, { clientX: 160, clientY: 150 }]));
assert.ok(tpSent.some((m) => m.t === 'scroll'), 'trackpad surface must keep 2-finger scroll');

tpSent.length = 0;
tpEl.emit('touchstart', ev([{ clientX: 100, clientY: 100 }, { clientX: 160, clientY: 100 }]));
tpEl.emit('touchend', ev([], [{ clientX: 100, clientY: 100 }, { clientX: 160, clientY: 100 }]));
assert.ok(tpSent.some((m) => m.t === 'click' && m.btn === 'right'), 'trackpad surface must keep 2-finger right-click');
tpEngine.destroy();
"""
    proc = _run_node(js)
    assert proc.returncode == 0, f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"

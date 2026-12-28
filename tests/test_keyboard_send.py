"""Regression tests for keyboard Send button, Live/Soan modes, and Unicode NFC Telex diff."""

from __future__ import annotations

import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def _run_node(script: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=False,
    )


def test_compute_live_diff_vietnamese_telex_nfc_and_emoji():
    """computeLiveDiff must normalize NFC and diff by Unicode code points, not UTF-16."""
    js = r"""
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeLiveDiff } from './web/modules/keyboard.js';

const appSrc = fs.readFileSync('./web/app.js', 'utf8');
assert.match(appSrc, /export\s*\{\s*computeLiveDiff\s*\}/, 'web/app.js must re-export computeLiveDiff');

// 1. Vietnamese Telex sequence: tie -> tiê -> tiếp
let d = computeLiveDiff('tie', 'tiê');
assert.equal(d.changed, true);
assert.equal(d.backspaces, 1);
assert.equal(d.added, 'ê');

d = computeLiveDiff('tiê', 'tiếp');
assert.equal(d.changed, true);
assert.equal(d.backspaces, 1);
assert.equal(d.added, 'ếp');

// 2. Vietnamese Telex tone replacement: tuc -> tục
d = computeLiveDiff('tuc', 'tục');
assert.equal(d.changed, true);
assert.equal(d.backspaces, 2);
assert.equal(d.added, 'ục');

// 3. NFD vs NFC equivalence (no spurious backspace/append)
d = computeLiveDiff('tie\u0302', 'tiê');
assert.equal(d.changed, false);
assert.equal(d.backspaces, 0);
assert.equal(d.added, '');

// 4. NFD input normalized cleanly to NFC
d = computeLiveDiff('tie', 'tie\u0302\u0301p');
assert.equal(d.changed, true);
assert.equal(d.backspaces, 1);
assert.equal(d.added, 'ếp');

// 5. Emoji surrogate pair deletion must emit 1 backspace, NOT 2 UTF-16 code units
d = computeLiveDiff('a👍', 'a');
assert.equal(d.changed, true);
assert.equal(d.backspaces, 1);
assert.equal(d.added, '');

// 6. Emoji replacement
d = computeLiveDiff('a👍', 'a🔥');
assert.equal(d.changed, true);
assert.equal(d.backspaces, 1);
assert.equal(d.added, '🔥');

// 7. No-op identical ASCII
d = computeLiveDiff('hello', 'hello');
assert.equal(d.changed, false);
assert.equal(d.backspaces, 0);
assert.equal(d.added, '');
"""
    proc = _run_node(js)
    assert proc.returncode == 0, proc.stderr


def test_keyboard_send_handlers_live_soan_offline_and_ios_focus():
    """Exercise real #kb-send-btn / #kb-send-enter-btn / #kb-live-toggle handlers in web/app.js."""
    js = r"""
import assert from 'node:assert/strict';

class FakeClassList {
  constructor() { this._set = new Set(); }
  add(...names) { names.forEach((n) => this._set.add(n)); }
  remove(...names) { names.forEach((n) => this._set.delete(n)); }
  contains(n) { return this._set.has(n); }
  toggle(n, force) {
    if (force === undefined) {
      if (this._set.has(n)) { this._set.delete(n); return false; }
      this._set.add(n); return true;
    }
    if (force) this._set.add(n); else this._set.delete(n);
    return Boolean(force);
  }
}

class FakeElement {
  constructor(id = '') {
    this.id = id;
    this.value = '';
    this.textContent = '';
    this.innerHTML = '';
    this.placeholder = '';
    this.dataset = {};
    this.style = {};
    this.attrs = {};
    this.options = [];
    this.checked = false;
    this.disabled = false;
    this.focused = false;
    this.classList = new FakeClassList();
    this._listeners = new Map();
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener() {}
  dispatch(type, extra = {}) {
    let defaultPrevented = false;
    const ev = {
      type,
      target: this,
      preventDefault() { defaultPrevented = true; },
      stopPropagation() {},
      get defaultPrevented() { return defaultPrevented; },
      ...extra,
    };
    for (const fn of this._listeners.get(type) || []) {
      fn(ev);
    }
    return ev;
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k]; }
  focus() { this.focused = true; }
  blur() { this.focused = false; }
  closest() { return null; }
  appendChild() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
}

const elements = new Map();
const getEl = (id) => {
  if (!elements.has(id)) elements.set(id, new FakeElement(id));
  return elements.get(id);
};

const modBtnCmd = new FakeElement('mod-cmd');
modBtnCmd.dataset = { mod: 'cmd' };
modBtnCmd.closest = (sel) => (sel === '[data-mod]' ? modBtnCmd : null);

const docListeners = new Map();
globalThis.document = {
  visibilityState: 'visible',
  getElementById: getEl,
  createElement: (tag) => new FakeElement(tag),
  querySelectorAll: (sel) => {
    if (sel === '[data-mod]') return [modBtnCmd];
    return [];
  },
  addEventListener: (t, fn) => {
    if (!docListeners.has(t)) docListeners.set(t, []);
    docListeners.get(t).push(fn);
  },
  body: { classList: new FakeClassList() },
};

const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
};
storage.set('macremote_token', 'test-token-123');

globalThis.location = {
  hash: '',
  pathname: '/',
  search: '',
  protocol: 'https:',
  host: 'mac.example.ts.net',
  origin: 'https://mac.example.ts.net',
  reload() {},
};
globalThis.history = { replaceState() {} };
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
};
globalThis.performance = globalThis.performance || { now: () => Date.now() };
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });

const sent = [];
let activeWS = null;
class FakeWS {
  static OPEN = 1;
  static CLOSED = 3;
  constructor() {
    this.readyState = FakeWS.OPEN;
    activeWS = this;
  }
  send(raw) {
    const msg = JSON.parse(raw);
    sent.push(msg);
  }
  close() {
    this.readyState = FakeWS.CLOSED;
  }
}
globalThis.WebSocket = FakeWS;

await import('./web/app.js');
await new Promise((r) => setTimeout(r, 10));

// Authenticate WS so sendWS returns true
assert.ok(activeWS, 'WebSocket should be created');
activeWS.onopen();
assert.equal(sent[0].t, 'auth');
sent.length = 0;
activeWS.onmessage({ data: JSON.stringify({ t: 'auth_ok', protocol: 1 }) });
// auth_ok triggers an initial latency ping for Mac telemetry; clear before keyboard assertions.
assert.equal(sent[0].t, 'ping');
assert.equal(typeof sent[0].c, 'number');
sent.length = 0;

const input = getEl('kb-text-input');
const sendBtn = getEl('kb-return-btn');
const sendEnterBtn = getEl('kb-send-no-enter');
const liveToggle = getEl('kb-live-toggle');
const hud = getEl('gesture-hud');

// 1. pointerdown & mousedown prevent blur on send/text-only/live buttons
for (const btn of [sendBtn, sendEnterBtn, liveToggle]) {
  assert.equal(btn.dispatch('pointerdown').defaultPrevented, true, `${btn.id} pointerdown must preventDefault`);
  assert.equal(btn.dispatch('mousedown').defaultPrevented, true, `${btn.id} mousedown must preventDefault`);
}

// 2. Default mode is Soạn (not Live); typing does NOT auto-send
assert.equal(liveToggle.textContent, 'Soạn');
input.value = 'tie\u0302\u0301p tục';
input.dispatch('input', { isComposing: false });
await new Promise((r) => setTimeout(r, 80));
assert.equal(sent.length, 0);

// 3. Soạn mode: Send button (#kb-send-btn) sends whole NFC string + Enter
sendBtn.dispatch('click');
assert.deepEqual(sent, [{ t: 'text', value: 'tiếp tục', enter: true, direct: false }]);
assert.equal(input.value, '');
assert.equal(hud.textContent, 'Đã gửi + Enter');

// 4. Soạn mode: empty Send sends Return + HUD
sent.length = 0;
sendBtn.dispatch('click');
assert.deepEqual(sent, [{ t: 'key', key: 'return', mods: [] }]);
assert.equal(hud.textContent, 'Đã gửi Enter');

// 5. Soạn mode: Chữ button (#kb-send-enter-btn) sends text only (no Enter) and warns if empty
sent.length = 0;
sendEnterBtn.dispatch('click');
assert.equal(sent.length, 0);
assert.equal(hud.textContent, 'Ô nhập đang trống');
input.value = 'chỉ chữ';
sendEnterBtn.dispatch('click');
assert.deepEqual(sent, [{ t: 'text', value: 'chỉ chữ', enter: false, direct: false }]);
assert.equal(input.value, '');
assert.equal(hud.textContent, 'Đã gửi');

// 6. Secure focus_hint opens drawer, switches input to password, and sends direct:true
const drawer = getEl('keyboard-drawer');
drawer.classList.add('hidden');
activeWS.onmessage({ data: JSON.stringify({ t: 'focus_hint', is_text: true, secure: true, locked: false }) });
assert.equal(drawer.classList.contains('hidden'), false);
assert.equal(input.type, 'password');
sent.length = 0;
input.value = 'pw123';
sendBtn.dispatch('click');
assert.deepEqual(sent, [{ t: 'text', value: 'pw123', enter: true, direct: true }]);
assert.equal(input.type, 'text');

// 7. Modifier held + 1 char + Chữ button
sent.length = 0;
getEl('keyboard-drawer').dispatch('click', { target: modBtnCmd });
input.value = 's';
sendEnterBtn.dispatch('click');
assert.deepEqual(sent, [{ t: 'key', key: 's', mods: ['cmd'] }]);
assert.equal(input.value, '');
assert.equal(hud.textContent, 'Đã gửi phím tắt');

// 8. Switch to Live (Trực tiếp) mode
sent.length = 0;
liveToggle.dispatch('click');
assert.equal(liveToggle.textContent, 'Trực tiếp');
assert.equal(input.value, '');

// 9. Live mode: rapid Vietnamese Telex input is debounced; Chữ button flushes immediately without Enter
input.value = 'tie';
input.dispatch('input', { isComposing: false });
input.value = 'tiê';
input.dispatch('input', { isComposing: false });
input.value = 'tiếp';
input.dispatch('input', { isComposing: false });
assert.equal(sent.length, 0, 'Rapid Telex bursts should be debounced');
sendEnterBtn.dispatch('click');
assert.deepEqual(sent, [
  { t: 'text', value: 'tiếp', backspaces: 0, enter: false, direct: false },
]);
assert.equal(input.value, '');
assert.equal(hud.textContent, 'Đã gửi');

// 10. Live mode: already synced text -> Chữ clears buffer & shows "Đã đồng bộ sang Mac"
sent.length = 0;
input.value = 'tie ';
input.dispatch('input', { isComposing: false });
assert.deepEqual(sent, [
  { t: 'text', value: 'tie ', backspaces: 0, enter: false, direct: true },
]);
sent.length = 0;
sendEnterBtn.dispatch('click');
assert.equal(sent.length, 0);
assert.equal(input.value, '');
assert.equal(hud.textContent, 'Đã đồng bộ sang Mac');

// 11. Live mode: composing Telex flushed on Send (Gửi = + Enter)
sent.length = 0;
input.dispatch('compositionstart');
input.value = 'tuc';
input.dispatch('input', { isComposing: true });
assert.equal(sent.length, 0);
input.value = 'tục';
input.dispatch('input', { isComposing: true });
assert.equal(sent.length, 0);
sendBtn.dispatch('click');
assert.deepEqual(sent, [
  { t: 'text', value: 'tục', backspaces: 0, enter: false, direct: false },
  { t: 'key', key: 'return', mods: [] },
]);
assert.equal(input.value, '');
assert.equal(hud.textContent, 'Đã gửi + Enter');

// 12. Live mode: debounced sync fires after debounce window
sent.length = 0;
input.value = 'ok';
input.dispatch('input', { isComposing: false });
assert.equal(sent.length, 0);
await new Promise((r) => setTimeout(r, 80));
assert.deepEqual(sent, [
  { t: 'text', value: 'ok', backspaces: 0, enter: false, direct: true },
]);
input.value = 'o\u0302k'; // NFD replacement
input.dispatch('compositionend');
assert.equal(sent.length, 2);
assert.equal(sent[1].backspaces, 2);
assert.equal(sent[1].value, 'ôk');

// 13. Offline WS keeps text in input and shows error HUD
liveToggle.dispatch('click'); // back to Soạn
sent.length = 0;
activeWS.readyState = FakeWS.CLOSED;
input.value = 'giữ lại';
sendBtn.dispatch('click');
assert.equal(input.value, 'giữ lại');
assert.equal(hud.textContent, 'Chưa kết nối tới Mac');
assert.equal(hud.classList.contains('error'), true);

process.exit(0);
"""
    proc = _run_node(js)
    assert proc.returncode == 0, f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"


def test_keyboard_send_css_touch_action():
    """Keyboard accessory controls should disable double-tap delay on iOS Safari."""
    kb_css = (REPO_ROOT / "web" / "screens" / "keyboard.css").read_text(encoding="utf-8")
    assert "touch-action: manipulation;" in kb_css
    assert ".kb-input-action" in kb_css
    assert ".kb-grid-row .ui-key" in kb_css


def test_focus_hint_and_ibeam_backend_contract():
    """Dry-run cursor shape includes is_ibeam and get_focus_info reports text/secure fields."""
    from daemon.input_ctrl import InputController

    ctrl = InputController(dry_run=True)
    shape = ctrl.get_cursor_shape()
    assert shape is not None and "is_ibeam" in shape
    focus = ctrl.get_focus_info()
    assert focus == {"is_text": False, "secure": False, "role": "", "locked": False}

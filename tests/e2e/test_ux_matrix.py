"""Comprehensive Playwright E2E test matrix for MacRemote UX/UI overhaul."""

from __future__ import annotations

import re
import time
from collections.abc import Callable
from typing import Any

import pytest

from tests.e2e.conftest import MockServerHandle

VIEWPORTS: list[dict[str, Any]] = [
    {"name": "SE_375x667", "width": 375, "height": 667, "sat": 0, "sab": 0},
    {"name": "iPhone15_390x844_safe", "width": 390, "height": 844, "sat": 47, "sab": 34},
    {"name": "iPhone15Pro_393x852_safe", "width": 393, "height": 852, "sat": 59, "sab": 34},
    {"name": "Phone_390x844", "width": 390, "height": 844, "sat": 0, "sab": 0},
    {"name": "PhoneMax_430x932", "width": 430, "height": 932, "sat": 0, "sab": 0},
    {"name": "Landscape_844x390", "width": 844, "height": 390, "sat": 0, "sab": 0},
]

CONTRAST_CHECK_JS = r"""
() => {
  function parseColor(str) {
    if (!str) return null;
    const m = str.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/);
    if (!m) return null;
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] === undefined ? 1 : Number(m[4]),
    };
  }

  function blend(fg, bg) {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
      g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
      b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
      a,
    };
  }

  function effectiveBg(el) {
    const layers = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const col = parseColor(getComputedStyle(cur).backgroundColor);
      if (col && col.a > 0) {
        layers.push(col);
        if (col.a >= 0.999) break;
      }
      cur = cur.parentElement;
    }
    const rootBg = parseColor(getComputedStyle(document.body).backgroundColor)
      || parseColor(getComputedStyle(document.documentElement).backgroundColor)
      || { r: 0, g: 0, b: 0, a: 1 };
    let acc = rootBg.a > 0 ? { ...rootBg, a: 1 } : { r: 0, g: 0, b: 0, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) {
      acc = blend(layers[i], acc);
    }
    return acc;
  }

  function luminance({ r, g, b }) {
    const toLin = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
  }

  function ratio(fg, bg) {
    const l1 = luminance(fg);
    const l2 = luminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function checkEl(el, label) {
    if (!el) return null;
    const cs = getComputedStyle(el);
    const fgRaw = parseColor(cs.color);
    if (!fgRaw) return null;
    const bg = effectiveBg(el);
    const fg = fgRaw.a < 1 ? blend(fgRaw, bg) : fgRaw;
    return { label, ratio: Number(ratio(fg, bg).toFixed(2)), fg: cs.color, bg };
  }

  const results = [];
  const hint = checkEl(document.getElementById('trackpad-hint'), '#trackpad-hint');
  if (hint) results.push(hint);

  const primaryBtn = document.querySelector('#view-control .btn.primary, .btn.primary');
  const prim = checkEl(primaryBtn, '.btn.primary');
  if (prim) results.push(prim);

  for (const keyEl of document.querySelectorAll('#keyboard-drawer .kb-key')) {
    const r = checkEl(keyEl, `kb-key:${keyEl.textContent?.trim()}`);
    if (r) results.push(r);
    if (results.length >= 12) break;
  }
  return results;
}
"""


def _wait_for_ws_msg(
    mock_server: MockServerHandle,
    predicate: Callable[[dict[str, Any]], bool],
    *,
    timeout_sec: float = 3.0,
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        for msg in mock_server.ws_messages():
            if predicate(msg):
                return msg
        time.sleep(0.05)
    raise AssertionError(f"Timed out waiting for WS message. Got: {mock_server.ws_messages()}")


def _dispatch_touch_tap(page: Any, selector: str, *, hold_ms: int = 40) -> None:
    page.evaluate(
        """async ([sel, holdMs]) => {
            const el = document.querySelector(sel);
            if (!el) throw new Error(`Element not found: ${sel}`);
            const rect = el.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            const makeTouch = () => new Touch({
                identifier: 1,
                target: el,
                clientX: x,
                clientY: y,
                pageX: x,
                pageY: y,
            });
            const t = makeTouch();
            el.dispatchEvent(new TouchEvent('touchstart', {
                bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t]
            }));
            await new Promise((r) => setTimeout(r, holdMs));
            el.dispatchEvent(new TouchEvent('touchend', {
                bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t]
            }));
        }""",
        [selector, hold_ms],
    )


def _dispatch_pointer_tap(page: Any, selector: str, *, hold_ms: int = 40) -> None:
    page.evaluate(
        """async ([sel, holdMs]) => {
            const el = document.querySelector(sel);
            if (!el) throw new Error(`Element not found: ${sel}`);
            const rect = el.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            const opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'touch', isPrimary: true };
            el.dispatchEvent(new PointerEvent('pointerdown', opts));
            await new Promise((r) => setTimeout(r, holdMs));
            el.dispatchEvent(new PointerEvent('pointerup', opts));
            if (holdMs < 300) {
                el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
            }
        }""",
        [selector, hold_ms],
    )


# ---------------------------------------------------------------------------
# Viewport Matrix (6 viewports)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("vp", VIEWPORTS, ids=[v["name"] for v in VIEWPORTS])
def test_viewport_matrix_layout_and_accessibility(
    make_page: Callable[..., Any],
    vp: dict[str, Any],
) -> None:
    page = make_page(
        viewport={"width": vp["width"], "height": vp["height"]},
        safe_top=vp["sat"],
        safe_bottom=vp["sab"],
    )

    # Switch to Trackpad mode if mode switcher exists
    mode_btn = page.locator("[data-control-mode='trackpad'], #btn-mode-trackpad")
    if mode_btn.count() > 0 and mode_btn.first.is_visible():
        mode_btn.first.click()
        page.wait_for_timeout(150)

    # 1. On 375x667 in Trackpad mode, #trackpad height >= 55% viewport height (>= 366px)
    if vp["width"] == 375 and vp["height"] == 667:
        tp_box = page.locator("#trackpad").bounding_box()
        assert tp_box is not None, "#trackpad must be visible"
        assert tp_box["height"] >= vp["height"] * 0.55, (
            f"#trackpad height {tp_box['height']:.1f}px < 55% of {vp['height']}px "
            f"({vp['height'] * 0.55:.1f}px)"
        )

    # 2. Mouse buttons visible and NOT occluded by .tabbar
    for btn_id in ("#btn-left-click", "#btn-right-click", "#btn-drag-lock"):
        btn = page.locator(btn_id)
        assert btn.is_visible(), f"{btn_id} must be visible on {vp['name']}"
        occluded = page.evaluate(
            """(sel) => {
                const el = document.querySelector(sel);
                const tabbar = document.querySelector('.tabbar');
                if (!el) return 'missing';
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) return 'zero-size';
                if (r.top < 0 || r.left < 0 || r.right > window.innerWidth || r.bottom > window.innerHeight) {
                    return `outside-viewport:${JSON.stringify(r)}`;
                }
                if (tabbar) {
                    const tr = tabbar.getBoundingClientRect();
                    const overlaps = !(r.right <= tr.left || r.left >= tr.right || r.bottom <= tr.top || r.top >= tr.bottom);
                    if (overlaps) return `overlaps-tabbar:${r.bottom}>${tr.top}`;
                }
                const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                if (!hit || (!el.contains(hit) && hit !== el)) {
                    return `occluded-by:${hit ? hit.tagName + '#' + hit.id + '.' + hit.className : 'null'}`;
                }
                return null;
            }""",
            btn_id,
        )
        assert occluded is None, f"{btn_id} layout failure on {vp['name']}: {occluded}"

    # 3. Zero touch targets < 44px for visible interactive buttons in #view-control
    small_targets = page.evaluate(
        """() => {
            const bad = [];
            const root = document.getElementById('view-control');
            if (!root) return ['missing-#view-control'];
            for (const el of root.querySelectorAll('button, select')) {
                const cs = getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden' || el.classList.contains('hidden')) continue;
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                if (r.height < 43.5 || r.width < 43.5) {
                    bad.push(`${el.id || el.className || el.textContent?.trim()}:${r.width.toFixed(1)}x${r.height.toFixed(1)}`);
                }
            }
            return bad;
        }"""
    )
    assert not small_targets, f"Touch targets < 44px on {vp['name']}: {small_targets}"

    # 4. Text contrast >= 4.5:1 for #trackpad-hint, .btn.primary, and keyboard key labels
    page.locator("#btn-kb-toggle").click()
    page.wait_for_timeout(100)
    contrast_results = page.evaluate(CONTRAST_CHECK_JS)
    page.locator("#kb-close-btn").click()
    low_contrast = [item for item in contrast_results if item["ratio"] < 4.5]
    assert not low_contrast, f"Contrast < 4.5:1 on {vp['name']}: {low_contrast}"

    # 5. Fullscreen floating toolbar: switch to screen mode first, then check #ft-exit & #btn-fullscreen-screen
    screen_mode_btn = page.locator("[data-mode='screen'], #btn-mode-screen")
    if screen_mode_btn.count() > 0 and screen_mode_btn.first.is_visible():
        screen_mode_btn.first.click()
        page.wait_for_timeout(150)
    page.locator("#btn-fullscreen-screen").click()
    page.wait_for_timeout(150)
    assert page.locator("#floating-toolbar").is_visible(), (
        "#floating-toolbar must show in fullscreen"
    )
    assert not page.locator("#btn-fullscreen-screen").is_visible(), (
        "#btn-fullscreen-screen must be hidden while fullscreen is active"
    )
    ft_exit_box = page.locator("#ft-exit").bounding_box()
    assert ft_exit_box is not None, "#ft-exit must be visible in fullscreen"
    assert ft_exit_box["x"] + ft_exit_box["width"] <= vp["width"] + 0.5, (
        f"#ft-exit overflows viewport horizontally on {vp['name']}: "
        f"right={ft_exit_box['x'] + ft_exit_box['width']:.1f} > {vp['width']}"
    )
    page.locator("#ft-exit").click()


# ---------------------------------------------------------------------------
# P0 Fixes
# ---------------------------------------------------------------------------


def test_p0_close_keyboard_releases_cmd_modifier(
    app_page: Any, mock_server: MockServerHandle
) -> None:
    app_page.locator("#btn-screen-kb").click()
    cmd_btn = app_page.locator("#keyboard-drawer [data-mod='cmd']")
    cmd_btn.click()
    assert cmd_btn.evaluate("el => el.classList.contains('active')")

    # Close drawer -> must release Cmd modifier
    app_page.locator("#kb-close-btn").click()
    mock_server.clear()

    # Reopen and type 'q' -> must NOT send mods: ["cmd"]
    app_page.locator("#btn-screen-kb").click()
    assert not cmd_btn.evaluate("el => el.classList.contains('active')")
    app_page.locator("#kb-text-input").fill("q")
    app_page.wait_for_timeout(200)

    bad = [
        m
        for m in mock_server.ws_messages()
        if m.get("t") == "key" and m.get("key") == "q" and "cmd" in (m.get("mods") or [])
    ]
    assert not bad, f"Cmd modifier leaked after closing keyboard drawer: {bad}"


def test_p0_secure_focus_hint_switches_password_even_when_auto_kb_off(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    page = make_page(auto_keyboard=False)
    mock_server.push_ws({"t": "focus_hint", "is_text": True, "secure": True, "locked": False})
    page.wait_for_function(
        "() => document.getElementById('kb-text-input')?.type === 'password'",
        timeout=3000,
    )
    assert page.locator("#kb-text-input").get_attribute("type") == "password"


def test_p0_drag_lock_left_click_sends_up_and_clears_ui(
    app_page: Any, mock_server: MockServerHandle
) -> None:
    app_page.locator("#btn-mode-trackpad").click()
    app_page.wait_for_timeout(120)
    drag_btn = app_page.locator("#btn-drag-lock")
    drag_btn.click()
    _wait_for_ws_msg(mock_server, lambda m: m.get("t") == "down")
    assert drag_btn.evaluate("el => el.classList.contains('active')")

    app_page.locator("#btn-left-click").click()
    _wait_for_ws_msg(mock_server, lambda m: m.get("t") == "up")
    assert not drag_btn.evaluate("el => el.classList.contains('active')")


def test_p0_cmd_q_requires_hold_in_quick_sheet(
    app_page: Any, mock_server: MockServerHandle
) -> None:
    sheet_toggle = app_page.locator(
        "#btn-quick-open, #btn-quick-toggle, [data-open-sheet='sheet-quick'], [aria-controls='sheet-quick']"
    )
    if sheet_toggle.count() > 0 and sheet_toggle.first.is_visible():
        sheet_toggle.first.click()
        app_page.wait_for_timeout(150)

    sheet = app_page.locator("#sheet-quick")
    assert sheet.count() > 0, "#sheet-quick must exist in DOM"
    if not sheet.is_visible():
        app_page.evaluate(
            "() => document.getElementById('sheet-quick')?.classList.remove('hidden')"
        )

    cmd_q_sel = "#sheet-quick [data-combo='q:cmd']"
    assert app_page.locator(cmd_q_sel).is_visible(), "⌘Q chip must be visible in #sheet-quick"

    # Short tap (<200ms) MUST NOT fire ⌘Q
    mock_server.clear()
    _dispatch_pointer_tap(app_page, cmd_q_sel, hold_ms=100)
    app_page.wait_for_timeout(250)
    short_hits = [
        m
        for m in mock_server.ws_messages()
        if m.get("t") == "key" and m.get("key") == "q" and "cmd" in (m.get("mods") or [])
    ]
    assert not short_hits, f"⌘Q must NOT fire on short tap: {short_hits}"

    # Long hold (>=650ms) MUST fire ⌘Q
    _dispatch_pointer_tap(app_page, cmd_q_sel, hold_ms=750)
    msg = _wait_for_ws_msg(
        mock_server,
        lambda m: m.get("t") == "key" and m.get("key") == "q" and "cmd" in (m.get("mods") or []),
    )
    assert msg["key"] == "q"


# ---------------------------------------------------------------------------
# P1 Fixes
# ---------------------------------------------------------------------------


def _enable_direct_screen_mode(page: Any) -> None:
    page.locator("#btn-mode-screen").click()
    page.wait_for_timeout(120)
    page.locator("#btn-stream-cta").click()
    page.wait_for_function(
        "() => { const img = document.getElementById('screen-jpeg'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }",
        timeout=8000,
    )
    # Enter fullscreen and ensure direct mode is active
    page.locator("#btn-fullscreen-screen").click()
    page.wait_for_timeout(150)
    ft_mode = page.locator("#ft-click-mode")
    if "Trackpad" in (ft_mode.text_content() or ""):
        ft_mode.click()
        page.wait_for_timeout(100)


def test_p1_direct_mode_double_tap_sends_single_count_2(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    app_page = make_page(allow_console_errors=True)
    _enable_direct_screen_mode(app_page)
    mock_server.clear()

    _dispatch_touch_tap(app_page, "#screen-stage", hold_ms=30)
    app_page.wait_for_timeout(90)
    _dispatch_touch_tap(app_page, "#screen-stage", hold_ms=30)
    app_page.wait_for_timeout(400)

    clicks = [m for m in mock_server.ws_messages() if m.get("t") == "click"]
    assert len(clicks) == 1 and clicks[0].get("count") == 2, (
        f"Expected single click with count=2, got: {clicks}"
    )


def test_p1_direct_mode_long_press_sends_right_click(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    app_page = make_page(allow_console_errors=True)
    _enable_direct_screen_mode(app_page)
    mock_server.clear()

    _dispatch_touch_tap(app_page, "#screen-stage", hold_ms=650)
    msg = _wait_for_ws_msg(
        mock_server,
        lambda m: m.get("t") == "click" and m.get("btn") == "right",
    )
    assert msg["btn"] == "right"


def test_p1_close_kb_preserves_normal_draft_clears_password_draft(
    app_page: Any, mock_server: MockServerHandle
) -> None:
    # Normal text draft preserved
    app_page.locator("#btn-screen-kb").click()
    app_page.locator("#kb-text-input").fill("xin chao mac")
    app_page.locator("#kb-close-btn").click()
    app_page.locator("#btn-screen-kb").click()
    assert app_page.locator("#kb-text-input").input_value() == "xin chao mac"

    # Password draft cleared when secure: true
    mock_server.push_ws({"t": "focus_hint", "is_text": True, "secure": True, "locked": False})
    app_page.wait_for_function(
        "() => document.getElementById('kb-text-input')?.type === 'password'",
        timeout=3000,
    )
    app_page.locator("#kb-text-input").fill("secret-pw")
    app_page.locator("#kb-close-btn").click()
    app_page.locator("#btn-screen-kb").click()
    assert app_page.locator("#kb-text-input").input_value() == ""


def test_p1_cmd_hotkey_does_not_append_to_existing_draft(
    app_page: Any, mock_server: MockServerHandle
) -> None:
    app_page.locator("#btn-screen-kb").click()
    inp = app_page.locator("#kb-text-input")
    inp.fill("hello ")
    app_page.locator("#keyboard-drawer [data-mod='cmd']").click()
    mock_server.clear()

    # Type 'a' while Cmd is active and draft already has text
    inp.type("a")
    msg = _wait_for_ws_msg(
        mock_server,
        lambda m: m.get("t") == "key" and m.get("key") == "a" and "cmd" in (m.get("mods") or []),
    )
    assert msg == {"t": "key", "key": "a", "mods": ["cmd"]}
    assert inp.input_value() == "hello "


def test_p1_initial_focus_hint_does_not_auto_open_keyboard(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    page = make_page(auto_keyboard=True)
    mock_server.push_ws(
        {"t": "focus_hint", "is_text": True, "secure": False, "locked": False, "initial": True}
    )
    page.wait_for_timeout(300)
    assert page.locator("#keyboard-drawer").evaluate("el => el.classList.contains('hidden')"), (
        "Initial focus_hint must NOT auto-open keyboard drawer"
    )


def test_p1_offline_disconnect_shows_banner_and_touch_hud(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    page = make_page(allow_console_errors=True)
    mock_server.disconnect_ws()
    page.wait_for_function(
        "() => !document.getElementById('banner-offline')?.classList.contains('hidden')",
        timeout=4000,
    )
    _dispatch_touch_tap(page, "#trackpad", hold_ms=30)
    page.wait_for_function(
        "() => document.getElementById('gesture-hud')?.textContent.trim().length > 0",
        timeout=3000,
    )


def test_p1_confirm_logout_clears_token_stops_reconnect_keeps_pin_input(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    page = make_page(allow_console_errors=True)
    page.locator(".tab-btn[data-tab='settings']").click()
    page.locator("#settings-subnav [data-settings-tab='diagnostics']").click()
    page.locator("#btn-logout-token").click()

    confirm_modal = page.locator("#modal-confirm-logout")
    assert confirm_modal.is_visible(), "#modal-confirm-logout must open on logout click"
    confirm_modal.locator(".btn.danger, [data-confirm-logout], button[type='submit']").first.click()

    page.wait_for_function(
        "() => !localStorage.getItem('macremote_token')",
        timeout=3000,
    )
    pin_input = page.locator("#input-pair-code")
    assert pin_input.is_visible()
    pin_input.fill("1234")
    page.wait_for_timeout(1500)
    assert pin_input.input_value() == "1234", "Auto-reconnect must NOT wipe PIN being typed"
    assert mock_server.messages()["ws_clients"] == 0, "Logout must stop WS auto-reconnect"


# ---------------------------------------------------------------------------
# P2 & Phase 2–4 Features
# ---------------------------------------------------------------------------


def test_p2_natural_scroll_persists_and_matches_direction(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    page = make_page()
    page.locator(".tab-btn[data-tab='settings']").click()
    page.locator("#settings-subnav [data-settings-tab='trackpad']").click()
    chk = page.locator("#chk-natural-override")
    # Toggle natural scroll off and verify persistence across reload
    before = chk.is_checked()
    chk.click()
    page.wait_for_timeout(100)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => document.getElementById('conn-dot')?.classList.contains('online')",
        timeout=8000,
    )
    page.locator(".tab-btn[data-tab='settings']").click()
    page.locator("#settings-subnav [data-settings-tab='trackpad']").click()
    assert page.locator("#chk-natural-override").is_checked() is (not before)

    # Return to control (trackpad mode) and verify scroll works on trackpad
    page.locator(".tab-btn[data-tab='control']").click()
    page.locator("#btn-mode-trackpad").click()
    page.wait_for_timeout(120)
    mock_server.clear()
    page.evaluate(
        """() => {
            const el = document.getElementById('trackpad');
            const r = el.getBoundingClientRect();
            const mk = (id, y) => new Touch({ identifier: id, target: el, clientX: r.left + r.width/2 + (id*20), clientY: y, pageX: r.left + r.width/2 + (id*20), pageY: y });
            const t1a = mk(1, r.top + 80), t2a = mk(2, r.top + 80);
            el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t1a, t2a], targetTouches: [t1a, t2a], changedTouches: [t1a, t2a] }));
            const t1b = mk(1, r.top + 160), t2b = mk(2, r.top + 160);
            el.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [t1b, t2b], targetTouches: [t1b, t2b], changedTouches: [t1b, t2b] }));
            el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t1b, t2b] }));
        }"""
    )
    scroll_msg = _wait_for_ws_msg(mock_server, lambda m: m.get("t") == "scroll")
    assert scroll_msg.get("dy", 0) != 0


def test_p2_cmd_plus_left_click_sends_mods_and_auto_releases(
    app_page: Any, mock_server: MockServerHandle
) -> None:
    app_page.locator("#btn-mode-trackpad").click()
    app_page.wait_for_timeout(120)
    cmd_btn = app_page.locator(".mod-bar [data-mod='cmd']")
    cmd_btn.click()
    assert cmd_btn.evaluate("el => el.classList.contains('active')")

    mock_server.clear()
    app_page.locator("#btn-left-click").click()
    msg = _wait_for_ws_msg(
        mock_server,
        lambda m: m.get("t") == "click" and m.get("btn") == "left",
    )
    assert "cmd" in (msg.get("mods") or []), f"Expected cmd mod on click, got {msg}"
    assert not cmd_btn.evaluate("el => el.classList.contains('active')"), (
        "One-shot Cmd must auto-release after click"
    )


def test_p2_unlock_button_visibility_follows_lock_state(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    mock_server.set_state(unlock_enabled=True, screen_locked=False)
    page = make_page()
    page.locator(".tab-btn[data-tab='settings']").click()
    assert not page.locator("#btn-unlock-open").is_visible(), (
        "#btn-unlock-open must be hidden when screen_locked is false"
    )

    mock_server.set_state(unlock_enabled=True, screen_locked=True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => document.getElementById('conn-dot')?.classList.contains('online')",
        timeout=8000,
    )
    page.locator(".tab-btn[data-tab='settings']").click()
    assert page.locator("#btn-unlock-open").is_visible(), (
        "#btn-unlock-open must be visible when unlock_enabled && screen_locked"
    )


def test_phase_shortcuts_svg_icons_and_separate_buttons(app_page: Any) -> None:
    app_page.locator(".tab-btn[data-tab='shortcuts']").click()
    app_page.wait_for_selector("#shortcuts-grid svg", timeout=3000)

    structure = app_page.evaluate(
        """() => {
            const grid = document.getElementById('shortcuts-grid');
            const svgs = grid.querySelectorAll('svg').length;
            const nestedButtons = grid.querySelectorAll('button button').length;
            const clickableSpanInBtn = grid.querySelectorAll('button span[data-pin]').length;
            return { svgs, nestedButtons, clickableSpanInBtn };
        }"""
    )
    assert structure["svgs"] > 0, "Shortcuts must render inline <svg> icons"
    assert structure["nestedButtons"] == 0, "Must not nest <button> inside <button>"
    assert structure["clickableSpanInBtn"] == 0, (
        "Pin action must be a separate button, not a clickable <span> inside run <button>"
    )


def test_phase_settings_subnav_four_sections(app_page: Any) -> None:
    app_page.locator(".tab-btn[data-tab='settings']").click()
    subnav = app_page.locator("#settings-subnav")
    assert subnav.is_visible(), "#settings-subnav must be visible in Settings tab"
    for section in ("power", "trackpad", "diagnostics", "automation"):
        btn = subnav.locator(f"[data-section='{section}'], [data-settings-tab='{section}']")
        assert btn.count() > 0, f"Missing settings subnav section button: {section}"


def test_phase_aria_roles_and_states(app_page: Any) -> None:
    # Toggle buttons expose aria-pressed
    for sel in ("#btn-drag-lock", "#btn-cursor-toggle", "#btn-stats-toggle"):
        val = app_page.locator(sel).get_attribute("aria-pressed")
        assert val in ("true", "false"), f"{sel} must expose aria-pressed (got {val!r})"

    # Dialogs expose role="dialog" (open pairing modal via Cài đặt > Chẩn đoán)
    app_page.locator(".tabbar [data-tab='settings']").click()
    app_page.locator("#settings-subnav [data-settings-tab='diagnostics']").click()
    app_page.locator("#btn-pair-open").click()
    assert app_page.locator("#modal-pair").get_attribute("role") == "dialog"
    app_page.locator("#btn-pair-cancel").click()

    # Gesture HUD exposes live region semantics
    hud = app_page.locator("#gesture-hud")
    assert hud.get_attribute("role") == "status"
    assert hud.get_attribute("aria-live") == "polite"


def test_phase_vietnamese_labels_clean(app_page: Any) -> None:
    forbidden = ["Token", "Whitelist", "Mute Toggle", "Vol -", "Vol +", "Play/Pause"]
    found: list[str] = []
    for tab in ("control", "shortcuts", "settings"):
        app_page.locator(f".tab-btn[data-tab='{tab}']").click()
        app_page.wait_for_timeout(120)
        visible_text = app_page.evaluate(
            """() => {
                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                const out = [];
                while (walker.nextNode()) {
                    const node = walker.currentNode;
                    const el = node.parentElement;
                    if (!el) continue;
                    const cs = getComputedStyle(el);
                    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
                    const txt = node.nodeValue?.trim();
                    if (txt) out.push(txt);
                }
                return out.join('\\n');
            }"""
        )
        for term in forbidden:
            if re.search(rf"(?<!\w){re.escape(term)}(?!\w)", visible_text):
                found.append(f"{tab}:{term}")
    assert not found, f"Found untranslated English labels in visible UI: {found}"


def test_phase_onboarding_modal_shows_qr_and_pin_option(
    make_page: Callable[..., Any],
) -> None:
    page = make_page(token=None, onboarding_done=False, wait_ws=False)
    modal_text = page.evaluate(
        """() => {
            const modal = document.querySelector('#modal-onboarding, #modal-pair, [role="dialog"]:not(.hidden)');
            return modal ? modal.textContent || '' : '';
        }"""
    )
    assert modal_text.strip(), "Onboarding modal must be visible for fresh session"
    assert re.search(r"QR|link|liên kết", modal_text, re.IGNORECASE), (
        f"Onboarding must mention QR/link instructions. Got: {modal_text[:300]}"
    )
    assert re.search(r"PIN|6\s*số", modal_text, re.IGNORECASE), (
        f"Onboarding must mention 6-digit PIN setup option. Got: {modal_text[:300]}"
    )


def test_touch_tap_stream_cta_starts_stream_without_prevent_default(
    make_page: Callable[..., Any],
) -> None:
    """Ensure UnifiedGestureEngine on #screen-viewport never preventDefaults touch on #btn-stream-cta."""
    page = make_page(allow_console_errors=True)
    page.locator("#btn-mode-screen").click()
    page.wait_for_timeout(120)

    # Verify touchend on #btn-stream-cta is NOT defaultPrevented, then tap via touchscreen.
    prevented = page.evaluate(
        """() => {
            const btn = document.getElementById('btn-stream-cta');
            if (!btn) return null;
            const rect = btn.getBoundingClientRect();
            const t = new Touch({
                identifier: 1,
                target: btn,
                clientX: rect.left + rect.width / 2,
                clientY: rect.top + rect.height / 2,
            });
            const ts = new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] });
            const tm = new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] });
            const te = new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t] });
            btn.dispatchEvent(ts);
            btn.dispatchEvent(tm);
            btn.dispatchEvent(te);
            return { start: ts.defaultPrevented, move: tm.defaultPrevented, end: te.defaultPrevented };
        }"""
    )
    assert prevented == {"start": False, "move": False, "end": False}, prevented

    page.locator("#btn-stream-cta").tap()
    page.wait_for_function(
        "() => { const img = document.getElementById('screen-jpeg'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }",
        timeout=8000,
    )


def test_dual_theme_dark_light_system_contrast_and_meta(
    make_page: Callable[..., Any],
) -> None:
    page = make_page()
    page.locator(".tab-btn[data-tab='settings']").click()
    page.locator("#select-theme").select_option("light")
    page.wait_for_timeout(120)
    assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "light"
    assert (
        page.evaluate("() => document.querySelector('meta[name=\"theme-color\"]')?.content")
        == "#f2f2f7"
    )
    light_contrast = page.evaluate(CONTRAST_CHECK_JS)
    low_light = [item for item in light_contrast if item["ratio"] < 4.5]
    assert not low_light, f"Light theme contrast < 4.5:1: {low_light}"

    page.locator("#select-theme").select_option("dark")
    page.wait_for_timeout(120)
    assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"
    assert (
        page.evaluate("() => document.querySelector('meta[name=\"theme-color\"]')?.content")
        == "#000000"
    )
    dark_contrast = page.evaluate(CONTRAST_CHECK_JS)
    low_dark = [item for item in dark_contrast if item["ratio"] < 4.5]
    assert not low_dark, f"Dark theme contrast < 4.5:1: {low_dark}"


def test_no_duplicate_battery_or_triple_keyboard_icons(
    make_page: Callable[..., Any],
) -> None:
    page = make_page()
    host_name = page.locator("#host-name").text_content() or ""
    host_meta = page.locator("#host-meta").text_content() or ""
    assert not host_name.lower().endswith(".local"), f"Expected .local stripped: {host_name!r}"
    assert "%" not in host_meta, f"Battery % must not duplicate inside #host-meta: {host_meta!r}"
    assert not page.locator("#btn-kb-toggle").is_visible(), (
        "Topbar #btn-kb-toggle should be hidden in screen mode when #btn-screen-kb is visible"
    )
    assert page.locator("#btn-screen-kb").is_visible()


def test_contextual_stage_unlock_pill_on_lock_screen(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    mock_server.set_state(unlock_enabled=True, screen_locked=True)
    page = make_page()
    pill = page.locator("#btn-stage-unlock")
    assert pill.is_visible(), "#btn-stage-unlock must show when unlock_enabled && screen_locked"
    box = pill.bounding_box()
    assert box is not None and box["height"] >= 43.5 and box["width"] >= 43.5, box
    pill.click()
    assert page.locator("#modal-unlock").is_visible(), (
        "Clicking #btn-stage-unlock must open #modal-unlock"
    )

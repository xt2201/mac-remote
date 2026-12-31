"""Comprehensive Playwright E2E test matrix for redesigned MacRemote UI/UX."""

from __future__ import annotations

import re
import time
from collections.abc import Callable
from typing import Any

import pytest

from tests.e2e.conftest import MockServerHandle

VIEWPORTS: list[dict[str, Any]] = [
    {"name": "SE_375x667", "width": 375, "height": 667, "sat": 0, "sab": 0, "portrait": True},
    {
        "name": "iPhone15_390x844_safe",
        "width": 390,
        "height": 844,
        "sat": 47,
        "sab": 34,
        "portrait": True,
    },
    {
        "name": "iPhone15Pro_393x852_safe",
        "width": 393,
        "height": 852,
        "sat": 59,
        "sab": 34,
        "portrait": True,
    },
    {"name": "Phone_390x844", "width": 390, "height": 844, "sat": 0, "sab": 0, "portrait": True},
    {"name": "PhoneMax_430x932", "width": 430, "height": 932, "sat": 0, "sab": 0, "portrait": True},
    {
        "name": "Landscape_844x390",
        "width": 844,
        "height": 390,
        "sat": 0,
        "sab": 0,
        "portrait": False,
    },
    {"name": "DuoOuter_382x618", "width": 382, "height": 618, "sat": 0, "sab": 0, "portrait": True},
    {
        "name": "DuoOuterLand_594x406",
        "width": 594,
        "height": 406,
        "sat": 0,
        "sab": 0,
        "portrait": False,
    },
    {"name": "DuoInner_669x867", "width": 669, "height": 867, "sat": 0, "sab": 0, "portrait": True},
    {
        "name": "DuoInnerLand_951x620",
        "width": 951,
        "height": 620,
        "sat": 0,
        "sab": 0,
        "portrait": False,
    },
]

CONTRAST_CHECK_JS = r"""
() => {
  function toRgbViaCanvas(str) {
    const c = document.createElement('canvas');
    c.width = 1; c.height = 1;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = str;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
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
      const col = toRgbViaCanvas(getComputedStyle(cur).backgroundColor);
      if (col && col.a > 0) {
        layers.push(col);
        if (col.a >= 0.999) break;
      }
      cur = cur.parentElement;
    }
    const rootBg = toRgbViaCanvas(getComputedStyle(document.body).backgroundColor) || { r: 0, g: 0, b: 0, a: 1 };
    let acc = rootBg.a > 0 ? { ...rootBg, a: 1 } : { r: 0, g: 0, b: 0, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) {
      acc = blend(layers[i], acc);
    }
    return acc;
  }

  function lum({ r, g, b }) {
    const lin = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function ratio(fg, bg) {
    const l1 = lum(fg), l2 = lum(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function checkEl(el, label) {
    if (!el) return null;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    const fgRaw = toRgbViaCanvas(cs.color);
    if (!fgRaw) return null;
    const bg = effectiveBg(el);
    const fg = fgRaw.a < 1 ? blend(fgRaw, bg) : fgRaw;
    return { label, ratio: Number(ratio(fg, bg).toFixed(2)), fg: cs.color };
  }

  const results = [];
  for (const [sel, name] of [
    ['#trackpad-hint', '#trackpad-hint'],
    ['#btn-stream-cta', '#btn-stream-cta'],
    ['#host-name', '#host-name'],
  ]) {
    const r = checkEl(document.querySelector(sel), name);
    if (r) results.push(r);
  }
  for (const keyEl of document.querySelectorAll('#keyboard-drawer .ui-key')) {
    const r = checkEl(keyEl, `kb-key:${keyEl.textContent?.trim()}`);
    if (r) results.push(r);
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
            const t = new Touch({ identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y });
            el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
            await new Promise((r) => setTimeout(r, holdMs));
            el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t] }));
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


def _enable_direct_screen_mode(page: Any) -> None:
    page.locator("#btn-stream-cta").click()
    page.wait_for_function(
        "() => { const img = document.getElementById('screen-jpeg'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }",
        timeout=8000,
    )
    page.locator("#dock-btn-display").click()
    page.locator("#btn-touch-direct").click()
    page.locator("#sheet-display [data-close-sheet]").click()


# ---------------------------------------------------------------------------
# Viewport Matrix (10 viewports: SE, iPhone 15/Pro, Max, Landscape, Duo)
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

    # Zero legacy tab bar or mode switcher
    assert page.locator(".tabbar").count() == 0
    assert page.locator("#mode-switcher").count() == 0

    # Dock visible with 5 primary circular buttons
    assert page.locator("#control-dock").is_visible()
    for btn_id in (
        "#dock-btn-keys",
        "#dock-btn-commands",
        "#dock-btn-type",
        "#dock-btn-display",
        "#dock-btn-mac",
    ):
        assert page.locator(btn_id).is_visible(), f"{btn_id} missing on {vp['name']}"

    # Portrait checks: split handle visible, Mac stage is hero (>= 50% height), compact trackpad visible
    if vp["portrait"]:
        assert page.locator("#split-handle").is_visible()
        stage_box = page.locator("#screen-stage").bounding_box()
        tp_box = page.locator("#trackpad").bounding_box()
        assert stage_box is not None and tp_box is not None, (
            f"stage/trackpad missing on {vp['name']}"
        )
        if vp["width"] in (375, 390, 430):
            assert stage_box["height"] >= vp["height"] * 0.45, (
                f"#screen-stage height {stage_box['height']:.1f}px < 45% of {vp['height']}px on {vp['name']}"
            )
            assert tp_box["height"] >= 110, (
                f"#trackpad height {tp_box['height']:.1f}px too small on {vp['name']}"
            )
    else:
        # Landscape: Mac stage fills height, dock sits cleanly at right edge
        stage_box = page.locator("#screen-stage").bounding_box()
        assert stage_box is not None and stage_box["height"] >= vp["height"] * 0.90, stage_box
        dock_box = page.locator("#control-dock").bounding_box()
        assert dock_box is not None and dock_box["x"] + dock_box["width"] <= vp["width"] + 1, (
            dock_box
        )

    # Touch targets >= 44x44px for all visible interactive controls
    small_targets = page.evaluate(
        """() => {
            const bad = [];
            for (const el of document.querySelectorAll('#app-shell button, #app-shell select')) {
                const cs = getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden' || el.classList.contains('hidden')) continue;
                if (el.id === 'dock-reveal-edge') continue;
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                if (r.height < 43.5 || r.width < 43.5) {
                    bad.push(`${el.id || el.className}:${r.width.toFixed(1)}x${r.height.toFixed(1)}`);
                }
            }
            return bad;
        }"""
    )
    assert not small_targets, f"Touch targets < 44px on {vp['name']}: {small_targets}"

    # Keyboard 2×6 accessory bar fits inside viewport width with zero clipping
    page.locator("#dock-btn-type").click()
    page.wait_for_timeout(120)
    kb_overflow = page.evaluate(
        """() => {
            const bad = [];
            for (const k of document.querySelectorAll('#keyboard-drawer .ui-key')) {
                const r = k.getBoundingClientRect();
                if (r.left < -0.5 || r.right > window.innerWidth + 0.5 || r.height < 43.5) {
                    bad.push(`${k.textContent?.trim()}:${r.left.toFixed(1)}..${r.right.toFixed(1)} h=${r.height.toFixed(1)}`);
                }
            }
            return bad;
        }"""
    )
    assert not kb_overflow, f"Keyboard key clipping or <44px on {vp['name']}: {kb_overflow}"

    # Contrast >= 4.5:1 on visible main/keyboard text
    contrast_results = page.evaluate(CONTRAST_CHECK_JS)
    low_contrast = [item for item in contrast_results if item["ratio"] < 4.5]
    assert not low_contrast, f"Contrast < 4.5:1 on {vp['name']}: {low_contrast}"
    page.locator("#kb-close-btn").click()


# ---------------------------------------------------------------------------
# P0 Fixes
# ---------------------------------------------------------------------------


def test_p0_close_keyboard_releases_cmd_modifier(
    app_page: Any, mock_server: MockServerHandle
) -> None:
    app_page.locator("#dock-btn-type").click()
    cmd_btn = app_page.locator("#keyboard-drawer [data-mod='cmd']")
    cmd_btn.click()
    assert cmd_btn.evaluate("el => el.classList.contains('active')")

    app_page.locator("#kb-close-btn").click()
    mock_server.clear()

    app_page.locator("#dock-btn-type").click()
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
    # Enable optional accessibility mouse buttons in Mac > Trackpad
    app_page.locator("#dock-btn-mac").click()
    app_page.locator("[data-mac-subpage='trackpad']").click()
    app_page.locator("#chk-show-mouse-buttons").check()
    app_page.locator("#sheet-mac [data-close-sheet]").click()

    drag_btn = app_page.locator("#btn-drag-a11y")
    drag_btn.click()
    _wait_for_ws_msg(mock_server, lambda m: m.get("t") == "down")
    assert drag_btn.evaluate("el => el.classList.contains('active')")

    app_page.locator("#btn-left-click").click()
    _wait_for_ws_msg(mock_server, lambda m: m.get("t") == "up")
    assert not drag_btn.evaluate("el => el.classList.contains('active')")


def test_p0_cmd_q_requires_hold_in_commands_sheet(
    app_page: Any, mock_server: MockServerHandle
) -> None:
    app_page.locator("#dock-btn-commands").click()
    cmd_q_sel = "#sheet-commands [data-combo='q:cmd']"
    assert app_page.locator(cmd_q_sel).is_visible()

    mock_server.clear()
    _dispatch_pointer_tap(app_page, cmd_q_sel, hold_ms=100)
    app_page.wait_for_timeout(250)
    short_hits = [
        m
        for m in mock_server.ws_messages()
        if m.get("t") == "key" and m.get("key") == "q" and "cmd" in (m.get("mods") or [])
    ]
    assert not short_hits, f"⌘Q must NOT fire on short tap: {short_hits}"

    _dispatch_pointer_tap(app_page, cmd_q_sel, hold_ms=750)
    msg = _wait_for_ws_msg(
        mock_server,
        lambda m: m.get("t") == "key" and m.get("key") == "q" and "cmd" in (m.get("mods") or []),
    )
    assert msg["key"] == "q"


# ---------------------------------------------------------------------------
# P1 & P2 Fixes
# ---------------------------------------------------------------------------


def test_p1_direct_mode_double_tap_sends_single_count_2(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    page = make_page(allow_console_errors=True)
    _enable_direct_screen_mode(page)
    mock_server.clear()

    _dispatch_touch_tap(page, "#screen-stage", hold_ms=30)
    page.wait_for_timeout(90)
    _dispatch_touch_tap(page, "#screen-stage", hold_ms=30)
    page.wait_for_timeout(400)

    clicks = [m for m in mock_server.ws_messages() if m.get("t") == "click"]
    assert len(clicks) == 1 and clicks[0].get("count") == 2, clicks


def test_p1_direct_mode_long_press_sends_right_click(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    page = make_page(allow_console_errors=True)
    _enable_direct_screen_mode(page)
    mock_server.clear()

    _dispatch_touch_tap(page, "#screen-stage", hold_ms=650)
    msg = _wait_for_ws_msg(
        mock_server,
        lambda m: m.get("t") == "click" and m.get("btn") == "right",
    )
    assert msg["btn"] == "right"


def test_p1_keyboard_smart_mic_send_and_draft_behavior(
    app_page: Any, mock_server: MockServerHandle
) -> None:
    app_page.locator("#dock-btn-type").click()
    inp = app_page.locator("#kb-text-input")
    assert app_page.locator("#btn-dictation").is_visible()
    assert not app_page.locator("#kb-send-no-enter").is_visible()

    inp.fill("xin chao mac")
    assert not app_page.locator("#btn-dictation").is_visible()
    assert app_page.locator("#kb-send-no-enter").is_visible()

    # Normal text draft preserved on close
    app_page.locator("#kb-close-btn").click()
    app_page.locator("#dock-btn-type").click()
    assert inp.input_value() == "xin chao mac"

    # Send without Enter
    mock_server.clear()
    app_page.locator("#kb-send-no-enter").click()
    msg = _wait_for_ws_msg(mock_server, lambda m: m.get("t") == "text")
    assert msg["value"] == "xin chao mac" and msg["enter"] is False

    # Empty ↵ sends Return
    mock_server.clear()
    app_page.locator("#kb-return-btn").click()
    ret = _wait_for_ws_msg(mock_server, lambda m: m.get("t") == "key" and m.get("key") == "return")
    assert ret["key"] == "return"

    # Password draft cleared on close
    mock_server.push_ws({"t": "focus_hint", "is_text": True, "secure": True, "locked": False})
    app_page.wait_for_function(
        "() => document.getElementById('kb-text-input')?.type === 'password'",
        timeout=3000,
    )
    inp.fill("secret-pw")
    app_page.locator("#kb-close-btn").click()
    app_page.locator("#dock-btn-type").click()
    assert inp.input_value() == ""


def test_p1_cmd_hotkey_does_not_append_to_existing_draft(
    app_page: Any, mock_server: MockServerHandle
) -> None:
    app_page.locator("#dock-btn-type").click()
    inp = app_page.locator("#kb-text-input")
    inp.fill("hello ")
    app_page.locator("#keyboard-drawer [data-mod='cmd']").click()
    mock_server.clear()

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
    assert page.locator("#keyboard-drawer").evaluate("el => el.classList.contains('hidden')")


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


def test_p1_alert_dialogs_for_sleep_and_logout(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    page = make_page(allow_console_errors=True)
    page.locator("#dock-btn-mac").click()
    page.locator("#btn-mac-sleep").click()
    assert page.locator("#modal-confirm-sleep").is_visible()
    page.locator("#btn-sleep-cancel").click()
    assert not page.locator("#modal-confirm-sleep").is_visible()

    page.locator("#btn-logout-token").click()
    confirm_modal = page.locator("#modal-confirm-logout")
    assert confirm_modal.is_visible()
    page.locator("#btn-logout-confirm").click()

    page.wait_for_function("() => !localStorage.getItem('macremote_token')", timeout=3000)
    pin_input = page.locator("#input-pair-code")
    assert pin_input.is_visible()
    pin_input.fill("1234")
    page.wait_for_timeout(1200)
    assert pin_input.input_value() == "1234"
    assert mock_server.messages()["ws_clients"] == 0


def test_p2_sheets_structure_and_settings_subpages(app_page: Any) -> None:
    # Commands sheet: filter chips, 3x3 gesture grid, shortcuts with SVG & separate pin button
    app_page.locator("#dock-btn-commands").click()
    assert app_page.locator("#cmd-filter-strip [data-cmd-filter]").count() == 6
    assert app_page.locator("#sheet-commands .ui-gesture-btn").count() == 9
    app_page.wait_for_selector("#shortcuts-grid svg", timeout=3000)
    nested = app_page.evaluate(
        "() => document.getElementById('shortcuts-grid').querySelectorAll('button button').length"
    )
    assert nested == 0
    app_page.locator("#sheet-commands [data-close-sheet]").click()

    # Display sheet: 4 circular quality buttons, 2-pos touch toggle (in-session only)
    app_page.locator("#dock-btn-display").click()
    assert app_page.locator("#sheet-display .ui-quality-btn").count() == 4
    assert app_page.locator("#sheet-display [data-touch-mode]").count() == 2
    app_page.locator("#sheet-display [data-close-sheet]").click()

    # Mac sheet: StatTiles + settings subpages (trackpad, theme, advanced -> automation, diagnostics)
    app_page.locator("#dock-btn-mac").click()
    assert app_page.locator("#sheet-mac .ui-stat-tile").count() == 2
    for sub in ("trackpad", "theme", "advanced"):
        assert app_page.locator(f"#mac-page-main [data-mac-subpage='{sub}']").is_visible()
    app_page.locator("#btn-mac-advanced").click()
    assert app_page.locator("#mac-page-advanced").is_visible()
    for sub in ("automation", "diagnostics"):
        assert app_page.locator(f"#mac-page-advanced [data-mac-subpage='{sub}']").is_visible()
    app_page.locator("#sheet-mac [data-close-sheet]").click()


def test_p2_natural_scroll_persists_and_matches_direction(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    page = make_page()
    page.locator("#dock-btn-mac").click()
    page.locator("[data-mac-subpage='trackpad']").click()
    chk = page.locator("#chk-natural-override")
    before = chk.is_checked()
    chk.click()
    page.wait_for_timeout(100)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => document.getElementById('conn-dot')?.classList.contains('online')",
        timeout=8000,
    )
    page.locator("#dock-btn-mac").click()
    page.locator("[data-mac-subpage='trackpad']").click()
    assert page.locator("#chk-natural-override").is_checked() is (not before)
    page.locator("#sheet-mac [data-close-sheet]").click()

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
    app_page.locator("#dock-btn-mac").click()
    app_page.locator("[data-mac-subpage='trackpad']").click()
    app_page.locator("#chk-show-mouse-buttons").check()
    app_page.locator("#sheet-mac [data-close-sheet]").click()

    app_page.locator("#dock-btn-keys").click()
    cmd_btn = app_page.locator("#control-mod-bar [data-mod='cmd']")
    cmd_btn.click()
    assert cmd_btn.evaluate("el => el.classList.contains('active')")

    mock_server.clear()
    app_page.locator("#btn-left-click").click()
    msg = _wait_for_ws_msg(
        mock_server,
        lambda m: m.get("t") == "click" and m.get("btn") == "left",
    )
    assert "cmd" in (msg.get("mods") or [])
    assert not cmd_btn.evaluate("el => el.classList.contains('active')")


def test_p2_unlock_controls_follow_lock_state(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    mock_server.set_state(unlock_enabled=True, screen_locked=False)
    page = make_page()
    assert not page.locator("#btn-stage-unlock").is_visible()

    mock_server.set_state(unlock_enabled=True, screen_locked=True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(
        "() => document.getElementById('conn-dot')?.classList.contains('online')",
        timeout=8000,
    )
    pill = page.locator("#btn-stage-unlock")
    assert pill.is_visible()
    box = pill.bounding_box()
    assert box is not None and box["height"] >= 43.5
    pill.click()
    assert page.locator("#modal-unlock").is_visible()


def test_phase_vietnamese_microcopy_clean(app_page: Any) -> None:
    forbidden = [
        "Token",
        "Whitelist",
        "Mute Toggle",
        "Vol -",
        "Vol +",
        "Play/Pause",
        "JPEG Trực tiếp",
        "Thử WebRTC",
        "Che màn hình",
    ]
    found: list[str] = []
    for label, opener in [
        ("main", None),
        ("commands", "#dock-btn-commands"),
        ("display", "#dock-btn-display"),
        ("mac", "#dock-btn-mac"),
    ]:
        if opener:
            app_page.locator(opener).click()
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
                found.append(f"{label}:{term}")
        if opener:
            app_page.keyboard.press("Escape")
    assert not found, f"Found outdated/English microcopy: {found}"


def test_phase_merged_pairing_modal_shows_qr_pin_and_fallback(
    make_page: Callable[..., Any],
) -> None:
    page = make_page(token=None, onboarding_done=False, wait_ws=False)
    modal = page.locator("#modal-pair")
    assert modal.is_visible()
    txt = modal.text_content() or ""
    assert re.search(r"QR", txt, re.IGNORECASE)
    assert re.search(r"PIN\s*6\s*số", txt, re.IGNORECASE)
    assert "Cách khác" in txt
    assert page.locator("#otp-wrap .ui-otp-cell").count() == 6


def test_touch_tap_stream_cta_starts_stream_without_prevent_default(
    make_page: Callable[..., Any],
) -> None:
    page = make_page(allow_console_errors=True)
    prevented = page.evaluate(
        """() => {
            const btn = document.getElementById('btn-stream-cta');
            if (!btn) return null;
            const rect = btn.getBoundingClientRect();
            const t = new Touch({ identifier: 1, target: btn, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 });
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


def test_dual_theme_dark_light_contrast_and_meta(make_page: Callable[..., Any]) -> None:
    page = make_page()
    page.locator("#dock-btn-mac").click()
    page.locator("[data-mac-subpage='theme']").click()
    page.locator("[data-theme-pref='light']").click()
    page.wait_for_timeout(120)
    assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "light"
    assert (
        page.evaluate("() => document.querySelector('meta[name=\"theme-color\"]')?.content")
        == "#f6f4f1"
    )
    page.locator("#sheet-mac [data-close-sheet]").click()
    light_contrast = page.evaluate(CONTRAST_CHECK_JS)
    assert not [i for i in light_contrast if i["ratio"] < 4.5], light_contrast

    page.locator("#dock-btn-mac").click()
    page.locator("[data-mac-subpage='theme']").click()
    page.locator("[data-theme-pref='dark']").click()
    page.wait_for_timeout(120)
    assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"
    assert page.evaluate("() => document.querySelector('meta[name=\"theme-color\"]')?.content") in (
        "#010101",
        "#000000",
    )
    page.locator("#sheet-mac [data-close-sheet]").click()
    dark_contrast = page.evaluate(CONTRAST_CHECK_JS)
    assert not [i for i in dark_contrast if i["ratio"] < 4.5], dark_contrast


def test_header_clean_no_local_or_duplicate_battery(make_page: Callable[..., Any]) -> None:
    page = make_page()
    host_name = page.locator("#host-name").text_content() or ""
    host_meta = page.locator("#host-meta").text_content() or ""
    assert not host_name.lower().endswith(".local")
    assert "%" not in host_meta
    assert page.locator("#host-meta").is_visible() is False


def test_v5_hud_quality_pill_touch_chip_and_dock_chuot(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    page = make_page(allow_console_errors=True)
    # Idle state hides technical quality pill
    assert not page.locator("#stream-badge").is_visible()
    # Dock Chuột replaces Phím; Hiển thị uses distinct sliders icon
    assert "Chuột" in (page.locator("#dock-item-keys").text_content() or "")
    assert page.locator("#dock-btn-display").get_attribute("data-icon") == "sliders"

    # HUD touch-mode chip toggles Di chuột <-> Chạm thẳng directly
    chip = page.locator("#btn-hud-touch-mode")
    assert chip.is_visible()
    assert "Di chuột" in (chip.text_content() or "")
    chip.click()
    assert "Chạm thẳng" in (chip.text_content() or "")
    chip.click()
    assert "Di chuột" in (chip.text_content() or "")

    # Chuột quick bar includes Phải (right click), Kéo, and symbol modifiers
    page.locator("#dock-btn-keys").click()
    assert page.locator("#btn-quick-right-click").is_visible()
    mock_server.clear()
    page.locator("#btn-quick-right-click").click()
    rc = _wait_for_ws_msg(mock_server, lambda m: m.get("t") == "click" and m.get("btn") == "right")
    assert rc["btn"] == "right"
    page.locator("#dock-btn-keys").click()

    # Streaming shows quality pill; clicking it opens DisplaySheet (not Mac > Nâng cao)
    page.locator("#btn-stream-cta").click()
    page.wait_for_function(
        "() => { const img = document.getElementById('screen-jpeg'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }",
        timeout=8000,
    )
    assert page.locator("#stream-badge").is_visible()
    page.locator("#stream-badge").click()
    assert page.locator("#sheet-display").is_visible()


def test_default_trackpad_mode_and_smooth_two_finger_screen_zoom(
    make_page: Callable[..., Any], mock_server: MockServerHandle
) -> None:
    page = make_page(allow_console_errors=True)
    # Default touch mode on Mac screen area is Di chuột (trackpad)
    page.locator("#dock-btn-display").click()
    assert page.locator("#btn-touch-trackpad").get_attribute("aria-pressed") == "true"
    assert page.locator("#btn-touch-direct").get_attribute("aria-pressed") == "false"
    page.locator("#sheet-display [data-close-sheet]").click()

    page.locator("#btn-stream-cta").click()
    page.wait_for_function(
        "() => { const img = document.getElementById('screen-jpeg'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }",
        timeout=8000,
    )
    mock_server.clear()

    # Smooth multi-frame 2-finger pinch from 1x up beyond 2x
    scales = page.evaluate(
        """async () => {
            const el = document.getElementById('screen-stage');
            const vp = document.getElementById('screen-viewport');
            const r = el.getBoundingClientRect();
            const cy = r.top + r.height / 2;
            const cx = r.left + r.width / 2;
            const mk = (id, x, y) => new Touch({ identifier: id, target: el, clientX: x, clientY: y, pageX: x, pageY: y });
            const out = [];
            const readScale = () => {
              const m = (vp.style.transform || '').match(/scale\\(([-\\d.]+)\\)/);
              return m ? Number(m[1]) : 1;
            };
            const t1 = mk(1, cx - 30, cy), t2 = mk(2, cx + 30, cy);
            el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t1, t2], targetTouches: [t1, t2], changedTouches: [t1, t2] }));
            for (const half of [45, 75, 120]) {
              const a = mk(1, cx - half, cy), b = mk(2, cx + half, cy);
              el.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [a, b], targetTouches: [a, b], changedTouches: [a, b] }));
              await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
              out.push(readScale());
            }
            const a = mk(1, cx - 120, cy), b = mk(2, cx + 120, cy);
            el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [a, b] }));
            return out;
        }"""
    )
    assert scales[1] > scales[0] and scales[2] > scales[1], scales
    assert page.locator("#btn-zoom-reset").is_visible()
    assert not [m for m in mock_server.ws_messages() if m.get("t") == "scroll"]

    # Clicking zoom pill toggles zoom menu; selecting 1x resets smoothly back to scale(1)
    page.locator("#btn-zoom-reset").click()
    assert page.locator("#zoom-menu").is_visible()
    page.locator("#zoom-menu [data-zoom-preset='1']").click()
    page.wait_for_timeout(300)
    assert not page.locator("#btn-zoom-reset").is_visible()


def test_craft_regression_flex_layouts_wide_landscape_sheet_and_unlock(
    make_page: Callable[..., Any],
) -> None:
    # 1. Flex computed styles for keyboard input pill, shortcut item, and kv item
    page = make_page(viewport={"width": 390, "height": 844})
    page.locator("#dock-btn-type").click()
    assert page.locator(".kb-input-pill").evaluate("el => getComputedStyle(el).display") == "flex"
    page.locator("#kb-close-btn").click()

    page.locator("#dock-btn-commands").click()
    page.wait_for_selector(".shortcut-item", timeout=3000)
    assert (
        page.locator(".shortcut-item").first.evaluate("el => getComputedStyle(el).display")
        == "flex"
    )
    page.locator("#sheet-commands [data-close-sheet]").click()

    page.locator("#dock-btn-mac").click()
    page.locator("#btn-mac-advanced").click()
    page.locator("[data-mac-subpage='diagnostics']").click()
    page.wait_for_selector(".kv-item", timeout=3000)
    assert page.locator(".kv-item").first.evaluate("el => getComputedStyle(el).display") == "flex"
    page.locator("#sheet-mac [data-close-sheet]").click()

    # 2. Sheet resets detent back to initial ("half") after full -> close -> reopen
    page.locator("#dock-btn-display").click()
    drawer = page.locator("#sheet-display .ui-drawer")
    assert drawer.get_attribute("data-detent") == "half"
    page.evaluate(
        """() => {
            const cap = document.querySelector('#sheet-display .ui-sheet-cap');
            const opts = (y) => ({ bubbles: true, cancelable: true, clientX: 195, clientY: y, pointerId: 7, pointerType: 'touch', isPrimary: true });
            cap.dispatchEvent(new PointerEvent('pointerdown', opts(400)));
            cap.dispatchEvent(new PointerEvent('pointermove', opts(260)));
            cap.dispatchEvent(new PointerEvent('pointerup', opts(260)));
        }"""
    )
    page.wait_for_timeout(120)
    assert drawer.get_attribute("data-detent") == "full"
    page.locator("#sheet-display [data-close-sheet]").click()
    page.locator("#dock-btn-display").click()
    page.wait_for_function(
        "() => document.querySelector('#sheet-display .ui-drawer')?.getAttribute('data-detent') === 'half'",
        timeout=3000,
    )
    assert drawer.get_attribute("data-detent") == "half"
    page.locator("#sheet-display [data-close-sheet]").click()

    # 3. Wide landscape (1024x768) keeps TopBar visible and no phone dock padding-right
    wide = make_page(viewport={"width": 1024, "height": 768})
    assert wide.locator(".topbar").is_visible()
    stage_pad = wide.locator("#screen-stage").evaluate("el => getComputedStyle(el).paddingRight")
    assert stage_pad == "0px", stage_pad

    # 4. UnlockModal stays open and shows inline error when unlocked === false
    unlock_page = make_page(viewport={"width": 390, "height": 844})
    unlock_page.route(
        "**/api/action/unlock",
        lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body='{"ok": true, "unlocked": false}',
        ),
    )
    unlock_page.route(
        "**/api/status",
        lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body='{"ok": true, "protocol": 1, "version": "test", "hostname": "MacTest", "accessibility_granted": true, "screen_recording_granted": true, "screen_locked": true, "features": {"unlock": true}}',
        ),
    )
    unlock_page.reload(wait_until="domcontentloaded")
    unlock_page.wait_for_selector("#btn-stage-unlock:not(.hidden)", timeout=8000)
    unlock_page.locator("#btn-stage-unlock").click()
    assert unlock_page.locator("#modal-unlock").is_visible()
    unlock_page.locator("#input-unlock-pw").fill("wrong-password")
    unlock_page.locator("#btn-unlock-submit").click()
    unlock_page.wait_for_selector("#unlock-error", timeout=3000)
    assert unlock_page.locator("#modal-unlock").is_visible()
    assert "chưa mở khoá" in (unlock_page.locator("#unlock-error").text_content() or "")


def test_local_cursor_visible_when_streaming_and_toggles(
    make_page: Callable[..., Any],
) -> None:
    page = make_page(viewport={"width": 390, "height": 844}, allow_console_errors=True)
    # Before streaming, local cursor stays hidden
    assert page.locator("#local-cursor").evaluate("el => el.classList.contains('hidden')")

    page.locator("#btn-stream-cta").click()
    page.wait_for_function(
        "() => { const img = document.getElementById('screen-jpeg'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }",
        timeout=8000,
    )
    # Default cursorVisible=true: #local-cursor must be unhidden when stream is live
    assert not page.locator("#local-cursor").evaluate("el => el.classList.contains('hidden')")

    # Toggling "Con trỏ dự đoán" off hides #local-cursor
    page.locator("#dock-btn-mac").click()
    page.locator("#btn-mac-advanced").click()
    page.locator("#switch-cursor").click()
    assert page.locator("#local-cursor").evaluate("el => el.classList.contains('hidden')")

    # Toggling back on restores #local-cursor
    page.locator("#switch-cursor").click()
    assert not page.locator("#local-cursor").evaluate("el => el.classList.contains('hidden')")


def test_iphone_ux_7_fixes_hud_alignment_kb_layout_and_direct_override(
    make_page: Callable[..., Any],
) -> None:
    page = make_page(viewport={"width": 390, "height": 844}, allow_console_errors=True)
    # Default touch mode before opening keyboard is Di chuột
    assert "Di chuột" in (page.locator("#hud-touch-label").text_content() or "")

    # Start stream & zoom in with keyboard open
    page.locator("#btn-stream-cta").click()
    page.wait_for_function(
        "() => { const img = document.getElementById('screen-jpeg'); return img && !img.classList.contains('hidden') && img.naturalWidth > 0; }",
        timeout=8000,
    )
    page.locator("#dock-btn-type").click()
    page.wait_for_function(
        "() => !document.getElementById('btn-zoom-reset')?.classList.contains('hidden')",
        timeout=3000,
    )

    # 1. HUD pill faces align at exactly 32px while buttons keep >= 44px hit-target
    hud_metrics = page.evaluate(
        """() => {
            const out = {};
            for (const id of ['stream-badge', 'btn-hud-touch-mode', 'btn-zoom-reset']) {
                const btn = document.getElementById(id);
                const face = btn?.querySelector('.hud-pill-face');
                if (!btn || !face) continue;
                const br = btn.getBoundingClientRect();
                const fr = face.getBoundingClientRect();
                out[id] = { btnH: br.height, faceH: fr.height };
            }
            return out;
        }"""
    )
    for id_name, m in hud_metrics.items():
        assert m["btnH"] >= 43.5, f"{id_name} hit-target < 44px: {m}"
        assert abs(m["faceH"] - 32.0) <= 0.5, f"{id_name} optical face != 32px: {m}"

    # 2. KeyboardDrawer sets --kb-drawer-height & mini-trackpad fills space with 0 dead gap when iOS kb is hidden
    kb_h = page.evaluate(
        "() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--kb-drawer-height')) || 0"
    )
    assert kb_h > 80, f"Expected --kb-drawer-height > 80, got {kb_h}"
    assert page.locator("#trackpad").is_visible()
    gap_px = page.evaluate(
        """() => {
            const tp = document.getElementById('trackpad-panel')?.getBoundingClientRect();
            const kb = document.getElementById('keyboard-drawer')?.getBoundingClientRect();
            if (!tp || !kb) return 999;
            return Math.max(0, kb.top - tp.bottom);
        }"""
    )
    assert gap_px <= 16, f"Dead gap between trackpad-panel and keyboard-drawer: {gap_px}px"
    assert page.locator("#kb-live-toggle svg").count() == 1

    # 3. Opening keyboard on live stream auto-switches HUD touch mode to Chạm thẳng (temporary)
    assert "Chạm thẳng" in (page.locator("#hud-touch-label").text_content() or "")
    # Cursor keeps legible optical screen size even when zoomed >= 2x
    cursor_px = page.evaluate(
        """() => {
            const vp = document.getElementById('screen-viewport');
            const cur = document.getElementById('local-cursor');
            const vpM = (vp?.style.transform || '').match(/scale\\(([-\\d.]+)\\)/);
            const curM = (cur?.style.transform || '').match(/scale\\(([-\\d.]+)\\)/);
            const vpS = vpM ? Number(vpM[1]) : 1;
            const curS = curM ? Number(curM[1]) : 1;
            return 18 * vpS * curS;
        }"""
    )
    assert cursor_px >= 19.0, f"Cursor too small on screen: {cursor_px:.2f}px"

    # Closing keyboard restores saved Di chuột mode
    page.locator("#kb-close-btn").click()
    page.wait_for_timeout(120)
    assert "Di chuột" in (page.locator("#hud-touch-label").text_content() or "")

    # 4. JPEG fallback shows actionable relay/quality alert card with low-quality switch in DisplaySheet
    page.locator("#stream-badge").click()
    assert page.locator("#relay-latency-alert-main").is_visible()
    page.locator("#btn-switch-low-quality-main").click()
    assert not page.locator("#btn-switch-low-quality-main").is_visible()
    page.locator("#sheet-display [data-close-sheet]").click()

    # 5. Live EN/VI language switching without page reload
    page.locator("#dock-btn-mac").click()
    page.locator("[data-mac-subpage='theme']").click()
    page.locator("[data-locale-pref='en']").click()
    page.wait_for_timeout(80)
    assert page.evaluate("() => document.documentElement.lang") == "en"
    assert "Mouse" in (page.locator("#dock-item-keys").text_content() or "")
    page.locator("[data-locale-pref='vi']").click()
    page.wait_for_timeout(80)
    assert page.evaluate("() => document.documentElement.lang") == "vi"
    assert "Chuột" in (page.locator("#dock-item-keys").text_content() or "")

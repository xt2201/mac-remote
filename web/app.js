/** MacRemote PWA orchestrator — unified single-screen controller, Dock, Sheets, Keyboard & a11y. */
import {
  store,
  getControlAvailability,
  computeBatteryNeedlePct,
  computeLatencyNeedlePct,
  buildSparklinePath,
} from "./modules/store.js";
import { renderIcon, hydrateIcons } from "./modules/icons.js";
import { ConnectionManager, PROTOCOL_VERSION, translateServerError } from "./modules/connection.js";
import { UnifiedGestureEngine } from "./modules/gestures.js";
import { KeyboardController, bindHoldComboButton, computeLiveDiff } from "./modules/keyboard.js";
import { ScreenClient } from "./modules/stream.js";

export { computeLiveDiff };
export { computeBatteryNeedlePct, computeLatencyNeedlePct, buildSparklinePath };

const TOKEN_CACHE = "macremote-auth-v1";
const TOKEN_CACHE_URL = "./.auth-token-store";
const MODAL_IDS = ["modal-pair", "modal-unlock", "modal-confirm-sleep", "modal-confirm-logout"];
const SHEET_IDS = ["sheet-commands", "sheet-display", "sheet-mac"];
const FOCUSABLE = 'button:not([disabled]):not(.hidden),[href],input:not([disabled]):not(.hidden),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
const THEME_LABELS = { system: "Hệ thống", dark: "Tối", light: "Sáng" };
const TICK_COUNT = 26;
const STAT_TICK_COUNT = 29;
const RTT_HISTORY_MAX = 16;
const MAC_PING_INTERVAL_MS = 4000;

const $ = (id) => document.getElementById(id);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const on = (el, ev, fn) => el?.addEventListener(ev, fn);
const setPressed = (el, v) => {
  el?.classList.toggle("active", Boolean(v));
  el?.setAttribute("aria-pressed", String(Boolean(v)));
};

let hudTimer = null, keepAwake = false, recognition = null, dictating = false;
let lastFocus = null, activeOverlay = null, loggedOut = false;
let modBarOpen = false, dockHideTimer = null;
let shortcutsState = "idle"; // "idle" | "loading" | "error" | "ready"
let shortcutsErrorMsg = "";
let rttHistory = [], macPingTimer = null;

function showHud(text, { isError = false } = {}) {
  const el = $("gesture-hud");
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("error", Boolean(isError));
  el.classList.add("show");
  clearTimeout(hudTimer);
  hudTimer = setTimeout(() => el.classList.remove("show"), isError ? 2600 : 1200);
}

async function backupToken(token) {
  if (typeof caches === "undefined" || !caches) return;
  try {
    if (token) {
      const c = await caches.open(TOKEN_CACHE);
      await c.put(TOKEN_CACHE_URL, new Response(token, { headers: { "Content-Type": "text/plain" } }));
    } else await caches.delete(TOKEN_CACHE);
  } catch {}
}

async function restoreBackupToken() {
  if (store.getState().token || typeof caches === "undefined" || !caches) return false;
  try {
    const hit = await (await caches.open(TOKEN_CACHE)).match(TOKEN_CACHE_URL);
    const tok = hit ? (await hit.text()).trim() : "";
    if (tok) { store.setState({ token: tok }); return true; }
  } catch {}
  return false;
}

function consumeFragmentToken() {
  if (typeof location === "undefined" || !location.hash?.includes("token=")) return;
  const tok = new URLSearchParams(location.hash.slice(1)).get("token")?.trim() || "";
  history?.replaceState?.(null, "", location.pathname + location.search);
  if (tok) { loggedOut = false; store.setState({ token: tok, onboardingDone: true }); backupToken(tok); }
}

const focusables = (el) => !el?.querySelectorAll ? [] : [...el.querySelectorAll(FOCUSABLE)].filter((n) =>
  !n.classList?.contains("hidden") && (n.offsetParent !== null || (typeof getComputedStyle === "function" && getComputedStyle(n).position === "fixed"))
);

function stopMacPingLoop() {
  if (macPingTimer) {
    clearInterval(macPingTimer);
    macPingTimer = null;
  }
}

function sendLatencyPing() {
  if (store.getState().connState !== "online") return;
  conn.send({ t: "ping", c: Math.round(performance.now()) });
}

function startMacPingLoop() {
  stopMacPingLoop();
  sendLatencyPing();
  macPingTimer = setInterval(() => {
    const macSheet = $("sheet-mac");
    if (!macSheet || macSheet.classList.contains("hidden") || store.getState().connState !== "online") {
      stopMacPingLoop();
      return;
    }
    sendLatencyPing();
  }, MAC_PING_INTERVAL_MS);
}

function closeAllSheets() {
  stopMacPingLoop();
  SHEET_IDS.forEach((id) => {
    const el = $(id);
    if (el) el.classList.add("hidden");
  });
  if (activeOverlay && SHEET_IDS.includes(activeOverlay.id)) {
    activeOverlay = null;
    lastFocus?.focus?.();
    lastFocus = null;
  }
  syncDockSelection();
}

function openOverlay(el, focusEl = null) {
  if (!el) return;
  if (SHEET_IDS.includes(el.id)) closeAllSheets();
  lastFocus = (typeof document !== "undefined" && document.activeElement) || null;
  activeOverlay = el;
  el.classList.remove("hidden");
  if (el.id === "sheet-mac") startMacPingLoop();
  syncDockSelection();
  const target = focusEl || focusables(el)[0];
  if (target) setTimeout(() => target.focus?.(), 40);
}

function closeOverlay(el) {
  if (!el) return;
  el.classList.add("hidden");
  if (el.id === "sheet-mac") stopMacPingLoop();
  if (activeOverlay === el) {
    activeOverlay = null;
    lastFocus?.focus?.();
    lastFocus = null;
  }
  syncDockSelection();
}

function openPairModal() {
  const modal = $("modal-pair");
  if (!modal) return;
  closeOverlay($("modal-confirm-logout"));
  closeOverlay($("modal-confirm-sleep"));
  closeAllSheets();
  if (modal.classList.contains("hidden") && $("input-pair-code")) $("input-pair-code").value = "";
  if ($("input-token")) $("input-token").value = store.getState().token || "";
  if ($("pair-error")) { $("pair-error").classList.add("hidden"); $("pair-error").textContent = ""; }
  syncOtpCells();
  openOverlay(modal, $("input-pair-code"));
}

function syncOtpCells() {
  const input = $("input-pair-code");
  const wrap = $("otp-wrap");
  if (!input || !wrap) return;
  const val = (input.value || "").replace(/\D/g, "").slice(0, 6);
  const cells = wrap.querySelectorAll(".ui-otp-cell");
  const focused = typeof document !== "undefined" && document.activeElement === input;
  cells.forEach((cell, i) => {
    cell.textContent = i < val.length ? "•" : "";
    cell.classList.toggle("filled", i < val.length);
    cell.classList.toggle("active", focused && i === Math.min(val.length, 5));
  });
}

function syncKbInputAction() {
  const input = $("kb-text-input");
  const micBtn = $("btn-dictation");
  const sendBtn = $("kb-send-no-enter");
  if (!input || !micBtn || !sendBtn) return;
  const hasText = Boolean((input.value || "").length > 0);
  micBtn.classList.toggle("hidden", hasText);
  sendBtn.classList.toggle("hidden", !hasText);
}

function initStatRulers() {
  for (const id of ["stat-battery-ruler", "stat-latency-ruler"]) {
    const host = $(id)?.querySelector?.(".ui-stat-ticks");
    if (!host?.children || !host.appendChild || host.children.length > 0) continue;
    for (let i = 0; i < STAT_TICK_COUNT; i++) {
      const s = document.createElement("span");
      s.className = `ui-stat-tick${i % 5 === 0 ? " major" : ""}`;
      host.appendChild(s);
    }
  }
}

function initSensitivityRuler() {
  const host = $("sensitivity-ticks");
  if (!host?.children || !host.appendChild || host.children.length > 0) return;
  for (let i = 0; i < TICK_COUNT; i++) {
    const s = document.createElement("span");
    s.className = `ui-tick${i % 5 === 0 ? " major" : ""}`;
    host.appendChild(s);
  }
}

function syncSensitivityRuler(val) {
  initSensitivityRuler();
  const ruler = $("sensitivity-ruler");
  const ticksHost = $("sensitivity-ticks");
  const min = 0.5, max = 3.0;
  const pct = Math.max(0, Math.min(100, ((Number(val) - min) / (max - min)) * 100));
  ruler?.style?.setProperty?.("--ruler-pct", `${pct}%`);
  if (ticksHost?.children) {
    [...ticksHost.children].forEach((el, idx) => {
      el.classList?.toggle("passed", (idx / (TICK_COUNT - 1)) * 100 <= pct);
    });
  }
}

function isLandscapeShell() {
  if (typeof window === "undefined") return false;
  return Boolean(document.body?.classList?.contains("is-fullscreen") || (window.innerWidth > window.innerHeight && !(window.innerWidth >= 900 && window.innerHeight >= 520)));
}

function scheduleDockAutoHide() {
  clearTimeout(dockHideTimer);
  const shell = $("app-shell");
  if (!shell) return;
  shell.classList.remove("dock-hidden");
  if (!isLandscapeShell()) return;
  dockHideTimer = setTimeout(() => {
    if (!activeOverlay && isLandscapeShell()) shell.classList.add("dock-hidden");
  }, 3000);
}

function syncDockSelection() {
  const st = store.getState();
  const modsActive = st.activeMods.length > 0 || st.lockedMods.length > 0 || st.dragging;
  const kbOpen = !$("keyboard-drawer")?.classList?.contains("hidden");

  $("dock-btn-keys")?.classList.toggle("selected", modBarOpen || modsActive);
  $("dock-btn-keys")?.setAttribute("aria-expanded", String(modBarOpen));
  $("dock-item-keys")?.classList.toggle("active", modBarOpen || modsActive);

  $("dock-btn-commands")?.classList.toggle("selected", !$("sheet-commands")?.classList?.contains("hidden"));
  $("dock-item-commands")?.classList.toggle("active", !$("sheet-commands")?.classList?.contains("hidden"));

  const typeBtn = $("dock-btn-type");
  if (typeBtn) {
    typeBtn.classList.remove("accent");
    typeBtn.classList.toggle("selected", kbOpen);
  }
  $("dock-item-type")?.classList.toggle("active", kbOpen);

  $("dock-btn-display")?.classList.toggle("selected", !$("sheet-display")?.classList?.contains("hidden"));
  $("dock-item-display")?.classList.toggle("active", !$("sheet-display")?.classList?.contains("hidden"));

  $("dock-btn-mac")?.classList.toggle("selected", !$("sheet-mac")?.classList?.contains("hidden"));
  $("dock-item-mac")?.classList.toggle("active", !$("sheet-mac")?.classList?.contains("hidden"));
}

const withMods = (payload) => { const mods = store.getMods(); return mods.length ? { ...payload, mods } : payload; };

let screenClient = null, trackpadEngine = null, keyboard = null;

const conn = new ConnectionManager({
  store,
  onMessage: (msg) => {
    if (msg.t === "auth_ok") { loggedOut = false; syncDrag(false); screenClient?.resetCursorSync(); refreshAll(); sendLatencyPing(); }
    else if (msg.t === "cursor") screenClient?.applyCursorSync(msg);
    else if (msg.t === "cursor_shape") screenClient?.applyCursorShape(msg);
    else if (msg.t === "focus_hint") keyboard?.applyFocusHint(msg);
    else if (msg.t === "pong" && typeof msg.c === "number" && screenClient) {
      const rtt = Math.max(1, Math.round(performance.now() - msg.c));
      screenClient.metrics.moveRttMs = rtt;
      rttHistory.push(rtt);
      if (rttHistory.length > RTT_HISTORY_MAX) rttHistory.shift();
      renderStatsTiles();
    }
  },
  onAuthRequired: openPairModal,
  onProtocolMismatch: () => $("banner-reload")?.classList.remove("hidden"),
  onReleaseAll: () => { stopMacPingLoop(); syncDrag(false); keyboard?.releaseAllMods(); },
  onStatusUpdate: () => renderStatus(),
  onHud: showHud,
});

const sendControl = (payload) => conn.send(payload);

function triggerClickRipple() {
  const ripple = $("click-ripple");
  const vp = $("screen-viewport");
  if (!ripple || !vp || !screenClient?.active) return;
  const rect = vp.getBoundingClientRect();
  const x = (screenClient.cursorNx ?? 0.5) * rect.width;
  const y = (screenClient.cursorNy ?? 0.5) * rect.height;
  ripple.style.setProperty("--rx", `${x.toFixed(1)}px`);
  ripple.style.setProperty("--ry", `${y.toFixed(1)}px`);
  ripple.classList.remove("show");
  void ripple.offsetWidth;
  ripple.classList.add("show");
}

function maybeOpenKeyboardOnTap(btn) {
  triggerClickRipple();
  if (btn !== "left" || !store.getState().autoKeyboard) return;
  if (!screenClient?.cursorIsIBeam && !store.getState().focusHintLocked) return;
  if (store.getState().focusHintLocked) store.setState({ secureInput: true });
  keyboard?.open({ focus: true });
}

screenClient = new ScreenClient({
  stage: $("screen-stage"), viewport: $("screen-viewport"), videoEl: $("screen-video"), jpegEl: $("screen-jpeg"),
  cursorEl: $("local-cursor"), statsEl: $("stats-overlay"), placeholderEl: $("screen-placeholder"),
  placeholderTextEl: $("screen-placeholder-text"), badgeEl: $("stream-badge"), zoomResetBtn: $("btn-zoom-reset"),
  store, getToken: () => store.getState().token, getProtocol: () => PROTOCOL_VERSION, sendControl,
  onProtocolMismatch: () => $("banner-reload")?.classList.remove("hidden"),
  onTapClick: maybeOpenKeyboardOnTap, onHud: showHud, onAudioAvailability: () => renderUI(),
  onStateChange: (active, mode = "idle") => {
    const toggle = $("btn-stream-toggle");
    if (toggle) {
      toggle.classList.toggle("primary", !active);
      toggle.classList.toggle("destructive-outline", active);
      toggle.textContent = active ? "Dừng xem màn hình" : "Xem màn hình";
    }
    $("cta-ring-wrap")?.classList.toggle("is-connecting", mode === "connecting");
    const showRetry = active && ((mode === "jpeg" && screenClient.transportPref !== "jpeg") || mode === "webrtc_error");
    $("btn-retry-webrtc")?.classList.toggle("hidden", !showRetry);
    if (!active) syncDrag(false);
    renderUI();
    renderStatsTiles();
  },
});

trackpadEngine = new UnifiedGestureEngine({
  element: $("trackpad"), surface: "trackpad", store, onHud: showHud, onTapClick: maybeOpenKeyboardOnTap,
  getProfile: () => store.getState().trackpadProfile,
  getSettings: () => { const s = store.getState(); return { sensitivity: s.sensitivity, naturalScroll: s.naturalScroll, gestureFingers: s.gestureFingers }; },
  send: (p) => {
    if (!store.getState().trackpadHintSeen && p?.t) store.setState({ trackpadHintSeen: true });
    if (p && (p.t === "move" || p.t === "scroll")) return screenClient.sendFastMove({ ...p, c: Math.round(performance.now()) }, { reliable: Boolean(p._reliable) });
    if (p && (p.t === "click" || p.t === "gesture" || p.t === "key")) screenClient.noteInteraction();
    return sendControl(p);
  },
});

keyboard = new KeyboardController({
  store, send: sendControl, onHud: showHud,
  getElements: () => ({
    drawer: $("keyboard-drawer"),
    input: $("kb-text-input"),
    sendBtn: $("kb-return-btn"),
    sendTextBtn: $("kb-send-no-enter"),
    modeToggle: $("kb-live-toggle"),
    liveToggle: $("kb-live-toggle"),
    closeBtn: $("kb-close-btn"),
    modButtons: document.querySelectorAll("[data-mod]"),
  }),
});

function syncDrag(active) {
  const onFlag = Boolean(active);
  store.setState({ dragging: onFlag });
  trackpadEngine?.syncDrag(onFlag);
  screenClient?.gestureEngine?.syncDrag(onFlag);
  if (screenClient) screenClient.dragActive = onFlag;
  setPressed($("btn-drag-lock"), onFlag);
  setPressed($("btn-drag-a11y"), onFlag);
  syncDockSelection();
}

function sendComboOrGesture(el) {
  const combo = el?.dataset?.combo;
  if (combo) {
    const [key, modStr = ""] = combo.split(":");
    const mods = [...new Set([...store.getMods(), ...modStr.split(",").filter(Boolean)])];
    if (sendControl({ t: "key", key, mods })) { showHud(el.textContent?.trim() || `${mods.join("+")}+${key}`); store.consumeOneShotMods(); }
    else showHud(translateServerError("Chưa kết nối tới Mac"), { isError: true });
    return;
  }
  if (el?.dataset?.key) {
    const mods = store.getMods();
    if (sendControl({ t: "key", key: el.dataset.key, mods })) { showHud(el.textContent?.trim() || el.dataset.key); store.consumeOneShotMods(); }
    else showHud("Chưa kết nối tới Mac", { isError: true });
    return;
  }
  if (el?.dataset?.gesture) {
    if (sendControl({ t: "gesture", name: el.dataset.gesture })) showHud(el.getAttribute("aria-label") || el.textContent?.trim() || el.dataset.gesture);
    else showHud("Chưa kết nối tới Mac", { isError: true });
  }
}

function sendClick(btn) {
  if (btn === "left" && store.getState().dragging) {
    if (sendControl({ t: "up", btn: "left" })) { syncDrag(false); showHud("Đã thả chuột"); }
    else showHud("Chưa kết nối tới Mac", { isError: true });
    return;
  }
  const payload = withMods({ t: "click", btn, count: 1 });
  if (sendControl(payload)) { if (payload.mods) store.consumeOneShotMods(); }
  else showHud("Chưa kết nối tới Mac", { isError: true });
}

function formatHostName(raw) {
  const name = String(raw || "MacRemote").trim();
  return name.replace(/\.local$/i, "") || "MacRemote";
}

function resolveEffectiveTheme(pref) {
  if (pref === "light" || pref === "dark") return pref;
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return "dark";
}

function cssColorToHex(raw) {
  const val = String(raw || "").trim();
  if (/^#[0-9a-f]{6}$/i.test(val)) return val.toLowerCase();
  if (typeof document === "undefined") return "";
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    ctx.fillStyle = val;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  } catch {
    return "";
  }
}

function applyTheme(pref = store.getState().theme) {
  const resolved = resolveEffectiveTheme(pref);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root?.classList?.toggle("dark", resolved === "dark");
    root?.setAttribute("data-theme", resolved);
    const meta = document.querySelector?.('meta[name="theme-color"]');
    if (meta && typeof getComputedStyle === "function" && root) {
      const bg = getComputedStyle(root).getPropertyValue("--background").trim();
      const hex = cssColorToHex(bg);
      if (hex) meta.setAttribute("content", hex);
    }
  }
}

function syncStatRuler(id, pct) {
  const el = $(id);
  if (!el) return;
  if (pct == null) {
    el.setAttribute("data-empty", "true");
    return;
  }
  el.setAttribute("data-empty", "false");
  el.style?.setProperty?.("--needle-pct", `${pct}%`);
}

function renderTelemetrySparkline(st, rtt) {
  const pathLabel = $("telemetry-path-label");
  const statusPill = $("telemetry-status-pill");
  const lineEl = $("telemetry-line");
  const areaEl = $("telemetry-area");
  const nodesEl = $("telemetry-nodes");

  if (pathLabel) {
    pathLabel.textContent = st.streamState === "webrtc"
      ? "Độ ổn định WebRTC"
      : (st.streamState === "jpeg" ? "Độ ổn định tương thích" : "Độ ổn định kết nối");
  }
  if (statusPill) {
    if (st.connState !== "online") statusPill.textContent = "Chờ kết nối";
    else if (rtt == null || rtt <= 0) statusPill.textContent = "Đang đo…";
    else if (rtt < 60) statusPill.textContent = "Rất mượt";
    else if (rtt < 150) statusPill.textContent = "Ổn định";
    else statusPill.textContent = "Trễ cao";
  }

  if (!lineEl || !areaEl) return;
  const { linePath, areaPath, highlights } = buildSparklinePath(rttHistory, 320, 42);
  lineEl.setAttribute("d", linePath);
  areaEl.setAttribute("d", areaPath);
  if (nodesEl) {
    nodesEl.innerHTML = highlights
      .map(
        (pt) =>
          `<circle class="ui-telemetry-node-halo" cx="${pt.x}" cy="${pt.y}" r="6" />` +
          `<circle class="ui-telemetry-node-core" cx="${pt.x}" cy="${pt.y}" r="2.75" />`
      )
      .join("");
  }
}

function renderStatsTiles() {
  const st = store.getState();
  const battPct = st.battery?.percent != null ? `${st.battery.percent}%` : "—";
  if ($("stat-battery-val")) $("stat-battery-val").textContent = battPct;
  if ($("stat-battery-sub")) {
    $("stat-battery-sub").textContent = st.battery?.percent == null ? "Chưa có dữ liệu" : (st.battery.charging ? "Đang sạc" : "Đang dùng pin");
  }
  syncStatRuler("stat-battery-ruler", computeBatteryNeedlePct(st.battery?.percent));

  const rtt = screenClient?.metrics?.moveRttMs;
  if ($("stat-latency-val")) $("stat-latency-val").textContent = rtt != null && rtt > 0 ? `${rtt} ms` : "—";
  if ($("stat-latency-sub")) {
    const label = st.streamState === "webrtc" ? "WebRTC" : (st.streamState === "jpeg" ? "Chế độ tương thích" : (st.connState === "online" ? "Đã kết nối" : "Chưa đo"));
    $("stat-latency-sub").textContent = label;
  }
  syncStatRuler("stat-latency-ruler", computeLatencyNeedlePct(rtt));
  renderTelemetrySparkline(st, rtt);

  // Quality pill on HUD: hidden when idle; dot color by RTT; text only when abnormal
  const badge = $("stream-badge");
  const dot = $("stream-quality-dot");
  const txt = $("stream-badge-text");
  const live = st.streamState === "webrtc" || st.streamState === "jpeg";
  if (badge) badge.classList.toggle("hidden", !live && st.connState !== "reconnecting");
  if (dot) {
    dot.classList.remove("warn", "bad");
    if (st.connState === "reconnecting" || (rtt != null && rtt >= 150)) dot.classList.add("bad");
    else if (st.streamState === "jpeg" || (rtt != null && rtt >= 60)) dot.classList.add("warn");
  }
  if (txt) {
    if (st.connState === "reconnecting") txt.textContent = "Đang nối lại";
    else if (st.streamState === "jpeg") txt.textContent = "Tương thích";
    else if (rtt != null && rtt > 0) txt.textContent = `${rtt} ms`;
    else txt.textContent = "Đang xem";
  }
}

function renderActiveChips() {
  const host = $("active-state-chips");
  if (!host) return;
  const st = store.getState();
  const chips = [
    st.dragging && { key: "dragging", label: "Đang kéo thả", icon: "trackpad" },
    st.privacyDim && { key: "privacyDim", label: "Đang làm tối màn hình Mac", icon: "eye-off" },
    st.muteMac && { key: "muteMac", label: "Đã tắt tiếng Mac", icon: "mute" },
  ].filter(Boolean);
  host.innerHTML = "";
  host.classList.toggle("hidden", chips.length === 0);
  for (const c of chips) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "state-chip";
    btn.dataset.clearState = c.key;
    btn.setAttribute("aria-label", `Tắt ${c.label}`);
    btn.innerHTML = `${renderIcon(c.icon, "ui-svg", 16)}<span>${esc(c.label)}</span>${renderIcon("close", "ui-svg", 14)}`;
    host.appendChild(btn);
  }
}

function renderCmdFilterVisibility() {
  const filter = store.getState().cmdFilter || "all";
  $$("[data-cmd-filter]").forEach((b) => {
    const active = b.dataset.cmdFilter === filter;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });
  const showPinned = (filter === "all" || filter === "apps") && store.getState().pinnedShortcuts.length > 0 && store.getState().shortcuts.length > 0;
  $("cmd-sec-pinned")?.classList.toggle("hidden", !showPinned);
  $("cmd-sec-gestures")?.classList.toggle("hidden", !(filter === "all" || filter === "gestures"));
  $("cmd-sec-combos")?.classList.toggle("hidden", !(filter === "all" || filter === "combos"));
  $("cmd-sec-fkeys")?.classList.toggle("hidden", filter !== "fkeys");
  $("cmd-sec-shortcuts")?.classList.toggle("hidden", !(filter === "all" || filter === "apps" || filter === "media"));
}

function renderUI() {
  const st = store.getState();
  const avail = getControlAvailability(st);
  applyTheme(st.theme);

  const online = st.connState === "online";
  const connecting = st.connState === "connecting" || st.connState === "reconnecting";
  for (const id of ["conn-dot", "mac-sheet-dot"]) {
    const dot = $(id);
    if (!dot) continue;
    dot.classList.remove("online", "connecting");
    if (online) dot.classList.add("online");
    else if (connecting) dot.classList.add("connecting");
  }

  const cleanHost = formatHostName(st.hostName);
  if ($("host-name")) $("host-name").textContent = cleanHost;
  if ($("sheet-mac-title")) $("sheet-mac-title").textContent = cleanHost;
  if ($("host-meta")) {
    $("host-meta").textContent = avail.connLabel;
    $("host-meta").classList.toggle("is-normal", online);
  }
  if ($("mac-sheet-status")) $("mac-sheet-status").textContent = avail.connLabel;

  const battPct = st.battery?.percent != null ? `${st.battery.percent}%` : "";
  if ($("battery-badge")) {
    const icon = renderIcon(st.battery?.charging ? "battery-charging" : "battery", "ui-svg", 15);
    $("battery-badge").innerHTML = battPct ? `${icon}<span>${esc(battPct)}</span>` : "";
    $("battery-badge").classList.toggle("hidden", !battPct);
  }

  const shell = $("app-shell");
  shell?.classList.toggle("is-offline", !avail.canControl);
  $("banner-offline")?.classList.toggle("hidden", avail.canControl || !st.token || st.connState === "protocol_mismatch");
  if (st.connState === "protocol_mismatch") $("banner-reload")?.classList.remove("hidden");

  // Reconnecting dimmed frame
  const stageEl = $("screen-stage");
  if (stageEl) {
    const live = st.streamState === "webrtc" || st.streamState === "jpeg";
    stageEl.setAttribute("data-stream-live", String(live));
    stageEl.setAttribute("data-reconnecting", String(live && st.connState === "reconnecting"));
  }

  const viewCtrl = $("view-control");
  const splitMode = st.splitMode || "screen";
  const splitIndex = splitMode === "balanced" ? 0 : (splitMode === "full" ? 2 : 1);
  if (viewCtrl) viewCtrl.setAttribute("data-split", splitMode);
  $("split-handle")?.setAttribute("aria-valuenow", String(splitIndex));

  // Trackpad hint fades after first touch
  $("trackpad-hint")?.classList.toggle("dismissed", Boolean(st.trackpadHintSeen));
  $("a11y-mouse-bar")?.classList.toggle("hidden", !st.showMouseButtons);
  $("control-mod-bar")?.classList.toggle("hidden", !modBarOpen);

  // Disable actions requiring active connection
  const hasToken = Boolean(st.token);
  if ($("btn-logout-token")) $("btn-logout-token").disabled = !hasToken;
  $$("[data-power]").forEach((b) => { b.disabled = !avail.canControl; });
  if ($("switch-keep-awake")) $("switch-keep-awake").disabled = !avail.canControl;
  if ($("btn-mac-sleep")) $("btn-mac-sleep").disabled = !avail.canControl;
  if ($("btn-sync-trackpad")) $("btn-sync-trackpad").disabled = !avail.canControl;
  $$("[data-copy-shortcut]").forEach((b) => { b.disabled = !hasToken; });
  if ($("sc-url-power") && typeof location !== "undefined" && !$("sc-url-power").textContent) {
    $("sc-url-power").textContent = `${location.origin}/api/action/power`;
  }

  // QualityPicker sync
  $$("[data-quality-opt]").forEach((opt) => {
    const q = opt.dataset.qualityOpt;
    const active = q === st.quality;
    opt.classList.toggle("active", active);
    const btn = opt.querySelector("[data-quality]");
    if (btn) setPressed(btn, active);
  });

  // Unified 2-position touch mode selector + HUD touch chip
  const isDirect = st.screenTouchMode !== "trackpad";
  setPressed($("btn-touch-direct"), isDirect);
  setPressed($("btn-touch-trackpad"), !isDirect);
  if ($("dock-btn-touch-mode")) {
    $("dock-btn-touch-mode").setAttribute("aria-pressed", String(isDirect));
    $("dock-btn-touch-mode").setAttribute("aria-label", isDirect ? "Chạm thẳng" : "Di chuột");
  }
  const hudTouch = $("btn-hud-touch-mode");
  const hudTouchLabel = $("hud-touch-label");
  if (hudTouch && hudTouchLabel) {
    if (st.dragging) {
      hudTouch.classList.add("is-dragging");
      hudTouchLabel.textContent = "Đang kéo";
      hudTouch.setAttribute("aria-label", "Đang kéo thả — chạm để thả");
    } else {
      hudTouch.classList.remove("is-dragging");
      hudTouchLabel.textContent = isDirect ? "Chạm thẳng" : "Di chuột";
      hudTouch.setAttribute("aria-label", `Đổi chế độ chạm: ${isDirect ? "Chạm thẳng" : "Di chuột"}`);
    }
  }

  // Switches in Display & Mac sheets
  if ($("switch-audio")) {
    $("switch-audio").checked = Boolean(st.audioEnabled && !st.audioUnavailableReason && avail.canAudio);
    $("switch-audio").disabled = st.streamState === "jpeg";
  }
  const audioHint = $("audio-hint");
  if (audioHint) {
    audioHint.textContent = st.audioUnavailableReason || "";
    audioHint.classList.toggle("hidden", !st.audioUnavailableReason);
  }
  if ($("switch-keep-quiet")) $("switch-keep-quiet").checked = Boolean(st.muteMac);
  if ($("switch-privacy-dim")) $("switch-privacy-dim").checked = Boolean(st.privacyDim);
  if ($("switch-stats")) $("switch-stats").checked = Boolean(st.statsVisible);
  if ($("switch-cursor")) $("switch-cursor").checked = Boolean(st.cursorVisible);
  if ($("switch-keep-awake")) $("switch-keep-awake").checked = Boolean(keepAwake);

  // Theme ToggleGroup
  const themePref = st.theme || "system";
  $$("[data-theme-pref]").forEach((b) => setPressed(b, b.dataset.themePref === themePref));
  if ($("val-theme-summary")) $("val-theme-summary").textContent = THEME_LABELS[themePref] || "Hệ thống";

  // Trackpad prefs
  if ($("range-sensitivity") && Number($("range-sensitivity").value) !== st.sensitivity) $("range-sensitivity").value = String(st.sensitivity);
  if ($("lbl-sensitivity")) $("lbl-sensitivity").textContent = `${Number(st.sensitivity).toFixed(1)}x`;
  if ($("val-sensitivity-summary")) $("val-sensitivity-summary").textContent = `${Number(st.sensitivity).toFixed(1)}x`;
  syncSensitivityRuler(st.sensitivity);
  if ($("chk-natural-override")) $("chk-natural-override").checked = Boolean(st.naturalScroll);
  if ($("chk-auto-keyboard")) $("chk-auto-keyboard").checked = Boolean(st.autoKeyboard);
  if ($("chk-show-mouse-buttons")) $("chk-show-mouse-buttons").checked = Boolean(st.showMouseButtons);
  if ($("select-gesture-fingers")) $("select-gesture-fingers").value = st.gestureFingers;
  if ($("select-transport")) $("select-transport").value = st.transport;

  $("btn-unlock-open")?.classList.toggle("hidden", !(st.unlockEnabled && st.screenLocked));
  $("btn-stage-unlock")?.classList.toggle("hidden", !(st.unlockEnabled && st.screenLocked));

  renderActiveChips();
  renderStatsTiles();
  renderCmdFilterVisibility();
  syncDockSelection();
  syncKbInputAction();
}

function renderStatus() {
  const st = store.getState(), s = st.statusData, profile = st.trackpadProfile;
  if (!s) return renderUI();
  if (s.protocol && s.protocol !== PROTOCOL_VERSION) $("banner-reload")?.classList.remove("hidden");

  const missing = [
    s.accessibility_granted === false && "Trợ năng (Accessibility)",
    s.screen_recording_granted === false && "Ghi màn hình (Screen Recording)",
  ].filter(Boolean);
  $("perm-overlay")?.classList.toggle("hidden", !missing.length);
  if (missing.length && $("banner-perm-text")) {
    $("banner-perm-text").textContent = `Thiếu quyền macOS: ${missing.join(", ")}. Mở Cài đặt hệ thống → Quyền riêng tư & Bảo mật để bật cho MacRemote.`;
  }

  keepAwake = Boolean(s.keep_awake);
  const feat = s.features || {};
  $("row-keep-quiet")?.classList.toggle("hidden", !feat.keep_quiet);
  $("switch-audio")?.closest?.(".ui-list-row")?.classList.toggle("hidden", !feat.audio);
  const disp = st.displays.find((d) => String(d.id) === $("select-display")?.value) || st.displays[0];
  $("row-privacy-dim")?.classList.toggle("hidden", !Boolean(feat.privacy_dim && (disp ? disp.can_dim !== false : true)));

  if (profile?.launchpad_label) {
    $("btn-launchpad-chip")?.setAttribute("aria-label", profile.launchpad_label);
    if ($("lbl-launchpad-chip")) $("lbl-launchpad-chip").textContent = profile.launchpad_label;
  }
  if ($("wol-mac")) $("wol-mac").textContent = s.mac_address || "Không tìm thấy";
  if ($("sc-url-power") && typeof location !== "undefined") $("sc-url-power").textContent = `${location.origin}/api/action/power`;

  const batt = s.battery?.percent != null ? `${s.battery.percent}%${s.battery.charging ? " ⚡" : ""}` : "—";
  if ($("status-kv")) {
    const rows = [
      ["Phiên bản", `v${s.version} (giao thức ${s.protocol})`],
      ["Pin", batt],
      ["Quyền Trợ năng", s.accessibility_granted ? "Đã cấp" : "Thiếu"],
      ["Quyền Ghi màn hình", s.screen_recording_granted ? "Đã cấp" : "Thiếu"],
      ["Máy đang xem", String(s.streaming_clients ?? 0)],
      ["Cuộn tự nhiên", profile ? (profile.natural_scroll ? "Bật" : "Tắt") : "—"],
      ["Kéo 3 ngón", profile ? (profile.three_finger_drag ? "Bật" : "Tắt") : "—"],
      ["Vuốt đổi màn", profile ? `${profile.gesture_finger_count} ngón` : "—"],
    ];
    $("status-kv").innerHTML = rows.map(([k, v]) => `<div class="kv-item"><span class="kv-key">${esc(k)}</span><span>${esc(v)}</span></div>`).join("");
  }
  renderUI();
}

function renderDisplays() {
  const sel = $("select-display");
  if (!sel) return;
  const displays = store.getState().displays, current = sel.value;
  sel.innerHTML = "";
  if (!displays.length) {
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = store.getState().token ? "Chưa có màn hình" : "Cần ghép nối";
    sel.appendChild(empty);
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  for (const d of displays) {
    const opt = document.createElement("option");
    opt.value = String(d.id);
    opt.textContent = `${d.name} (${d.width}×${d.height})`;
    sel.appendChild(opt);
  }
  if (current && [...sel.options].some((o) => o.value === current)) sel.value = current;
  if (sel.value) {
    const c = displays.find((d) => String(d.id) === sel.value);
    screenClient?.setDisplay(sel.value, c?.width, c?.height);
  }
}

function createShortcutRow(sc) {
  const isPinned = store.getState().pinnedShortcuts.includes(sc.id);
  const item = document.createElement("div");
  item.className = "shortcut-item";
  item.dataset.shortcutId = sc.id;

  const runBtn = document.createElement("button");
  runBtn.type = "button";
  runBtn.className = "shortcut-run";
  runBtn.innerHTML = `<span class="shortcut-icon">${renderIcon(sc.icon || "zap")}</span><span class="shortcut-text"><span class="shortcut-group">${esc(sc.group || "")}</span><span class="shortcut-label">${esc(sc.label)}</span></span>`;
  on(runBtn, "click", async () => {
    try { await conn.apiFetch("/api/action/shortcut", { method: "POST", body: JSON.stringify({ id: sc.id }) }); showHud(sc.label); }
    catch (err) { showHud(err?.message || "Không chạy được phím tắt", { isError: true }); }
  });
  item.appendChild(runBtn);

  const actions = document.createElement("div");
  actions.className = "shortcut-actions";
  const pin = document.createElement("button");
  pin.type = "button";
  pin.className = `shortcut-pin${isPinned ? " pinned" : ""}`;
  pin.setAttribute("aria-pressed", String(isPinned));
  pin.setAttribute("aria-label", `${isPinned ? "Bỏ ghim" : "Ghim"} ${sc.label}`);
  pin.innerHTML = renderIcon(isPinned ? "pin-filled" : "pin", "ui-svg", 18);
  on(pin, "click", () => {
    const list = [...store.getState().pinnedShortcuts], i = list.indexOf(sc.id);
    if (i >= 0) list.splice(i, 1); else list.push(sc.id);
    store.setState({ pinnedShortcuts: list });
    renderShortcuts();
  });
  actions.appendChild(pin);
  item.appendChild(actions);
  return item;
}

function renderShortcuts() {
  const listEl = $("shortcuts-grid"), pinnedEl = $("pinned-shortcuts-grid");
  if (!listEl || !pinnedEl) return;
  const { shortcuts, pinnedShortcuts, token, cmdFilter, cmdEditMode } = store.getState();
  const byId = new Map(shortcuts.map((s) => [s.id, s]));
  listEl.innerHTML = "";
  pinnedEl.innerHTML = "";

  if ($("btn-cmd-edit")) $("btn-cmd-edit").textContent = cmdEditMode ? "Xong" : "Sửa";

  if (shortcutsState === "loading") {
    listEl.innerHTML = `<div class="cmd-state-box"><span class="ui-spinner" aria-hidden="true"></span><span>Đang tải danh sách phím tắt…</span></div>`;
    renderCmdFilterVisibility();
    return;
  }
  if (shortcutsState === "error") {
    listEl.innerHTML = `<div class="cmd-state-box"><span>${esc(shortcutsErrorMsg || "Không tải được danh sách phím tắt.")}</span><button id="btn-retry-shortcuts" class="ui-btn secondary" type="button">Thử lại</button></div>`;
    on($("btn-retry-shortcuts"), "click", refreshAll);
    renderCmdFilterVisibility();
    return;
  }
  if (!shortcuts.length) {
    const msg = token ? "Chưa có phím tắt nào." : "Hãy ghép nối Mac để tải phím tắt.";
    listEl.innerHTML = `<div class="cmd-state-box"><span>${esc(msg)}</span></div>`;
    renderCmdFilterVisibility();
    return;
  }

  const filtered = shortcuts.filter((sc) => {
    if (cmdFilter === "apps") return /ứng dụng|app/i.test(sc.group || "");
    if (cmdFilter === "media") return /phương tiện|media/i.test(sc.group || "");
    return true;
  });
  if (!filtered.length) {
    listEl.innerHTML = `<div class="cmd-state-box"><span>Không có phím tắt thuộc nhóm này.</span></div>`;
  } else {
    filtered.forEach((sc) => listEl.appendChild(createShortcutRow(sc)));
  }

  const ordered = pinnedShortcuts.map((id) => byId.get(id)).filter(Boolean);
  ordered.forEach((sc, index) => {
    const tile = document.createElement("div");
    tile.className = "cmd-pinned-tile";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cmd-pinned-btn";
    btn.innerHTML = `${renderIcon(sc.icon || "zap", "ui-svg", 20)}<span class="cmd-pinned-label">${esc(sc.label)}</span>`;
    on(btn, "click", async () => {
      try { await conn.apiFetch("/api/action/shortcut", { method: "POST", body: JSON.stringify({ id: sc.id }) }); showHud(sc.label); }
      catch (err) { showHud(err?.message || "Không chạy được phím tắt", { isError: true }); }
    });
    tile.appendChild(btn);
    if (cmdEditMode) {
      const ctrl = document.createElement("div");
      ctrl.className = "cmd-edit-controls";
      for (const [delta, icon, label, disabled] of [[-1, "chevron-left", "trước", index === 0], [1, "chevron-right", "sau", index === ordered.length - 1]]) {
        const mv = document.createElement("button");
        mv.type = "button";
        mv.className = "ui-icon-btn ghost shortcut-reorder";
        mv.disabled = disabled;
        mv.setAttribute("aria-label", `Di chuyển ${sc.label} sang ${label}`);
        mv.innerHTML = renderIcon(icon, "ui-svg", 16);
        on(mv, "click", () => {
          const next = [...store.getState().pinnedShortcuts], i = next.indexOf(sc.id), j = i + delta;
          if (i >= 0 && j >= 0 && j < next.length) { [next[i], next[j]] = [next[j], next[i]]; store.setState({ pinnedShortcuts: next }); renderShortcuts(); }
        });
        ctrl.appendChild(mv);
      }
      tile.appendChild(ctrl);
    }
    pinnedEl.appendChild(tile);
  });

  renderCmdFilterVisibility();
}

async function refreshAll() {
  if (!store.getState().token) {
    renderDisplays();
    renderShortcuts();
    return;
  }
  shortcutsState = "loading";
  renderShortcuts();
  try {
    const [status, profile, displays, shortcuts] = await Promise.all([
      conn.apiFetch("/api/status"),
      conn.apiFetch("/api/trackpad-profile"),
      conn.apiFetch("/api/displays"),
      conn.apiFetch("/api/shortcuts"),
    ]);
    shortcutsState = "ready";
    store.setState({
      statusData: status, battery: status?.battery ?? null,
      screenLocked: Boolean(status?.screen_locked), unlockEnabled: Boolean(status?.features?.unlock),
      privacyDim: Boolean(status?.privacy_dim_active), muteMac: Boolean(status?.mute_mac_active),
      trackpadProfile: profile || null, displays: displays?.displays || [], shortcuts: shortcuts?.shortcuts || [],
      ...(status?.hostname ? { hostName: status.hostname } : {}),
    });
    trackpadEngine?.setProfile(profile || null);
    screenClient?.gestureEngine?.setProfile(profile || null);
    renderStatus();
    renderDisplays();
    renderShortcuts();
  } catch (err) {
    shortcutsState = "error";
    shortcutsErrorMsg = err?.message || "Không tải được dữ liệu từ Mac.";
    renderShortcuts();
  }
}

async function setPrivacyDim(desired) {
  try {
    const res = await conn.apiFetch("/api/stream/options", { method: "POST", body: JSON.stringify({ display_id: Number($("select-display")?.value) || 1, privacy_dim: desired }) });
    store.setState({ privacyDim: Boolean(res.privacy_dim) });
    showHud(desired && !res.privacy_dim ? "Màn hình này không hỗ trợ làm tối" : (res.privacy_dim ? "Đã làm tối màn hình Mac" : "Đã khôi phục độ sáng"), { isError: desired && !res.privacy_dim });
  } catch (err) { showHud(err?.message || "Không đổi được độ sáng màn hình", { isError: true }); }
}

async function setMuteMac(desired) {
  try {
    const res = await conn.apiFetch("/api/stream/options", { method: "POST", body: JSON.stringify({ mute_mac: desired }) });
    store.setState({ muteMac: Boolean(res.mute_mac) });
    showHud(res.mute_mac ? "Đã tắt tiếng Mac" : "Đã mở lại tiếng Mac");
  } catch (err) { showHud(err?.message || "Không đổi được trạng thái âm thanh", { isError: true }); }
}

function setDisplaySubpage(page) {
  $("display-page-main")?.classList.toggle("hidden", page !== "main");
  $("display-page-advanced")?.classList.toggle("hidden", page !== "advanced");
}

function setMacSubpage(page) {
  ["main", "trackpad", "theme", "automation", "diagnostics"].forEach((p) => {
    $(`mac-page-${p}`)?.classList.toggle("hidden", p !== page);
  });
}

function enterFullscreen() {
  closeAllSheets();
  screenClient?.setFullscreen(true);
  document.body?.classList.add("is-fullscreen");
  scheduleDockAutoHide();
}

function exitFullscreen() {
  clearTimeout(dockHideTimer);
  screenClient?.setFullscreen(false);
  document.body?.classList.remove("is-fullscreen");
  $("app-shell")?.classList.remove("dock-hidden");
}

function wireUI() {
  // Active state chips clear handler
  on($("active-state-chips"), "click", (e) => {
    const key = e.target?.closest?.("[data-clear-state]")?.dataset?.clearState;
    if (key === "dragging") { sendControl({ t: "up", btn: "left" }); syncDrag(false); showHud("Đã thả chuột"); }
    else if (key === "privacyDim") setPrivacyDim(false);
    else if (key === "muteMac") setMuteMac(false);
  });

  // Dock actions
  on($("dock-btn-keys"), "click", () => {
    modBarOpen = !modBarOpen;
    if (!modBarOpen) keyboard?.releaseAllMods();
    renderUI();
  });
  on($("dock-btn-type"), "click", () => {
    const drawer = $("keyboard-drawer");
    if (!drawer) return;
    if (drawer.classList.contains("hidden")) {
      keyboard?.open({ focus: true });
      screenClient?.enterKeyboardZoom();
    } else {
      keyboard?.close();
      screenClient?.exitKeyboardZoom();
    }
    syncDockSelection();
  });
  on($("dock-btn-touch-mode"), "click", () => {
    screenClient.setScreenAsTrackpad(store.getState().screenTouchMode !== "trackpad");
    scheduleDockAutoHide();
  });
  on($("dock-btn-exit-fs"), "click", exitFullscreen);
  on($("dock-reveal-edge"), "click", scheduleDockAutoHide);

  // Quality pill opens Hiển thị > Nâng cao
  on($("stream-badge"), "click", () => {
    setDisplaySubpage("advanced");
    openOverlay($("sheet-display"));
  });

  // HUD touch-mode chip toggles Di chuột <-> Chạm thẳng, or releases drag
  on($("btn-hud-touch-mode"), "click", () => {
    if (store.getState().dragging) {
      sendControl({ t: "up", btn: "left" });
      syncDrag(false);
      showHud("Đã thả chuột");
      return;
    }
    screenClient.setScreenAsTrackpad(store.getState().screenTouchMode !== "trackpad");
  });

  // Quick right-click button inside Chuột bar
  on($("btn-quick-right-click"), "click", () => sendClick("right"));

  // Sheet triggers + 2-detent swipe-to-dismiss Drawer
  $$("[data-open-sheet]").forEach((t) => on(t, "click", () => {
    const id = t.dataset.openSheet;
    if (id === "sheet-display") setDisplaySubpage("main");
    if (id === "sheet-mac") setMacSubpage("main");
    openOverlay($(id));
  }));

  SHEET_IDS.forEach((id) => {
    const backdrop = $(id);
    on(backdrop, "click", (e) => {
      if (e.target === backdrop || e.target?.closest?.("[data-close-sheet]")) closeOverlay(backdrop);
    });
    const drawer = backdrop?.querySelector?.(".ui-drawer");
    const handle = backdrop?.querySelector?.(".ui-sheet-header");
    let startY = null;
    on(handle, "touchstart", (e) => { startY = e.touches?.[0]?.clientY ?? null; });
    on(handle, "touchmove", (e) => {
      if (startY == null || !drawer) return;
      const dy = (e.touches?.[0]?.clientY ?? startY) - startY;
      if (dy > 0) drawer.style.transform = `translateY(${dy}px)`;
    });
    const finishSwipe = (e) => {
      if (startY == null || !drawer) return;
      const dy = (e.changedTouches?.[0]?.clientY ?? startY) - startY;
      drawer.style.transform = "";
      startY = null;
      if (dy < -60) drawer.setAttribute("data-detent", "full");
      else if (dy > 90) {
        if (drawer.getAttribute("data-detent") === "full" && id !== "sheet-mac") drawer.setAttribute("data-detent", "half");
        else closeOverlay(backdrop);
      }
    };
    on(handle, "touchend", finishSwipe);
    on(handle, "touchcancel", finishSwipe);
  });

  // Subpage navigation
  $$("[data-display-subpage]").forEach((b) => on(b, "click", () => setDisplaySubpage(b.dataset.displaySubpage)));
  $$("[data-mac-subpage]").forEach((b) => on(b, "click", () => setMacSubpage(b.dataset.macSubpage)));

  // Commands sheet filter & edit
  $$("[data-cmd-filter]").forEach((b) => on(b, "click", () => {
    store.setState({ cmdFilter: b.dataset.cmdFilter });
    renderShortcuts();
  }));
  on($("btn-cmd-edit"), "click", () => {
    store.setState({ cmdEditMode: !store.getState().cmdEditMode });
    renderShortcuts();
  });
  on($("sheet-commands"), "click", (e) => {
    const el = e.target?.closest?.("[data-combo],[data-gesture],[data-key]");
    if (el && el.dataset?.hold !== "true") sendComboOrGesture(el);
  });

  // Hold-to-confirm Cmd+Q & modifier bar
  const kbDrawer = $("keyboard-drawer");
  $$("[data-mod]").forEach((btn) => {
    if (!kbDrawer?.contains?.(btn)) on(btn, "click", () => keyboard?.handleModTap(btn.dataset.mod));
  });
  $$('[data-combo][data-hold="true"]').forEach((btn) => {
    if (!kbDrawer?.contains?.(btn)) bindHoldComboButton(btn, () => sendComboOrGesture(btn), 600);
  });

  // Keyboard input smart mic/send toggle
  on($("kb-text-input"), "input", syncKbInputAction);
  on($("kb-send-no-enter"), "click", syncKbInputAction);
  on($("kb-return-btn"), "click", () => setTimeout(syncKbInputAction, 10));
  on($("kb-close-btn"), "click", () => {
    screenClient?.exitKeyboardZoom();
    setTimeout(syncDockSelection, 10);
  });

  // 3-detent Split Handle: drag/snap + double-tap (screen <-> full) + arrow keys
  const splitHandle = $("split-handle");
  if (splitHandle) {
    const ORDER = ["balanced", "screen", "full"];
    let dragStartY = null, lastSplitTap = 0;
    on(splitHandle, "pointerdown", (e) => {
      e.preventDefault();
      dragStartY = e.clientY;
      splitHandle.classList.add("is-dragging");
      splitHandle.setPointerCapture?.(e.pointerId);
    });
    const finishSplitDrag = (e) => {
      if (dragStartY == null) return;
      const dy = (e.clientY ?? dragStartY) - dragStartY;
      dragStartY = null;
      splitHandle.classList.remove("is-dragging");
      if (Math.abs(dy) < 12) {
        const now = performance.now();
        if (now - lastSplitTap < 320) {
          lastSplitTap = 0;
          const next = store.getState().splitMode === "full" ? "screen" : "full";
          store.setState({ splitMode: next });
          screenClient?.setSplitMode(next);
        } else {
          lastSplitTap = now;
        }
        return;
      }
      const curIdx = ORDER.indexOf(store.getState().splitMode || "screen");
      const nextIdx = Math.max(0, Math.min(2, curIdx + (dy > 0 ? 1 : -1)));
      const nextMode = ORDER[nextIdx];
      store.setState({ splitMode: nextMode });
      screenClient?.setSplitMode(nextMode);
    };
    on(splitHandle, "pointerup", finishSplitDrag);
    on(splitHandle, "pointercancel", finishSplitDrag);
    on(splitHandle, "keydown", (e) => {
      const curIdx = ORDER.indexOf(store.getState().splitMode || "screen");
      if (e.key === "ArrowDown" || e.key === "ArrowRight") {
        e.preventDefault();
        const nextMode = ORDER[Math.min(2, curIdx + 1)];
        store.setState({ splitMode: nextMode });
        screenClient?.setSplitMode(nextMode);
      } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
        e.preventDefault();
        const nextMode = ORDER[Math.max(0, curIdx - 1)];
        store.setState({ splitMode: nextMode });
        screenClient?.setSplitMode(nextMode);
      }
    });
  }

  // Trackpad "Cử chỉ" link opens Commands sheet straight to gestures filter
  on($("trackpad-gestures-link"), "click", () => {
    store.setState({ cmdFilter: "gestures" });
    renderShortcuts();
    openOverlay($("sheet-commands"));
  });

  // Zoom pill: tap resets to fit, hold opens 1x/2x/3x quick menu
  const zoomBtn = $("btn-zoom-reset");
  const zoomMenu = $("zoom-menu");
  if (zoomBtn) {
    let holdTimer = null, held = false;
    on(zoomBtn, "pointerdown", () => {
      held = false;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => { held = true; zoomMenu?.classList.remove("hidden"); }, 380);
    });
    const clearHold = () => clearTimeout(holdTimer);
    on(zoomBtn, "pointerup", clearHold);
    on(zoomBtn, "pointercancel", clearHold);
    on(zoomBtn, "pointerleave", clearHold);
    on(zoomBtn, "click", () => {
      if (held) { held = false; return; }
      zoomMenu?.classList.add("hidden");
      screenClient.resetZoom();
    });
  }
  $$("[data-zoom-preset]").forEach((b) => on(b, "click", () => {
    const preset = Number(b.dataset.zoomPreset) || 1;
    zoomMenu?.classList.add("hidden");
    screenClient.setZoomPreset(preset);
  }));

  // Pairing OTP + modal
  on($("btn-pair-open"), "click", openPairModal);
  on($("btn-pair-cancel"), "click", () => closeOverlay($("modal-pair")));
  MODAL_IDS.forEach((id) => on($(id), "click", (e) => { if (e.target === $(id)) closeOverlay($(id)); }));

  const submitPairing = async () => {
    const code = ($("input-pair-code")?.value || "").replace(/\D/g, ""), tok = ($("input-token")?.value || "").trim();
    const errEl = $("pair-error"), submitBtn = $("btn-pair-submit");
    if (errEl) { errEl.classList.add("hidden"); errEl.textContent = ""; }
    if (code.length === 6) {
      if (submitBtn) submitBtn.disabled = true;
      try {
        const resp = await fetch("/api/pair/exchange", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.token) {
          if (errEl) { errEl.textContent = translateServerError(data.detail || "Mã PIN 6 số không đúng hoặc chưa cài trên Mac"); errEl.classList.remove("hidden"); }
          return;
        }
        loggedOut = false; store.setState({ token: data.token, onboardingDone: true }); await backupToken(data.token);
        closeOverlay($("modal-pair")); conn.connectWS(); showHud("Đã ghép nối thành công");
      } catch { if (errEl) { errEl.textContent = "Không kết nối được tới Mac"; errEl.classList.remove("hidden"); } }
      finally { if (submitBtn) submitBtn.disabled = false; }
      return;
    }
    if (tok) { loggedOut = false; store.setState({ token: tok, onboardingDone: true }); await backupToken(tok); closeOverlay($("modal-pair")); conn.connectWS(); return; }
    if (errEl) { errEl.textContent = "Nhập đủ 6 số PIN hoặc dán mã xác thực."; errEl.classList.remove("hidden"); }
  };
  on($("input-pair-code"), "input", () => {
    syncOtpCells();
    if (($("input-pair-code")?.value || "").replace(/\D/g, "").slice(0, 6).length === 6) submitPairing();
  });
  on($("input-pair-code"), "focus", syncOtpCells);
  on($("input-pair-code"), "blur", syncOtpCells);
  on($("form-pair"), "submit", (e) => { e.preventDefault(); submitPairing(); });

  // AlertDialog: Logout
  const logoutModal = $("modal-confirm-logout");
  const performLogout = async () => { loggedOut = true; screenClient?.stop({ userInitiated: false }); await backupToken(""); closeOverlay(logoutModal); conn.clearTokenAndStop(); };
  on($("btn-logout-token"), "click", () => openOverlay(logoutModal));
  on($("btn-logout-cancel"), "click", () => closeOverlay(logoutModal));
  on($("btn-logout-confirm"), "click", performLogout);

  // AlertDialog: Sleep
  const sleepModal = $("modal-confirm-sleep");
  on($("btn-mac-sleep"), "click", () => openOverlay(sleepModal));
  on($("btn-sleep-cancel"), "click", () => closeOverlay(sleepModal));
  on($("btn-sleep-confirm"), "click", async () => {
    closeOverlay(sleepModal);
    try { await conn.apiFetch("/api/action/power", { method: "POST", body: JSON.stringify({ action: "sleep" }) }); showHud("Đang cho Mac ngủ"); }
    catch (err) { showHud(err?.message || "Lỗi cho Mac ngủ", { isError: true }); }
  });

  on($("btn-reload-app"), "click", async () => {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) await Promise.all((await navigator.serviceWorker.getRegistrations()).map((r) => r.unregister()));
    location.reload();
  });

  // Stream & Display Sheet controls
  const toggleStream = () => (screenClient.active ? screenClient.stop() : screenClient.start());
  on($("btn-stream-toggle"), "click", toggleStream);
  on($("btn-stream-cta"), "click", () => screenClient.start());
  on($("btn-retry-webrtc"), "click", () => { if (store.getState().transport === "jpeg") store.setState({ transport: "auto" }); screenClient.retryWebRTC(); });
  on($("btn-fullscreen-screen"), "click", enterFullscreen);
  on($("select-display"), "change", (e) => {
    const c = store.getState().displays.find((d) => String(d.id) === e.target.value);
    screenClient.setDisplay(e.target.value, c?.width, c?.height);
    renderStatus();
  });
  on($("select-transport"), "change", (e) => store.setState({ transport: e.target.value }));
  $$("[data-quality]").forEach((btn) => on(btn, "click", () => store.setState({ quality: btn.dataset.quality })));
  on($("btn-touch-direct"), "click", () => screenClient.setScreenAsTrackpad(false));
  on($("btn-touch-trackpad"), "click", () => screenClient.setScreenAsTrackpad(true));
  on($("switch-audio"), "change", (e) => {
    if (store.getState().streamState === "jpeg") { e.target.checked = false; showHud("Không hỗ trợ âm thanh ở chế độ tương thích"); }
    else screenClient.setAudio(Boolean(e.target.checked));
  });
  on($("switch-keep-quiet"), "change", (e) => setMuteMac(Boolean(e.target.checked)));
  on($("switch-privacy-dim"), "change", (e) => setPrivacyDim(Boolean(e.target.checked)));
  on($("switch-stats"), "change", (e) => store.setState({ statsVisible: Boolean(e.target.checked) }));
  on($("switch-cursor"), "change", (e) => store.setState({ cursorVisible: Boolean(e.target.checked) }));

  // Accessibility mouse buttons & drag lock
  const toggleDrag = () => {
    const next = !store.getState().dragging;
    if (!trackpadEngine.setDragLock(next)) { syncDrag(store.getState().dragging); showHud("Chưa kết nối tới Mac", { isError: true }); return; }
    syncDrag(next); showHud(next ? "Đang giữ kéo thả" : "Đã thả chuột");
  };
  on($("btn-left-click"), "click", () => sendClick("left"));
  on($("btn-right-click"), "click", () => sendClick("right"));
  on($("btn-drag-lock"), "click", toggleDrag);
  on($("btn-drag-a11y"), "click", toggleDrag);

  // Dictation (SVG icon preserved)
  on($("btn-dictation"), "click", () => {
    const btn = $("btn-dictation");
    const SpeechRec = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (SpeechRec) {
      if (dictating && recognition) { recognition.stop(); return; }
      try {
        const rec = new SpeechRec();
        rec.lang = "vi-VN";
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        recognition = rec;
        dictating = true;
        btn?.classList.add("is-listening");
        btn?.setAttribute("aria-pressed", "true");
        btn?.setAttribute("aria-label", "Đang nghe… chạm để dừng");
        rec.onresult = (ev) => {
          const text = ev.results?.[0]?.[0]?.transcript || "";
          if (!text) return;
          if (!sendControl({ t: "text", value: text, enter: false })) {
            keyboard?.open({ focus: false });
            if ($("kb-text-input")) $("kb-text-input").value = text;
            syncKbInputAction();
            showHud("Chưa kết nối — đã giữ chữ trong ô nhập", { isError: true });
          } else showHud("Đã gửi giọng nói");
        };
        rec.onerror = (ev) => {
          keyboard?.open({ focus: true });
          showHud(ev?.error === "not-allowed" || ev?.error === "service-not-allowed" ? "Safari chặn micro — hãy dùng nút micro trên bàn phím iOS" : "Dùng nút micro trên bàn phím iOS để đọc");
        };
        rec.onend = () => {
          dictating = false;
          recognition = null;
          btn?.classList.remove("is-listening");
          btn?.setAttribute("aria-pressed", "false");
          btn?.setAttribute("aria-label", "Đọc chính tả");
        };
        rec.start();
        return;
      } catch { dictating = false; }
    }
    keyboard?.open({ focus: true });
    showHud("Chạm nút micro trên bàn phím iOS để đọc");
  });

  // Shortcuts refresh & Mac settings
  on($("btn-refresh-shortcuts"), "click", () => {
    if (!store.getState().token) { showHud("Chưa ghép nối tới Mac", { isError: true }); return; }
    refreshAll();
  });
  on($("range-sensitivity"), "input", (e) => {
    const v = Number(e.target.value);
    store.setState({ sensitivity: v });
    syncSensitivityRuler(v);
  });
  on($("chk-natural-override"), "change", (e) => store.setState({ naturalScroll: Boolean(e.target.checked) }));
  on($("chk-auto-keyboard"), "change", (e) => store.setState({ autoKeyboard: Boolean(e.target.checked) }));
  on($("chk-show-mouse-buttons"), "change", (e) => store.setState({ showMouseButtons: Boolean(e.target.checked) }));
  on($("select-gesture-fingers"), "change", (e) => store.setState({ gestureFingers: e.target.value }));
  $$("[data-theme-pref]").forEach((btn) => on(btn, "click", () => {
    store.setState({ theme: btn.dataset.themePref });
    applyTheme(btn.dataset.themePref);
  }));
  on($("btn-sync-trackpad"), "click", async () => {
    try {
      const profile = await conn.apiFetch("/api/trackpad-profile/refresh", { method: "POST" });
      store.setState({ trackpadProfile: profile, naturalScroll: Boolean(profile?.natural_scroll) });
      trackpadEngine?.setProfile(profile);
      screenClient?.gestureEngine?.setProfile(profile);
      renderStatus();
      showHud("Đã đồng bộ Trackpad");
    } catch (err) { showHud(err?.message || "Lỗi đồng bộ Trackpad", { isError: true }); }
  });

  // Power & Unlock
  $$("[data-power]").forEach((btn) => on(btn, "click", async () => {
    try { await conn.apiFetch("/api/action/power", { method: "POST", body: JSON.stringify({ action: btn.dataset.power }) }); showHud(btn.textContent?.trim() || "Đã gửi lệnh"); }
    catch (err) { showHud(err?.message || "Lỗi điều khiển nguồn", { isError: true }); }
  }));
  on($("switch-keep-awake"), "change", async (e) => {
    const desired = Boolean(e.target.checked);
    try {
      const res = await conn.apiFetch("/api/action/power", { method: "POST", body: JSON.stringify({ action: desired ? "keep_awake_on" : "keep_awake_off" }) });
      keepAwake = Boolean(res.keep_awake);
      e.target.checked = keepAwake;
      showHud(keepAwake ? "Đang giữ máy thức" : "Đã tắt giữ máy thức");
    } catch (err) {
      e.target.checked = keepAwake;
      showHud(err?.message || "Lỗi giữ máy thức", { isError: true });
    }
  });
  on($("btn-unlock-open"), "click", () => { if ($("input-unlock-pw")) $("input-unlock-pw").value = ""; openOverlay($("modal-unlock"), $("input-unlock-pw")); });
  on($("btn-stage-unlock"), "click", () => { if ($("input-unlock-pw")) $("input-unlock-pw").value = ""; openOverlay($("modal-unlock"), $("input-unlock-pw")); });
  on($("btn-unlock-cancel"), "click", () => { if ($("input-unlock-pw")) $("input-unlock-pw").value = ""; closeOverlay($("modal-unlock")); });
  on($("form-unlock"), "submit", async (e) => {
    e.preventDefault();
    const pw = $("input-unlock-pw")?.value || "";
    if ($("input-unlock-pw")) $("input-unlock-pw").value = "";
    closeOverlay($("modal-unlock"));
    if (!pw) return;
    try {
      const res = await conn.apiFetch("/api/action/unlock", { method: "POST", body: JSON.stringify({ password: pw }) });
      if (res?.unlocked === false) {
        showHud("Đã gửi mật khẩu nhưng Mac chưa mở khoá", { isError: true });
      } else {
        showHud("Đã mở khoá Mac");
      }
    }
    catch (err) { showHud(err?.message || "Mở khoá thất bại", { isError: true }); }
  });

  // Apple Shortcuts copy
  $$("[data-copy-shortcut]").forEach((btn) => on(btn, "click", async () => {
    const k = btn.dataset.copyShortcut, tok = store.getState().token;
    const text = k === "lock" ? `POST ${location.origin}/api/action/power\nAuthorization: Bearer ${tok}\nBody JSON: {"action":"lock"}`
      : k === "keep_awake" ? `POST ${location.origin}/api/action/power\nAuthorization: Bearer ${tok}\nBody JSON: {"action":"keep_awake_on"}`
      : `GET ${location.origin}/api/status\nAuthorization: Bearer ${tok}`;
    try { await navigator.clipboard.writeText(text); showHud("Đã sao chép"); } catch { showHud("Trình duyệt chặn sao chép", { isError: true }); }
  }));

  keyboard.bind();
  if (typeof document !== "undefined" && document.addEventListener) {
    // Prevent iOS Safari / standalone PWA from pinching/zooming the outer page chrome.
    for (const ev of ["gesturestart", "gesturechange", "gestureend"]) {
      document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
    }
    document.addEventListener("keydown", (e) => {
      if (!activeOverlay || activeOverlay.classList?.contains("hidden")) return;
      if (e.key === "Escape") { e.preventDefault(); closeOverlay(activeOverlay); return; }
      if (e.key !== "Tab") return;
      const list = focusables(activeOverlay);
      if (!list.length) return;
      if (e.shiftKey && document.activeElement === list[0]) { e.preventDefault(); list[list.length - 1].focus?.(); }
      else if (!e.shiftKey && document.activeElement === list[list.length - 1]) { e.preventDefault(); list[0].focus?.(); }
    });
  }
  if (typeof window !== "undefined") {
    if (window.matchMedia) {
      window.matchMedia("(prefers-color-scheme: light)").addEventListener?.("change", () => {
        if (store.getState().theme === "system") applyTheme("system");
      });
    }
    window.addEventListener?.("resize", () => scheduleDockAutoHide());
    window.addEventListener?.("orientationchange", () => scheduleDockAutoHide());
  }
}

async function registerSW() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register("./sw.js");
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) $("banner-reload")?.classList.remove("hidden"); });
    });
  } catch {}
}

hydrateIcons();
store.subscribe(renderUI);
consumeFragmentToken();
initSensitivityRuler();
initStatRulers();
wireUI();
renderUI();
renderDisplays();
renderShortcuts();
scheduleDockAutoHide();
registerSW();
restoreBackupToken().finally(() => conn.connectWS());

/** MacRemote PWA orchestrator — wires modules, UI bindings, sheets, modals, and a11y. */
import { store, getControlAvailability } from "./modules/store.js";
import { renderIcon } from "./modules/icons.js";
import { ConnectionManager, PROTOCOL_VERSION, translateServerError } from "./modules/connection.js";
import { UnifiedGestureEngine } from "./modules/gestures.js";
import { KeyboardController, bindHoldComboButton, computeLiveDiff } from "./modules/keyboard.js";
import { ScreenClient } from "./modules/stream.js";

export { computeLiveDiff };

const TOKEN_CACHE = "macremote-auth-v1";
const TOKEN_CACHE_URL = "./.auth-token-store";
const MODAL_IDS = ["modal-pair", "modal-unlock", "modal-confirm-logout", "modal-onboarding"];
const SHEET_IDS = ["sheet-display", "sheet-quick"];
const FOCUSABLE = 'button:not([disabled]):not(.hidden),[href],input:not([disabled]):not(.hidden),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';

const $ = (id) => document.getElementById(id);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const on = (el, ev, fn) => el?.addEventListener(ev, fn);
const setPressed = (el, v) => { el?.classList.toggle("active", Boolean(v)); el?.setAttribute("aria-pressed", String(Boolean(v))); };

let hudTimer = null, keepAwake = false, recognition = null, dictating = false;
let lastFocus = null, activeOverlay = null, loggedOut = false;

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

function closeAllSheets() {
  SHEET_IDS.forEach((id) => $(id)?.classList.add("hidden"));
  if (activeOverlay && SHEET_IDS.includes(activeOverlay.id)) { activeOverlay = null; lastFocus?.focus?.(); lastFocus = null; }
}

function openOverlay(el, focusEl = null) {
  if (!el) return;
  if (SHEET_IDS.includes(el.id)) closeAllSheets();
  lastFocus = (typeof document !== "undefined" && document.activeElement) || null;
  activeOverlay = el;
  el.classList.remove("hidden");
  const target = focusEl || focusables(el)[0];
  if (target) setTimeout(() => target.focus?.(), 40);
}

function closeOverlay(el) {
  if (!el) return;
  el.classList.add("hidden");
  if (activeOverlay === el) { activeOverlay = null; lastFocus?.focus?.(); lastFocus = null; }
}

function openPairModal() {
  const modal = $("modal-pair");
  if (!modal) return;
  closeOverlay($("modal-onboarding"));
  closeOverlay($("modal-confirm-logout"));
  closeAllSheets();
  if (modal.classList.contains("hidden") && $("input-pair-code")) $("input-pair-code").value = "";
  if ($("input-token")) $("input-token").value = store.getState().token || "";
  if ($("pair-error")) { $("pair-error").classList.add("hidden"); $("pair-error").textContent = ""; }
  openOverlay(modal, $("input-pair-code"));
}

function openAuthOrOnboarding() {
  const ob = $("modal-onboarding");
  if (!loggedOut && !store.getState().onboardingDone && ob) { closeOverlay($("modal-pair")); openOverlay(ob); return; }
  openPairModal();
}

const withMods = (payload) => { const mods = store.getMods(); return mods.length ? { ...payload, mods } : payload; };

let screenClient = null, trackpadEngine = null, keyboard = null;

const conn = new ConnectionManager({
  store,
  onMessage: (msg) => {
    if (msg.t === "auth_ok") { loggedOut = false; syncDrag(false); screenClient?.resetCursorSync(); refreshAll(); }
    else if (msg.t === "cursor") screenClient?.applyCursorSync(msg);
    else if (msg.t === "cursor_shape") screenClient?.applyCursorShape(msg);
    else if (msg.t === "focus_hint") keyboard?.applyFocusHint(msg);
    else if (msg.t === "pong" && typeof msg.c === "number" && screenClient) screenClient.metrics.moveRttMs = Math.max(0, Math.round(performance.now() - msg.c));
  },
  onAuthRequired: openAuthOrOnboarding,
  onProtocolMismatch: () => $("banner-reload")?.classList.remove("hidden"),
  onReleaseAll: () => { syncDrag(false); keyboard?.releaseAllMods(); },
  onStatusUpdate: () => renderStatus(),
  onHud: showHud,
});

const sendControl = (payload) => conn.send(payload);

function maybeOpenKeyboardOnTap(btn) {
  if (btn !== "left" || !store.getState().autoKeyboard) return;
  if (!screenClient?.cursorIsIBeam && !store.getState().focusHintLocked) return;
  if (store.getState().focusHintLocked) store.setState({ secureInput: true });
  keyboard?.open({ focus: true }); // synchronous focus inside touchend for iOS Safari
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
    if (toggle) { setPressed(toggle, active); toggle.textContent = active ? "Dừng" : "Bắt đầu"; }
    const showRetry = active && ((mode === "jpeg" && screenClient.transportPref !== "jpeg") || mode === "webrtc_error");
    $("btn-retry-webrtc")?.classList.toggle("hidden", !showRetry);
    if (!active) syncDrag(false);
    renderUI();
  },
});

trackpadEngine = new UnifiedGestureEngine({
  element: $("trackpad"), surface: "trackpad", store, onHud: showHud, onTapClick: maybeOpenKeyboardOnTap,
  getProfile: () => store.getState().trackpadProfile,
  getSettings: () => { const s = store.getState(); return { sensitivity: s.sensitivity, naturalScroll: s.naturalScroll, gestureFingers: s.gestureFingers }; },
  send: (p) => {
    if (p && (p.t === "move" || p.t === "scroll")) return screenClient.sendFastMove({ ...p, c: Math.round(performance.now()) }, { reliable: Boolean(p._reliable) });
    if (p && (p.t === "click" || p.t === "gesture" || p.t === "key")) screenClient.noteInteraction();
    return sendControl(p);
  },
});

keyboard = new KeyboardController({
  store, send: sendControl, onHud: showHud,
  getElements: () => ({
    drawer: $("keyboard-drawer"), input: $("kb-text-input"), sendBtn: $("kb-send-btn"),
    sendTextBtn: $("kb-send-enter-btn"), modeToggle: $("kb-live-toggle"), liveToggle: $("kb-live-toggle"),
    closeBtn: $("kb-close-btn"), modButtons: document.querySelectorAll("[data-mod]"),
  }),
});

function syncDrag(active) {
  const onFlag = Boolean(active);
  store.setState({ dragging: onFlag });
  trackpadEngine?.syncDrag(onFlag);
  screenClient?.gestureEngine?.syncDrag(onFlag);
  if (screenClient) screenClient.dragActive = onFlag;
  setPressed($("btn-drag-lock"), onFlag);
  setPressed($("ft-drag"), onFlag);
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
  if (el?.dataset?.gesture) {
    if (sendControl({ t: "gesture", name: el.dataset.gesture })) showHud(el.textContent?.trim() || el.dataset.gesture);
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

function renderActiveChips() {
  const host = $("active-state-chips");
  if (!host) return;
  const st = store.getState();
  const chips = [
    st.dragging && { key: "dragging", label: "Đang kéo thả", icon: "trackpad" },
    st.privacyDim && { key: "privacyDim", label: "Đang che màn hình", icon: "eye-off" },
    st.muteMac && { key: "muteMac", label: "Đã tắt tiếng Mac", icon: "mute" },
  ].filter(Boolean);
  host.innerHTML = "";
  host.classList.toggle("hidden", chips.length === 0);
  for (const c of chips) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "state-chip active";
    btn.dataset.clearState = c.key;
    btn.setAttribute("aria-label", `Tắt ${c.label}`);
    btn.innerHTML = `${renderIcon(c.icon, "chip-ico")}<span>${esc(c.label)}</span>${renderIcon("close", "chip-x")}`;
    host.appendChild(btn);
  }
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

function renderUI() {
  const st = store.getState();
  const avail = getControlAvailability(st);
  applyTheme(st.theme);
  const dot = $("conn-dot");
  if (dot) {
    dot.classList.remove("online", "connecting");
    if (st.connState === "online") dot.classList.add("online");
    else if (st.connState === "connecting" || st.connState === "reconnecting") dot.classList.add("connecting");
  }
  if ($("host-name")) $("host-name").textContent = formatHostName(st.hostName);
  const battPct = st.battery?.percent != null ? `${st.battery.percent}%` : "";
  if ($("host-meta")) $("host-meta").textContent = avail.connLabel;
  if ($("battery-badge")) {
    const icon = renderIcon(st.battery?.charging ? "battery-charging" : "battery", "battery-svg");
    $("battery-badge").innerHTML = battPct ? `${icon}<span>${esc(battPct)}</span>` : "";
    $("battery-badge").classList.toggle("hidden", !battPct);
  }
  if ($("select-theme")) $("select-theme").value = st.theme || "system";

  const shell = document.querySelector?.(".app-shell");
  shell?.classList.toggle("is-offline", !avail.canControl);
  shell?.setAttribute("data-active-mode", st.mode);
  shell?.setAttribute("data-active-tab", st.activeTab);
  $("view-control")?.setAttribute("data-active-mode", st.mode);
  $("banner-offline")?.classList.toggle("hidden", avail.canControl || !st.token);
  if (st.connState === "protocol_mismatch") $("banner-reload")?.classList.remove("hidden");

  // Disable actions that require an active connection/pairing token.
  const hasToken = Boolean(st.token);
  if ($("btn-logout-token")) $("btn-logout-token").disabled = !hasToken;
  $$("[data-power]").forEach((b) => { b.disabled = !avail.canControl; });
  if ($("btn-keep-awake")) $("btn-keep-awake").disabled = !avail.canControl;
  if ($("btn-mac-sleep")) $("btn-mac-sleep").disabled = !avail.canControl;
  if ($("btn-sync-trackpad")) $("btn-sync-trackpad").disabled = !avail.canControl;
  $$("[data-copy-shortcut]").forEach((b) => { b.disabled = !hasToken; });
  if ($("sc-url-power") && typeof location !== "undefined" && !$("sc-url-power").textContent) {
    $("sc-url-power").textContent = `${location.origin}/api/action/power`;
  }

  renderActiveChips();
  setPressed($("btn-drag-lock"), st.dragging);
  setPressed($("ft-drag"), st.dragging);
  setPressed($("btn-cursor-toggle"), st.cursorVisible);
  setPressed($("btn-stats-toggle"), st.statsVisible);
  setPressed($("btn-privacy-dim"), st.privacyDim);
  setPressed($("btn-keep-quiet"), st.muteMac);

  $$("#mode-switcher [data-mode], [data-control-mode]").forEach((b) => {
    const active = (b.dataset.mode || b.dataset.controlMode) === st.mode;
    setPressed(b, active);
    b.setAttribute("aria-selected", String(active));
  });
  $$(".tabbar [data-tab], .tab-btn[data-tab]").forEach((b) => {
    const active = b.dataset.tab === st.activeTab;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${st.activeTab}`));
  $$("#settings-subnav [data-settings-tab], #settings-subnav [data-section]").forEach((b) => {
    const active = (b.dataset.settingsTab || b.dataset.section) === st.settingsSection;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });
  $$("[data-settings-panel]").forEach((p) => {
    const active = p.dataset.settingsPanel === st.settingsSection;
    p.classList.toggle("hidden", !active);
    p.classList.toggle("active", active);
  });

  const audioBtn = $("btn-audio-toggle"), audioHint = $("audio-hint");
  if (audioBtn) {
    setPressed(audioBtn, st.audioEnabled && !st.audioUnavailableReason && avail.canAudio);
    audioBtn.disabled = st.streamState === "jpeg";
    if (st.statusData?.features) audioBtn.classList.toggle("hidden", !st.statusData.features.audio);
  }
  if (audioHint) {
    audioHint.textContent = st.audioUnavailableReason || "";
    audioHint.classList.toggle("hidden", !st.audioUnavailableReason);
    audioHint.hidden = !st.audioUnavailableReason;
  }

  const isTp = st.screenTouchMode === "trackpad";
  const touchLabel = isTp ? "Di chuột" : "Chạm thẳng";
  if ($("btn-touch-mode")) { setPressed($("btn-touch-mode"), !isTp); $("btn-touch-mode").textContent = touchLabel; }
  if ($("btn-screen-touch-toggle")) { setPressed($("btn-screen-touch-toggle"), !isTp); $("btn-screen-touch-toggle").textContent = touchLabel; }
  if ($("ft-click-mode")) { setPressed($("ft-click-mode"), !isTp); $("ft-click-mode").textContent = touchLabel; }
  const isLive = st.kbMode === "live";
  if ($("kb-mode-compose")) setPressed($("kb-mode-compose"), !isLive);
  if ($("kb-mode-live")) setPressed($("kb-mode-live"), isLive);
  $("btn-unlock-open")?.classList.toggle("hidden", !(st.unlockEnabled && st.screenLocked));
  $("btn-stage-unlock")?.classList.toggle("hidden", !(st.unlockEnabled && st.screenLocked));
  const stageEl = $("screen-stage");
  if (stageEl) stageEl.setAttribute("data-stream-live", String(st.streamState === "webrtc" || st.streamState === "jpeg"));

  if ($("range-sensitivity") && Number($("range-sensitivity").value) !== st.sensitivity) $("range-sensitivity").value = String(st.sensitivity);
  if ($("lbl-sensitivity")) $("lbl-sensitivity").textContent = Number(st.sensitivity).toFixed(1);
  if ($("chk-natural-override")) $("chk-natural-override").checked = Boolean(st.naturalScroll);
  if ($("chk-auto-keyboard")) $("chk-auto-keyboard").checked = Boolean(st.autoKeyboard);
  if ($("select-gesture-fingers")) $("select-gesture-fingers").value = st.gestureFingers;
  if ($("select-quality")) $("select-quality").value = st.quality;
  if ($("select-transport")) $("select-transport").value = st.transport;
}

function renderStatus() {
  const st = store.getState(), s = st.statusData, profile = st.trackpadProfile;
  if (!s) return renderUI();
  if (s.protocol && s.protocol !== PROTOCOL_VERSION) $("banner-reload")?.classList.remove("hidden");

  const missing = [
    s.accessibility_granted === false && "Trợ năng (Accessibility)",
    s.screen_recording_granted === false && "Ghi màn hình (Screen Recording)",
  ].filter(Boolean);
  $("banner-perm")?.classList.toggle("hidden", !missing.length);
  if (missing.length && $("banner-perm-text")) $("banner-perm-text").textContent = `Thiếu quyền macOS: ${missing.join(", ")}. Mở Cài đặt hệ thống → Quyền riêng tư & Bảo mật để bật.`;

  keepAwake = Boolean(s.keep_awake);
  const kaBtn = $("btn-keep-awake");
  if (kaBtn) { kaBtn.textContent = `Giữ máy thức: ${keepAwake ? "Bật" : "Tắt"}`; kaBtn.classList.toggle("primary", keepAwake); kaBtn.setAttribute("aria-pressed", String(keepAwake)); }

  const feat = s.features || {};
  $("btn-keep-quiet")?.classList.toggle("hidden", !feat.keep_quiet);
  $("btn-audio-toggle")?.classList.toggle("hidden", !feat.audio);
  const disp = st.displays.find((d) => String(d.id) === $("select-display")?.value) || st.displays[0];
  $("btn-privacy-dim")?.classList.toggle("hidden", !Boolean(feat.privacy_dim && (disp ? disp.can_dim !== false : true)));
  if ($("btn-launchpad-chip") && profile?.launchpad_label) $("btn-launchpad-chip").textContent = profile.launchpad_label;
  if ($("wol-mac")) $("wol-mac").textContent = s.mac_address || "Không tìm thấy";
  if ($("sc-url-power") && typeof location !== "undefined") $("sc-url-power").textContent = `${location.origin}/api/action/power`;

  const batt = s.battery?.percent != null ? `${s.battery.percent}%${s.battery.charging ? " ⚡" : ""}` : "—";
  if ($("status-kv")) {
    const rows = [
      ["Phiên bản", `v${s.version} (giao thức ${s.protocol})`], ["Pin", batt],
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

function createShortcutItem(sc, { pinnedSection = false, index = 0, total = 0 } = {}) {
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
  if (pinnedSection && total > 1) {
    for (const [delta, icon, label, disabled] of [[-1, "arrow-up", "lên", index === 0], [1, "arrow-down", "xuống", index === total - 1]]) {
      const mv = document.createElement("button");
      mv.type = "button"; mv.className = "shortcut-reorder"; mv.disabled = disabled;
      mv.setAttribute("aria-label", `Di chuyển ${sc.label} ${label}`); mv.innerHTML = renderIcon(icon);
      on(mv, "click", () => {
        const list = [...store.getState().pinnedShortcuts], i = list.indexOf(sc.id), j = i + delta;
        if (i >= 0 && j >= 0 && j < list.length) { [list[i], list[j]] = [list[j], list[i]]; store.setState({ pinnedShortcuts: list }); renderShortcuts(); }
      });
      actions.appendChild(mv);
    }
  }
  const pin = document.createElement("button");
  pin.type = "button"; pin.className = `shortcut-pin${isPinned ? " pinned" : ""}`;
  pin.setAttribute("aria-pressed", String(isPinned));
  pin.setAttribute("aria-label", `${isPinned ? "Bỏ ghim" : "Ghim"} ${sc.label}`);
  pin.innerHTML = renderIcon(isPinned ? "pin-filled" : "pin");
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
  const grid = $("shortcuts-grid"), pinnedGrid = $("pinned-shortcuts-grid");
  if (!grid || !pinnedGrid) return;
  const { shortcuts, pinnedShortcuts, token } = store.getState();
  const byId = new Map(shortcuts.map((s) => [s.id, s]));
  grid.innerHTML = ""; pinnedGrid.innerHTML = "";
  if (!shortcuts.length) {
    const empty = document.createElement("div");
    empty.className = "muted small";
    empty.textContent = token ? "Chưa có phím tắt nào." : "Chưa ghép nối — hãy ghép nối để tải danh sách phím tắt.";
    grid.appendChild(empty);
    $("pinned-shortcuts-card")?.classList.add("hidden");
    return;
  }
  shortcuts.forEach((sc) => grid.appendChild(createShortcutItem(sc)));
  const ordered = pinnedShortcuts.map((id) => byId.get(id)).filter(Boolean);
  ordered.forEach((sc, index) => pinnedGrid.appendChild(createShortcutItem(sc, { pinnedSection: true, index, total: ordered.length })));
  $("pinned-shortcuts-card")?.classList.toggle("hidden", ordered.length === 0);
}

async function refreshAll() {
  if (!store.getState().token) {
    renderDisplays();
    renderShortcuts();
    return;
  }
  try {
    const [status, profile, displays, shortcuts] = await Promise.all([
      conn.apiFetch("/api/status"), conn.apiFetch("/api/trackpad-profile"),
      conn.apiFetch("/api/displays"), conn.apiFetch("/api/shortcuts"),
    ]);
    store.setState({
      statusData: status, battery: status?.battery ?? null,
      screenLocked: Boolean(status?.screen_locked), unlockEnabled: Boolean(status?.features?.unlock),
      privacyDim: Boolean(status?.privacy_dim_active), muteMac: Boolean(status?.mute_mac_active),
      trackpadProfile: profile || null, displays: displays?.displays || [], shortcuts: shortcuts?.shortcuts || [],
      ...(status?.hostname ? { hostName: status.hostname } : {}),
    });
    trackpadEngine?.setProfile(profile || null);
    screenClient?.gestureEngine?.setProfile(profile || null);
    renderStatus(); renderDisplays(); renderShortcuts();
  } catch {}
}

async function setPrivacyDim(desired) {
  try {
    const res = await conn.apiFetch("/api/stream/options", { method: "POST", body: JSON.stringify({ display_id: Number($("select-display")?.value) || 1, privacy_dim: desired }) });
    store.setState({ privacyDim: Boolean(res.privacy_dim) });
    showHud(desired && !res.privacy_dim ? "Màn hình này không hỗ trợ che độ sáng" : (res.privacy_dim ? "Đã che màn hình Mac" : "Đã khôi phục độ sáng"), { isError: desired && !res.privacy_dim });
  } catch (err) { showHud(err?.message || "Không đổi được độ sáng màn hình", { isError: true }); }
}

async function setMuteMac(desired) {
  try {
    const res = await conn.apiFetch("/api/stream/options", { method: "POST", body: JSON.stringify({ mute_mac: desired }) });
    store.setState({ muteMac: Boolean(res.mute_mac) });
    showHud(res.mute_mac ? "Đã tắt tiếng Mac" : "Đã mở lại tiếng Mac");
  } catch (err) { showHud(err?.message || "Không đổi được trạng thái âm thanh", { isError: true }); }
}

function wireUI() {
  on($("active-state-chips"), "click", (e) => {
    const key = e.target?.closest?.("[data-clear-state]")?.dataset?.clearState;
    if (key === "dragging") { sendControl({ t: "up", btn: "left" }); syncDrag(false); showHud("Đã thả chuột"); }
    else if (key === "privacyDim") setPrivacyDim(false);
    else if (key === "muteMac") setMuteMac(false);
  });

  $$(".tabbar [data-tab], .tab-btn[data-tab]").forEach((b) => on(b, "click", () => {
    if (b.dataset.tab === store.getState().activeTab) return;
    closeAllSheets(); keyboard?.releaseAllMods(); store.setState({ activeTab: b.dataset.tab });
  }));
  $$("#mode-switcher [data-mode], [data-control-mode]").forEach((b) => on(b, "click", () => {
    const next = b.dataset.mode || b.dataset.controlMode, prev = store.getState().mode;
    keyboard?.releaseAllMods(); store.setState({ mode: next });
    if (next === "type") keyboard?.open({ focus: true }); else if (prev === "type") keyboard?.close();
  }));
  $$("#settings-subnav [data-settings-tab], #settings-subnav [data-section]").forEach((b) =>
    on(b, "click", () => store.setState({ settingsSection: b.dataset.settingsTab || b.dataset.section }))
  );

  // Sheets, modals, hold buttons & quick gestures
  $$("[data-open-sheet]").forEach((t) => on(t, "click", () => openOverlay($(t.dataset.openSheet))));
  ["btn-display-open", "btn-quick-open", "btn-quick-toggle"].forEach((id) =>
    on($(id), "click", () => openOverlay($(id === "btn-display-open" ? "sheet-display" : "sheet-quick")))
  );
  SHEET_IDS.forEach((id) => {
    const backdrop = $(id);
    on(backdrop, "click", (e) => { if (e.target === backdrop || e.target?.closest?.("[data-close-sheet]")) closeOverlay(backdrop); });
    const sheet = backdrop?.querySelector?.(".sheet");
    const handle = backdrop?.querySelector?.(".sheet-grabber, .sheet-header");
    let startY = null;
    on(handle, "touchstart", (e) => { startY = e.touches?.[0]?.clientY ?? null; });
    on(handle, "touchmove", (e) => {
      if (startY == null || !sheet) return;
      const dy = (e.touches?.[0]?.clientY ?? startY) - startY;
      if (dy > 0) sheet.style.transform = `translateY(${dy}px)`;
    });
    const finishSwipe = (e) => {
      if (startY == null || !sheet) return;
      const dy = ((e.changedTouches?.[0]?.clientY ?? startY) - startY);
      sheet.style.transform = "";
      startY = null;
      if (dy > 72) closeOverlay(backdrop);
    };
    on(handle, "touchend", finishSwipe);
    on(handle, "touchcancel", finishSwipe);
  });
  on($("btn-sheet-display-close"), "click", () => closeOverlay($("sheet-display")));
  on($("btn-sheet-quick-close"), "click", () => closeOverlay($("sheet-quick")));
  MODAL_IDS.forEach((id) => on($(id), "click", (e) => { if (e.target === $(id)) closeOverlay($(id)); }));

  const kbDrawer = $("keyboard-drawer");
  $$("[data-mod]").forEach((btn) => {
    if (!kbDrawer?.contains?.(btn)) {
      on(btn, "click", () => keyboard?.handleModTap(btn.dataset.mod));
    }
  });
  $$('[data-combo][data-hold="true"]').forEach((btn) => { if (!kbDrawer?.contains?.(btn)) bindHoldComboButton(btn, () => sendComboOrGesture(btn), 600); });
  ["quick-gestures", "sheet-quick"].forEach((id) => on($(id), "click", (e) => {
    const el = e.target?.closest?.("[data-combo],[data-gesture]");
    if (el && el.dataset?.hold !== "true") sendComboOrGesture(el);
  }));

  const toggleKb = () => { if (!kbDrawer) return; kbDrawer.classList.contains("hidden") ? keyboard?.open({ focus: true }) : keyboard?.close(); };
  on($("btn-kb-toggle"), "click", toggleKb);
  on($("btn-screen-kb"), "click", toggleKb);
  on($("ft-kb"), "click", toggleKb);
  on($("kb-fkeys-toggle"), "click", () => {
    const panel = $("kb-fkeys-panel");
    const btn = $("kb-fkeys-toggle");
    if (!panel || !btn) return;
    const willOpen = panel.classList.contains("hidden");
    panel.classList.toggle("hidden", !willOpen);
    btn.setAttribute("aria-expanded", String(willOpen));
  });
  on($("kb-mode-compose"), "click", () => { store.setState({ kbMode: "compose" }); keyboard?.updatePlaceholder(); });
  on($("kb-mode-live"), "click", () => { store.setState({ kbMode: "live" }); keyboard?.updatePlaceholder(); });

  // Pairing & onboarding
  on($("btn-pair-open"), "click", openPairModal);
  on($("btn-pair-cancel"), "click", () => closeOverlay($("modal-pair")));
  on($("btn-onboarding-done"), "click", () => { store.setState({ onboardingDone: true }); closeOverlay($("modal-onboarding")); if (!store.getState().token) openPairModal(); });
  on($("btn-onboarding-pair"), "click", () => { store.setState({ onboardingDone: true }); openPairModal(); });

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
        closeOverlay($("modal-pair")); conn.connectWS(); showHud("Đã mở khóa kết nối");
      } catch { if (errEl) { errEl.textContent = "Không kết nối được tới Mac"; errEl.classList.remove("hidden"); } }
      finally { if (submitBtn) submitBtn.disabled = false; }
      return;
    }
    if (tok) { loggedOut = false; store.setState({ token: tok, onboardingDone: true }); await backupToken(tok); closeOverlay($("modal-pair")); conn.connectWS(); return; }
    if (errEl) { errEl.textContent = "Nhập đủ 6 số PIN đã cài trên Mac hoặc dán mã ghép nối."; errEl.classList.remove("hidden"); }
  };
  on($("input-pair-code"), "input", () => { if (($("input-pair-code")?.value || "").replace(/\D/g, "").slice(0, 6).length === 6) submitPairing(); });
  on($("form-pair"), "submit", (e) => { e.preventDefault(); submitPairing(); });

  // Logout confirm modal
  const logoutModal = $("modal-confirm-logout");
  const performLogout = async () => { loggedOut = true; screenClient?.stop({ userInitiated: false }); await backupToken(""); closeOverlay(logoutModal); conn.clearTokenAndStop(); };
  on($("btn-logout-token"), "click", () => (logoutModal ? openOverlay(logoutModal) : performLogout()));
  ["btn-logout-cancel", "btn-cancel-logout"].forEach((id) => on($(id), "click", () => closeOverlay(logoutModal)));
  ["btn-logout-confirm", "btn-confirm-logout"].forEach((id) => on($(id), "click", performLogout));
  on(logoutModal, "click", (e) => { if (e.target?.closest?.("[data-confirm-logout]")) performLogout(); else if (e.target?.closest?.("[data-cancel-logout]")) closeOverlay(logoutModal); });

  on($("btn-reload-app"), "click", async () => {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) await Promise.all((await navigator.serviceWorker.getRegistrations()).map((r) => r.unregister()));
    location.reload();
  });

  // Screen & fullscreen controls
  const toggleStream = () => (screenClient.active ? screenClient.stop() : screenClient.start());
  on($("btn-stream-toggle"), "click", toggleStream);
  on($("btn-stream-cta"), "click", () => screenClient.start());
  on($("btn-zoom-reset"), "click", () => screenClient.resetZoom());
  on($("btn-stats-toggle"), "click", () => store.setState({ statsVisible: !store.getState().statsVisible }));
  on($("btn-cursor-toggle"), "click", () => store.setState({ cursorVisible: !store.getState().cursorVisible }));
  on($("select-display"), "change", (e) => { const c = store.getState().displays.find((d) => String(d.id) === e.target.value); screenClient.setDisplay(e.target.value, c?.width, c?.height); renderStatus(); });
  on($("select-quality"), "change", (e) => store.setState({ quality: e.target.value }));
  on($("select-transport"), "change", (e) => store.setState({ transport: e.target.value }));
  on($("btn-retry-webrtc"), "click", () => { if (store.getState().transport === "jpeg") store.setState({ transport: "auto" }); screenClient.retryWebRTC(); });
  on($("btn-audio-toggle"), "click", () => {
    if (store.getState().streamState === "jpeg") showHud(store.getState().audioUnavailableReason || "Không hỗ trợ âm thanh ở chế độ JPEG");
    else screenClient.setAudio(!store.getState().audioEnabled);
  });
  on($("btn-keep-quiet"), "click", () => setMuteMac(!store.getState().muteMac));
  on($("btn-privacy-dim"), "click", () => setPrivacyDim(!store.getState().privacyDim));
  const toggleTouchMode = () => screenClient.setScreenAsTrackpad(store.getState().screenTouchMode !== "trackpad");
  on($("btn-touch-mode"), "click", toggleTouchMode);
  on($("btn-screen-touch-toggle"), "click", toggleTouchMode);
  on($("ft-click-mode"), "click", toggleTouchMode);

  on($("btn-fullscreen-screen"), "click", () => { screenClient?.setFullscreen(true); document.body?.classList.add("is-fullscreen"); $("floating-toolbar")?.classList.remove("hidden"); });
  on($("ft-exit"), "click", () => { screenClient?.setFullscreen(false); document.body?.classList.remove("is-fullscreen"); $("floating-toolbar")?.classList.add("hidden"); });
  on($("ft-collapse"), "click", () => $("floating-toolbar")?.classList.toggle("collapsed"));
  on($("ft-right"), "click", () => sendClick("right"));
  on($("ft-drag"), "click", () => {
    const next = !store.getState().dragging;
    if (!screenClient.setDragActive(next)) { syncDrag(!next); showHud("Chưa kết nối tới Mac", { isError: true }); return; }
    syncDrag(next); showHud(next ? "Đang giữ kéo thả" : "Đã thả chuột");
  });

  // Trackpad buttons & dictation
  on($("btn-left-click"), "click", () => sendClick("left"));
  on($("btn-right-click"), "click", () => sendClick("right"));
  on($("btn-drag-lock"), "click", () => {
    const next = !store.getState().dragging;
    if (!trackpadEngine.setDragLock(next)) { syncDrag(store.getState().dragging); showHud("Chưa kết nối tới Mac", { isError: true }); return; }
    syncDrag(next); showHud(next ? "Đang giữ kéo thả" : "Đã thả chuột");
  });
  on($("btn-dictation"), "click", () => {
    const SpeechRec = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (SpeechRec) {
      if (dictating && recognition) { recognition.stop(); return; }
      try {
        const rec = new SpeechRec(); rec.lang = "vi-VN"; rec.interimResults = false; rec.maxAlternatives = 1;
        recognition = rec; dictating = true; $("btn-dictation").classList.add("active"); $("btn-dictation").setAttribute("aria-pressed", "true"); $("btn-dictation").setAttribute("aria-label", "Đang nghe… chạm để dừng");
        rec.onresult = (ev) => {
          const text = ev.results?.[0]?.[0]?.transcript || "";
          if (!text) return;
          if (!sendControl({ t: "text", value: text, enter: false })) { keyboard?.open({ focus: false }); if ($("kb-text-input")) $("kb-text-input").value = text; showHud("Chưa kết nối — đã giữ chữ trong ô nhập", { isError: true }); }
          else showHud("Đã gửi giọng nói");
        };
        rec.onerror = (ev) => { keyboard?.open({ focus: true }); showHud(ev?.error === "not-allowed" || ev?.error === "service-not-allowed" ? "Safari chặn micro — hãy chạm phím micro trên bàn phím iPhone (chế độ Live)" : "Chạm phím micro trên bàn phím iPhone để đọc thẳng sang Mac"); };
        rec.onend = () => { dictating = false; recognition = null; $("btn-dictation")?.classList.remove("active"); $("btn-dictation")?.setAttribute("aria-pressed", "false"); $("btn-dictation")?.setAttribute("aria-label", "Đọc chính tả"); };
        rec.start(); return;
      } catch { dictating = false; }
    }
    keyboard?.open({ focus: true }); showHud("Chạm phím micro trên bàn phím iPhone để đọc");
  });

  // Shortcuts, trackpad prefs, power, unlock, Apple Shortcuts copy
  on($("btn-refresh-shortcuts"), "click", () => {
    if (!store.getState().token) {
      showHud("Chưa ghép nối tới Mac", { isError: true });
      return;
    }
    refreshAll();
  });
  on($("range-sensitivity"), "input", (e) => { const v = Number(e.target.value); store.setState({ sensitivity: v }); if ($("lbl-sensitivity")) $("lbl-sensitivity").textContent = v.toFixed(1); });
  on($("chk-natural-override"), "change", (e) => store.setState({ naturalScroll: Boolean(e.target.checked) }));
  on($("chk-auto-keyboard"), "change", (e) => store.setState({ autoKeyboard: Boolean(e.target.checked) }));
  on($("select-gesture-fingers"), "change", (e) => store.setState({ gestureFingers: e.target.value }));
  on($("select-theme"), "change", (e) => { store.setState({ theme: e.target.value }); applyTheme(e.target.value); });
  on($("btn-sync-trackpad"), "click", async () => {
    try {
      const profile = await conn.apiFetch("/api/trackpad-profile/refresh", { method: "POST" });
      store.setState({ trackpadProfile: profile, naturalScroll: Boolean(profile?.natural_scroll) });
      trackpadEngine?.setProfile(profile); screenClient?.gestureEngine?.setProfile(profile); renderStatus(); showHud("Đã đồng bộ Trackpad");
    } catch (err) { showHud(err?.message || "Lỗi đồng bộ Trackpad", { isError: true }); }
  });

  $$("[data-power]").forEach((btn) => on(btn, "click", async () => {
    try { await conn.apiFetch("/api/action/power", { method: "POST", body: JSON.stringify({ action: btn.dataset.power }) }); showHud(btn.textContent?.trim() || "Đã gửi lệnh"); }
    catch (err) { showHud(err?.message || "Lỗi điều khiển nguồn", { isError: true }); }
  }));
  on($("btn-keep-awake"), "click", async () => {
    try {
      const res = await conn.apiFetch("/api/action/power", { method: "POST", body: JSON.stringify({ action: keepAwake ? "keep_awake_off" : "keep_awake_on" }) });
      keepAwake = Boolean(res.keep_awake);
      const b = $("btn-keep-awake");
      if (b) { b.textContent = `Giữ máy thức: ${keepAwake ? "Bật" : "Tắt"}`; b.classList.toggle("primary", keepAwake); b.setAttribute("aria-pressed", String(keepAwake)); }
    } catch (err) { showHud(err?.message || "Lỗi giữ máy thức", { isError: true }); }
  });
  on($("btn-mac-sleep"), "click", async () => {
    if (typeof confirm === "function" && !confirm("Cho Mac ngủ ngay bây giờ?")) return;
    try { await conn.apiFetch("/api/action/power", { method: "POST", body: JSON.stringify({ action: "sleep" }) }); showHud("Đang cho Mac ngủ"); }
    catch (err) { showHud(err?.message || "Lỗi cho Mac ngủ", { isError: true }); }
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
    try { await conn.apiFetch("/api/action/unlock", { method: "POST", body: JSON.stringify({ password: pw }) }); showHud("Đã gửi lệnh mở khóa"); }
    catch (err) { showHud(err?.message || "Mở khóa thất bại", { isError: true }); }
  });
  $$("[data-copy-shortcut]").forEach((btn) => on(btn, "click", async () => {
    const k = btn.dataset.copyShortcut, tok = store.getState().token;
    const text = k === "lock" ? `POST ${location.origin}/api/action/power\nAuthorization: Bearer ${tok}\nBody JSON: {"action":"lock"}`
      : k === "keep_awake" ? `POST ${location.origin}/api/action/power\nAuthorization: Bearer ${tok}\nBody JSON: {"action":"keep_awake_on"}`
      : `GET ${location.origin}/api/status\nAuthorization: Bearer ${tok}`;
    try { await navigator.clipboard.writeText(text); showHud("Đã sao chép"); } catch { showHud("Trình duyệt chặn sao chép", { isError: true }); }
  }));

  keyboard.bind();
  on($("kb-close-btn"), "click", () => {
    if (store.getState().mode === "type") {
      store.setState({ mode: "screen" });
    }
  });
  if (typeof document !== "undefined" && document.addEventListener) {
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
  if (typeof window !== "undefined" && window.matchMedia) {
    const themeMq = window.matchMedia("(prefers-color-scheme: light)");
    themeMq.addEventListener?.("change", () => { if (store.getState().theme === "system") applyTheme("system"); });
    const mq = window.matchMedia("(orientation: landscape) and (max-height: 500px)");
    const update = () => { const st = store.getState(); document.body?.classList.toggle("is-landscape-screen", Boolean(mq.matches && st.mode === "screen" && st.activeTab === "control")); };
    update(); mq.addEventListener?.("change", update); window.addEventListener?.("orientationchange", update);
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

store.subscribe(renderUI);
consumeFragmentToken();
wireUI();
renderUI();
renderDisplays();
renderShortcuts();
registerSW();
restoreBackupToken().finally(() => conn.connectWS());

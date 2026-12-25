import { TrackpadGestureEngine } from "./gestures.js";
import { ScreenClient } from "./screen.js";

const PROTOCOL_VERSION = 1;
const TOKEN_KEY = "macremote_token";
const TOKEN_CACHE_NAME = "macremote-auth-v1";
const TOKEN_CACHE_URL = "./.auth-token-store";
const PINNED_KEY = "macremote_pinned_shortcuts";
const SENSITIVITY_KEY = "macremote_sensitivity";
const TRANSPORT_KEY = "macremote_transport_mode";
const GESTURE_FINGERS_KEY = "macremote_gesture_fingers";
const KB_LIVE_KEY = "macremote_kb_live";
const AUTO_KB_KEY = "macremote_auto_keyboard";
const LIVE_SYNC_DEBOUNCE_MS = 40;

export function computeLiveDiff(prevRaw, curRaw) {
  const prev = String(prevRaw ?? "").normalize("NFC");
  const cur = String(curRaw ?? "").normalize("NFC");
  if (prev === cur) {
    return { prev, cur, backspaces: 0, added: "", changed: false };
  }
  const prevChars = Array.from(prev);
  const curChars = Array.from(cur);
  let k = 0;
  const minLen = Math.min(prevChars.length, curChars.length);
  while (k < minLen && prevChars[k] === curChars[k]) {
    k += 1;
  }
  const backspaces = prevChars.length - k;
  const added = curChars.slice(k).join("");
  return { prev, cur, backspaces, added, changed: backspaces > 0 || added.length > 0 };
}

const state = {
  token: localStorage.getItem(TOKEN_KEY) || "",
  ws: null,
  wsConnected: false,
  reconnectTimer: null,
  reconnectDelay: 1000,
  status: null,
  profile: null,
  displays: [],
  shortcuts: [],
  pinned: new Set(JSON.parse(localStorage.getItem(PINNED_KEY) || "[]")),
  sensitivity: Number(localStorage.getItem(SENSITIVITY_KEY) || "1.3"),
  naturalScroll: null,
  gestureFingers: localStorage.getItem(GESTURE_FINGERS_KEY) || "auto",
  kbLive: localStorage.getItem(KB_LIVE_KEY) === "1",
  autoKeyboard: localStorage.getItem(AUTO_KB_KEY) !== "0",
  secureInput: false,
  focusHintLocked: false,
  mods: new Set(),
  privacyDim: false,
  muteMac: false,
  dragLock: false,
  keepAwake: false,
  audioEnabled: false,
  recognition: null,
  dictating: false,
};

const $ = (id) => document.getElementById(id);

async function persistToken(token) {
  state.token = token;
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
    if ("caches" in window) {
      try {
        const c = await caches.open(TOKEN_CACHE_NAME);
        await c.put(TOKEN_CACHE_URL, new Response(token, { headers: { "Content-Type": "text/plain" } }));
      } catch {
        // ignore cache storage failure
      }
    }
  } else {
    localStorage.removeItem(TOKEN_KEY);
    if ("caches" in window) {
      try {
        await caches.delete(TOKEN_CACHE_NAME);
      } catch {
        // ignore
      }
    }
  }
}

async function restoreBackupToken() {
  if (state.token || !("caches" in window)) return false;
  try {
    const c = await caches.open(TOKEN_CACHE_NAME);
    const hit = await c.match(TOKEN_CACHE_URL);
    if (hit) {
      const tok = (await hit.text()).trim();
      if (tok) {
        state.token = tok;
        localStorage.setItem(TOKEN_KEY, tok);
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

function consumeFragmentToken() {
  if (!location.hash || !location.hash.includes("token=")) return;
  const params = new URLSearchParams(location.hash.slice(1));
  const tok = params.get("token");
  if (tok) {
    persistToken(tok.trim());
  }
  history.replaceState(null, "", location.pathname + location.search);
}

let hudTimer = null;
function showHud(text, { isError = false } = {}) {
  const el = $("gesture-hud");
  el.textContent = text;
  el.classList.toggle("error", Boolean(isError));
  el.classList.add("show");
  if (hudTimer) clearTimeout(hudTimer);
  hudTimer = setTimeout(() => el.classList.remove("show"), isError ? 2600 : 1000);
}

function setConnStatus(mode, meta = "") {
  const dot = $("conn-dot");
  dot.classList.remove("online", "connecting");
  if (mode === "online") dot.classList.add("online");
  if (mode === "connecting") dot.classList.add("connecting");
  $("host-meta").textContent = meta || mode;
  $("banner-offline").classList.toggle("hidden", mode === "online");
}

function sendWS(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN && state.wsConnected) {
    state.ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) {
    headers.set("Authorization", `Bearer ${state.token}`);
  }
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const resp = await fetch(path, { ...options, headers });
  if (resp.status === 401) {
    openPairModal();
    throw new Error("Token không hợp lệ");
  }
  if (!resp.ok) {
    let detail = "";
    const errText = await resp.text().catch(() => "");
    try {
      const parsed = JSON.parse(errText);
      detail = parsed.detail || "";
    } catch {
      detail = errText;
    }
    throw new Error(detail || `Lỗi HTTP ${resp.status}`);
  }
  return resp.json();
}

function connectWS() {
  if (!state.token) {
    setConnStatus("offline", "Cần token");
    openPairModal();
    return;
  }
  if (state.ws) {
    const prev = state.ws;
    state.ws = null;
    prev.onopen = null;
    prev.onmessage = null;
    prev.onclose = null;
    prev.onerror = null;
    try {
      prev.close();
    } catch {
      // ignore
    }
  }
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }

  setConnStatus("connecting", "Đang kết nối…");
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  state.ws = ws;
  state.wsConnected = false;
  let lastErrorCode = "";

  ws.onopen = () => {
    if (state.ws !== ws) return;
    ws.send(JSON.stringify({ t: "auth", token: state.token, protocol: PROTOCOL_VERSION }));
  };

  ws.onmessage = (event) => {
    if (state.ws !== ws) return;
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.t === "auth_ok") {
      state.wsConnected = true;
      state.reconnectDelay = 1000;
      syncDragUI(false);
      screenClient.resetCursorSync();
      if (msg.protocol && msg.protocol !== PROTOCOL_VERSION) {
        $("banner-reload").classList.remove("hidden");
      }
      setConnStatus("online", "Đã kết nối");
      refreshAll();
    } else if (msg.t === "cursor") {
      screenClient.applyCursorSync(msg);
    } else if (msg.t === "cursor_shape") {
      screenClient.applyCursorShape(msg);
    } else if (msg.t === "focus_hint") {
      state.focusHintLocked = Boolean(msg.locked);
      if (msg.is_text && state.autoKeyboard) {
        applyInputSecurityMode(Boolean(msg.secure));
        const drawer = $("keyboard-drawer");
        const input = $("kb-text-input");
        if (drawer && drawer.classList.contains("hidden")) {
          drawer.classList.remove("hidden");
        }
        if (input && document.activeElement !== input) {
          input.focus();
        }
        if (msg.secure) {
          showHud(msg.locked ? "Mac đang khóa — nhập mật khẩu" : "Ô mật khẩu — đã ẩn ký tự");
        }
      } else if (!msg.is_text && !msg.secure && state.secureInput) {
        const input = $("kb-text-input");
        if (!input || input.value === "") {
          applyInputSecurityMode(false);
        }
      }
    } else if (msg.t === "pong" && typeof msg.c === "number") {
      screenClient.metrics.moveRttMs = Math.max(0, Math.round(performance.now() - msg.c));
    } else if (msg.t === "error") {
      lastErrorCode = msg.code || "";
      if (msg.code === "protocol_mismatch") {
        $("banner-reload").classList.remove("hidden");
      } else {
        showHud(msg.message || msg.code || "Lỗi kết nối", { isError: true });
      }
    }
  };

  ws.onclose = (ev) => {
    if (state.ws !== ws) return;
    state.ws = null;
    state.wsConnected = false;
    syncDragUI(false);

    const reason = ev.reason || lastErrorCode || "";
    if (ev.code === 1008) {
      if (reason === "protocol_mismatch") {
        setConnStatus("offline", "Cần tải lại ứng dụng");
        $("banner-reload").classList.remove("hidden");
        return;
      }
      if (reason === "invalid_token") {
        setConnStatus("offline", "Sai token");
        openPairModal();
        return;
      }
      if (reason === "rate_limited") {
        setConnStatus("offline", "Quá nhiều lần thử — đợi 5 giây…");
        state.reconnectTimer = setTimeout(connectWS, 5000);
        return;
      }
    }

    setConnStatus("offline", "Ngoại tuyến — đang thử lại…");
    const delay = state.reconnectDelay;
    state.reconnectDelay = Math.min(8000, state.reconnectDelay * 1.6);
    state.reconnectTimer = setTimeout(connectWS, delay);
  };
}

function syncHardwareButtons() {
  $("btn-privacy-dim").classList.toggle("active", state.privacyDim);
  $("btn-keep-quiet").classList.toggle("active", state.muteMac);
}

function syncDragUI(active) {
  const on = Boolean(active);
  state.dragLock = on;
  trackpad.dragLock = on;
  screenClient.dragActive = on;
  $("btn-drag-lock")?.classList.toggle("active", on);
  $("ft-drag")?.classList.toggle("active", on);
}

async function refreshAll() {
  try {
    const [status, profile, displays, shortcuts] = await Promise.all([
      apiFetch("/api/status"),
      apiFetch("/api/trackpad-profile"),
      apiFetch("/api/displays"),
      apiFetch("/api/shortcuts"),
    ]);
    state.status = status;
    state.profile = profile;
    state.displays = displays.displays || [];
    state.shortcuts = shortcuts.shortcuts || [];
    renderStatus();
    renderDisplays();
    renderShortcuts();
  } catch {
    // Handled by apiFetch / reconnect
  }
}

function renderStatus() {
  const s = state.status;
  if (!s) return;

  $("host-name").textContent = s.hostname || "MacRemote";
  const batt = s.battery?.percent != null ? `${s.battery.percent}%${s.battery.charging ? " ⚡" : ""}` : "";
  $("host-meta").textContent = [state.wsConnected ? "Trực tuyến" : "Ngoại tuyến", batt].filter(Boolean).join(" · ");

  if (s.protocol && s.protocol !== PROTOCOL_VERSION) {
    $("banner-reload").classList.remove("hidden");
  }

  const missing = [];
  if (s.accessibility_granted === false) missing.push("Trợ năng (Accessibility)");
  if (s.screen_recording_granted === false) missing.push("Ghi màn hình (Screen Recording)");
  const permBanner = $("banner-perm");
  if (missing.length > 0) {
    permBanner.classList.remove("hidden");
    $("banner-perm-text").textContent = `Thiếu quyền macOS: ${missing.join(", ")}. Mở Cài đặt hệ thống → Quyền riêng tư & Bảo mật để bật.`;
  } else {
    permBanner.classList.add("hidden");
  }

  state.keepAwake = Boolean(s.keep_awake);
  $("btn-keep-awake").textContent = `Giữ máy thức: ${state.keepAwake ? "Bật" : "Tắt"}`;
  $("btn-keep-awake").classList.toggle("primary", state.keepAwake);

  state.privacyDim = Boolean(s.privacy_dim_active);
  state.muteMac = Boolean(s.mute_mac_active);
  syncHardwareButtons();

  const feat = s.features || {};
  $("btn-unlock-open").classList.toggle("hidden", !feat.unlock);
  $("btn-keep-quiet").classList.toggle("hidden", !feat.keep_quiet);
  $("btn-audio-toggle").classList.toggle("hidden", !feat.audio);
  const selectedDisp = state.displays.find((d) => String(d.id) === $("select-display").value) || state.displays[0];
  const canDim = Boolean(feat.privacy_dim && (selectedDisp ? selectedDisp.can_dim !== false : true));
  $("btn-privacy-dim").classList.toggle("hidden", !canDim);

  if (state.profile?.launchpad_label) {
    $("btn-launchpad-chip").textContent = state.profile.launchpad_label;
  }

  if (state.profile) {
    const chk = $("chk-natural-override");
    if (state.naturalScroll === null) {
      chk.checked = Boolean(state.profile.natural_scroll);
    }
  }

  $("wol-mac").textContent = s.mac_address || "Không tìm thấy";
  $("sc-url-power").textContent = `${location.origin}/api/action/power`;

  const rows = [
    ["Phiên bản", `v${s.version} (giao thức ${s.protocol})`],
    ["Pin", batt || "—"],
    ["Quyền Trợ năng", s.accessibility_granted ? "Đã cấp" : "Thiếu"],
    ["Quyền Ghi màn hình", s.screen_recording_granted ? "Đã cấp" : "Thiếu"],
    ["Máy đang xem", String(s.streaming_clients ?? 0)],
    ["Cuộn tự nhiên", state.profile ? (state.profile.natural_scroll ? "Bật" : "Tắt") : "—"],
    ["Kéo 3 ngón", state.profile ? (state.profile.three_finger_drag ? "Bật" : "Tắt") : "—"],
    ["Vuốt đổi màn", state.profile ? `${state.profile.gesture_finger_count} ngón` : "—"],
  ];
  $("status-kv").innerHTML = rows
    .map(([k, v]) => `<div class="kv-item"><span class="kv-key">${k}</span><span>${v}</span></div>`)
    .join("");
}

function renderDisplays() {
  const sel = $("select-display");
  const current = sel.value;
  sel.innerHTML = "";
  for (const d of state.displays) {
    const opt = document.createElement("option");
    opt.value = String(d.id);
    opt.textContent = `${d.name} (${d.width}×${d.height})`;
    sel.appendChild(opt);
  }
  if (current && [...sel.options].some((o) => o.value === current)) {
    sel.value = current;
  }
  if (sel.value) {
    const chosen = state.displays.find((d) => String(d.id) === sel.value);
    screenClient.setDisplay(sel.value, chosen?.width, chosen?.height);
  }
}

function makeShortcutTile(sc) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "shortcut-tile";
  const isPinned = state.pinned.has(sc.id);
  btn.innerHTML = `
    <span class="sc-group">${sc.group || ""}</span>
    <span class="sc-label">${sc.label}</span>
    <span class="pin-btn ${isPinned ? "pinned" : ""}" data-pin="${sc.id}" title="Ghim">${isPinned ? "★" : "☆"}</span>
  `;
  btn.addEventListener("click", async (ev) => {
    const pinEl = ev.target.closest("[data-pin]");
    if (pinEl) {
      ev.stopPropagation();
      const id = pinEl.getAttribute("data-pin");
      if (state.pinned.has(id)) state.pinned.delete(id);
      else state.pinned.add(id);
      localStorage.setItem(PINNED_KEY, JSON.stringify([...state.pinned]));
      renderShortcuts();
      return;
    }
    try {
      await apiFetch("/api/action/shortcut", {
        method: "POST",
        body: JSON.stringify({ id: sc.id }),
      });
      showHud(sc.label);
    } catch (err) {
      showHud(err?.message || "Không chạy được phím tắt", { isError: true });
    }
  });
  return btn;
}

function renderShortcuts() {
  const grid = $("shortcuts-grid");
  const pinnedGrid = $("pinned-shortcuts-grid");
  grid.innerHTML = "";
  pinnedGrid.innerHTML = "";
  let pinnedCount = 0;
  for (const sc of state.shortcuts) {
    grid.appendChild(makeShortcutTile(sc));
    if (state.pinned.has(sc.id)) {
      pinnedGrid.appendChild(makeShortcutTile(sc));
      pinnedCount += 1;
    }
  }
  $("pinned-shortcuts-card").classList.toggle("hidden", pinnedCount === 0);
}

function openPairModal() {
  $("input-pair-code").value = "";
  $("input-token").value = state.token || "";
  $("pair-error").classList.add("hidden");
  $("pair-error").textContent = "";
  $("modal-pair").classList.remove("hidden");
  setTimeout(() => $("input-pair-code")?.focus(), 50);
}

function closePairModal() {
  $("modal-pair").classList.add("hidden");
}

function applyInputSecurityMode(secure) {
  state.secureInput = Boolean(secure);
  const input = $("kb-text-input");
  if (!input) return;
  input.type = state.secureInput ? "password" : "text";
  if (state.secureInput) {
    input.setAttribute("autocorrect", "off");
  }
  if (typeof updateKbPlaceholderRef === "function") {
    updateKbPlaceholderRef();
  }
}

let updateKbPlaceholderRef = null;

function maybeOpenKeyboardOnTap(btn) {
  if (btn !== "left" || !state.autoKeyboard) return;
  if (!screenClient.cursorIsIBeam && !state.focusHintLocked) return;
  const drawer = $("keyboard-drawer");
  const input = $("kb-text-input");
  if (!drawer || !input) return;
  if (state.focusHintLocked) {
    applyInputSecurityMode(true);
  }
  drawer.classList.remove("hidden");
  // Must execute synchronously inside touchend so iOS Safari opens the virtual keyboard.
  input.focus();
}

const screenClient = new ScreenClient({
  stage: $("screen-stage"),
  viewport: $("screen-viewport"),
  videoEl: $("screen-video"),
  jpegEl: $("screen-jpeg"),
  cursorEl: $("local-cursor"),
  statsEl: $("stats-overlay"),
  placeholderEl: $("screen-placeholder"),
  placeholderTextEl: $("screen-placeholder-text"),
  badgeEl: $("stream-badge"),
  zoomResetBtn: $("btn-zoom-reset"),
  getToken: () => state.token,
  getProtocol: () => PROTOCOL_VERSION,
  sendControl: sendWS,
  onProtocolMismatch: () => $("banner-reload").classList.remove("hidden"),
  onTapClick: maybeOpenKeyboardOnTap,
  onStateChange: (active, mode = "idle") => {
    $("btn-stream-toggle").classList.toggle("active", active);
    $("btn-stream-toggle").textContent = active ? "Dừng" : "Bắt đầu";
    const showRetry =
      active && ((mode === "jpeg" && screenClient.transportPref !== "jpeg") || mode === "webrtc_error");
    $("btn-retry-webrtc")?.classList.toggle("hidden", !showRetry);
    if (!active) {
      syncDragUI(false);
      if (state.privacyDim || state.muteMac) {
        state.privacyDim = false;
        state.muteMac = false;
        syncHardwareButtons();
      }
    }
  },
});

const trackpad = new TrackpadGestureEngine($("trackpad"), {
  send: (payload) => {
    if (payload && (payload.t === "move" || payload.t === "scroll")) {
      return screenClient.sendFastMove(
        { ...payload, c: Math.round(performance.now()) },
        { reliable: Boolean(payload._reliable) }
      );
    }
    if (payload && (payload.t === "click" || payload.t === "gesture" || payload.t === "key")) {
      screenClient.noteInteraction();
    }
    return sendWS(payload);
  },
  onHud: (msg) => showHud(msg),
  getProfile: () => state.profile,
  getSettings: () => ({
    sensitivity: state.sensitivity,
    naturalScroll: state.naturalScroll,
    gestureFingers: state.gestureFingers,
  }),
  onTapClick: maybeOpenKeyboardOnTap,
});

function wireUI() {
  for (const tabBtn of document.querySelectorAll(".tab-btn")) {
    tabBtn.addEventListener("click", () => {
      const target = tabBtn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === tabBtn));
      document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${target}`));
    });
  }

  $("btn-pair-open").addEventListener("click", openPairModal);
  $("btn-pair-cancel").addEventListener("click", closePairModal);

  const submitPairing = async () => {
    const codeRaw = $("input-pair-code").value.replace(/\D/g, "");
    const tokRaw = $("input-token").value.trim();
    const errEl = $("pair-error");
    errEl.classList.add("hidden");
    errEl.textContent = "";

    if (codeRaw.length === 6) {
      $("btn-pair-submit").disabled = true;
      try {
        const resp = await fetch("/api/pair/exchange", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: codeRaw }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.token) {
          errEl.textContent = data.detail || "Mã PIN 6 số không đúng hoặc chưa cài trên Mac";
          errEl.classList.remove("hidden");
          return;
        }
        await persistToken(data.token);
        closePairModal();
        connectWS();
        showHud("Đã mở khóa kết nối");
      } catch {
        errEl.textContent = "Không kết nối được tới Mac";
        errEl.classList.remove("hidden");
      } finally {
        $("btn-pair-submit").disabled = false;
      }
      return;
    }

    if (tokRaw) {
      await persistToken(tokRaw);
      closePairModal();
      connectWS();
      return;
    }

    errEl.textContent = "Nhập đủ 6 số PIN đã cài trên Mac hoặc dán Token.";
    errEl.classList.remove("hidden");
  };

  $("input-pair-code").addEventListener("input", () => {
    const digits = $("input-pair-code").value.replace(/\D/g, "").slice(0, 6);
    if (digits.length === 6) {
      submitPairing();
    }
  });
  $("form-pair").addEventListener("submit", (e) => {
    e.preventDefault();
    submitPairing();
  });

  $("btn-logout-token").addEventListener("click", async () => {
    await persistToken("");
    screenClient.stop();
    if (state.ws) state.ws.close();
    openPairModal();
  });

  $("btn-reload-app").addEventListener("click", async () => {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    location.reload();
  });

  const toggleStream = () => (screenClient.active ? screenClient.stop() : screenClient.start());
  $("btn-stream-toggle").addEventListener("click", toggleStream);
  $("btn-stream-cta").addEventListener("click", toggleStream);
  $("btn-zoom-reset").addEventListener("click", () => screenClient.resetZoom());
  $("btn-stats-toggle").addEventListener("click", () => {
    const next = !screenClient.showStats;
    $("btn-stats-toggle").classList.toggle("active", next);
    screenClient.setStatsVisible(next);
  });
  $("btn-cursor-toggle").addEventListener("click", () => {
    const next = !screenClient.showLocalCursor;
    $("btn-cursor-toggle").classList.toggle("active", next);
    screenClient.setLocalCursorEnabled(next);
  });
  $("select-display").addEventListener("change", (e) => {
    const chosen = state.displays.find((d) => String(d.id) === e.target.value);
    screenClient.setDisplay(e.target.value, chosen?.width, chosen?.height);
    renderStatus();
  });
  $("select-quality").addEventListener("change", (e) => screenClient.setQuality(e.target.value));

  const savedTransport = localStorage.getItem(TRANSPORT_KEY) || "auto";
  $("select-transport").value = savedTransport;
  screenClient.setTransportPref(savedTransport);
  $("select-transport").addEventListener("change", (e) => {
    const val = e.target.value;
    localStorage.setItem(TRANSPORT_KEY, val);
    screenClient.setTransportPref(val);
  });
  $("btn-retry-webrtc").addEventListener("click", () => {
    if ($("select-transport").value === "jpeg") {
      $("select-transport").value = "auto";
      localStorage.setItem(TRANSPORT_KEY, "auto");
    }
    screenClient.retryWebRTC();
  });

  $("btn-audio-toggle").addEventListener("click", () => {
    state.audioEnabled = !state.audioEnabled;
    $("btn-audio-toggle").classList.toggle("active", state.audioEnabled);
    screenClient.setAudio(state.audioEnabled);
  });

  $("btn-keep-quiet").addEventListener("click", async () => {
    const desired = !state.muteMac;
    try {
      const res = await apiFetch("/api/stream/options", {
        method: "POST",
        body: JSON.stringify({ mute_mac: desired }),
      });
      state.muteMac = Boolean(res.mute_mac);
      syncHardwareButtons();
      showHud(state.muteMac ? "Đã tắt tiếng Mac" : "Đã mở lại tiếng Mac");
    } catch (err) {
      syncHardwareButtons();
      showHud(err?.message || "Không đổi được trạng thái âm thanh", { isError: true });
    }
  });

  $("btn-privacy-dim").addEventListener("click", async () => {
    const desired = !state.privacyDim;
    try {
      const res = await apiFetch("/api/stream/options", {
        method: "POST",
        body: JSON.stringify({
          display_id: Number($("select-display").value) || 1,
          privacy_dim: desired,
        }),
      });
      state.privacyDim = Boolean(res.privacy_dim);
      syncHardwareButtons();
      if (desired && !state.privacyDim) {
        showHud("Màn hình này không hỗ trợ che độ sáng", { isError: true });
      } else {
        showHud(state.privacyDim ? "Đã che màn hình Mac" : "Đã khôi phục độ sáng");
      }
    } catch (err) {
      syncHardwareButtons();
      showHud(err?.message || "Không đổi được độ sáng màn hình", { isError: true });
    }
  });

  const enterFullscreen = () => {
    screenClient.setFullscreen(true);
    $("floating-toolbar").classList.remove("hidden");
  };
  const exitFullscreen = () => {
    screenClient.setFullscreen(false);
    $("floating-toolbar").classList.add("hidden");
  };
  $("btn-fullscreen-screen").addEventListener("click", enterFullscreen);
  $("ft-exit").addEventListener("click", exitFullscreen);
  $("ft-collapse").addEventListener("click", () => $("floating-toolbar").classList.toggle("collapsed"));
  $("ft-kb").addEventListener("click", () => $("keyboard-drawer").classList.toggle("hidden"));
  $("ft-right").addEventListener("click", () => {
    if (!sendWS({ t: "click", btn: "right", count: 1 })) {
      showHud("Chưa kết nối tới Mac", { isError: true });
    }
  });
  $("ft-drag").addEventListener("click", () => {
    const next = !screenClient.dragActive;
    if (!screenClient.setDragActive(next)) {
      syncDragUI(!next);
      showHud("Chưa kết nối tới Mac", { isError: true });
      return;
    }
    syncDragUI(next);
    showHud(next ? "Đang giữ kéo thả" : "Đã thả chuột");
  });
  $("ft-click-mode").addEventListener("click", () => {
    const next = !screenClient.screenAsTrackpad;
    screenClient.setScreenAsTrackpad(next);
    $("ft-click-mode").textContent = next ? "Trackpad" : "Chạm thẳng";
    $("ft-click-mode").classList.toggle("active", next);
  });

  $("quick-gestures").addEventListener("click", (e) => {
    const comboBtn = e.target.closest("[data-combo]");
    if (comboBtn) {
      const [key, modStr] = comboBtn.dataset.combo.split(":");
      const mods = modStr.split(",").filter(Boolean);
      if (sendWS({ t: "key", key, mods })) {
        showHud(comboBtn.textContent);
      } else {
        showHud("Chưa kết nối tới Mac", { isError: true });
      }
      return;
    }
    const btn = e.target.closest("[data-gesture]");
    if (!btn) return;
    if (sendWS({ t: "gesture", name: btn.dataset.gesture })) {
      showHud(btn.textContent);
    } else {
      showHud("Chưa kết nối tới Mac", { isError: true });
    }
  });

  $("btn-left-click").addEventListener("click", () => {
    if (!sendWS({ t: "click", btn: "left", count: 1 })) {
      showHud("Chưa kết nối tới Mac", { isError: true });
    }
  });
  $("btn-right-click").addEventListener("click", () => {
    if (!sendWS({ t: "click", btn: "right", count: 1 })) {
      showHud("Chưa kết nối tới Mac", { isError: true });
    }
  });
  $("btn-drag-lock").addEventListener("click", () => {
    const next = !state.dragLock;
    if (!trackpad.setDragLock(next)) {
      syncDragUI(state.dragLock);
      showHud("Chưa kết nối tới Mac", { isError: true });
      return;
    }
    syncDragUI(next);
    showHud(state.dragLock ? "Đang giữ kéo thả" : "Đã thả chuột");
  });

  $("btn-dictation").addEventListener("click", () => {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRec) {
      if (state.dictating && state.recognition) {
        state.recognition.stop();
        return;
      }
      try {
        const rec = new SpeechRec();
        rec.lang = "vi-VN";
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        state.recognition = rec;
        state.dictating = true;
        $("btn-dictation").classList.add("active");
        $("btn-dictation").textContent = "Đang nghe…";
        rec.onresult = (ev) => {
          const text = ev.results?.[0]?.[0]?.transcript || "";
          if (text) {
            if (!sendWS({ t: "text", value: text, enter: false })) {
              $("keyboard-drawer").classList.remove("hidden");
              $("kb-text-input").value = text;
              showHud("Chưa kết nối — đã giữ chữ trong ô nhập", { isError: true });
            } else {
              showHud("Đã gửi giọng nói");
            }
          }
        };
        rec.onerror = (ev) => {
          $("keyboard-drawer").classList.remove("hidden");
          $("kb-text-input").focus();
          const reason = ev?.error === "not-allowed" || ev?.error === "service-not-allowed"
            ? "Safari chặn micro — hãy chạm phím micro trên bàn phím iPhone (chế độ Live)"
            : "Chạm phím micro trên bàn phím iPhone để đọc thẳng sang Mac";
          showHud(reason);
        };
        rec.onend = () => {
          state.dictating = false;
          state.recognition = null;
          $("btn-dictation").classList.remove("active");
          $("btn-dictation").textContent = "Đọc";
        };
        rec.start();
        return;
      } catch {
        state.dictating = false;
      }
    }
    $("keyboard-drawer").classList.remove("hidden");
    $("kb-text-input").focus();
    showHud("Chạm phím micro trên bàn phím iPhone để đọc");
  });

  let lastSyncedValue = "";
  let isComposing = false;
  let liveSyncTimer = null;

  const cancelLiveSyncTimer = () => {
    if (liveSyncTimer) {
      clearTimeout(liveSyncTimer);
      liveSyncTimer = null;
    }
  };

  const resetLiveBuffer = () => {
    cancelLiveSyncTimer();
    $("kb-text-input").value = "";
    lastSyncedValue = "";
    isComposing = false;
  };

  const syncLiveDiff = ({ force = false } = {}) => {
    if (force) cancelLiveSyncTimer();
    const input = $("kb-text-input");
    const diff = computeLiveDiff(lastSyncedValue, input.value);
    if (!diff.changed) {
      lastSyncedValue = diff.cur;
      return { ok: true, sent: false };
    }
    const isAsciiOnly = /^[\x20-\x7e\n]*$/.test(diff.added);
    if (
      !sendWS({
        t: "text",
        value: diff.added,
        backspaces: diff.backspaces,
        enter: false,
        direct: isAsciiOnly,
      })
    ) {
      showHud("Chưa kết nối tới Mac", { isError: true });
      return { ok: false, sent: false };
    }
    lastSyncedValue = diff.cur;
    if (!isComposing && diff.cur.length > 160 && /\s$/.test(diff.cur)) {
      resetLiveBuffer();
    }
    return { ok: true, sent: true };
  };

  const scheduleLiveSync = () => {
    cancelLiveSyncTimer();
    liveSyncTimer = setTimeout(() => {
      liveSyncTimer = null;
      if (state.kbLive && state.mods.size === 0) {
        syncLiveDiff();
      }
    }, LIVE_SYNC_DEBOUNCE_MS);
  };

  const flushPendingLiveSync = () => {
    if (liveSyncTimer && state.kbLive && state.mods.size === 0) {
      syncLiveDiff({ force: true });
    }
  };

  const updateKbPlaceholder = () => {
    const input = $("kb-text-input");
    if (state.mods.size > 0) {
      input.placeholder = `Đang giữ ${[...state.mods].join("+").toUpperCase()} — gõ 1 phím (vd: a, s, f, q)…`;
    } else if (state.secureInput) {
      input.placeholder = "Nhập mật khẩu (ẩn ký tự, gửi trực tiếp)…";
    } else if (state.kbLive) {
      input.placeholder = "Gõ trực tiếp sang Mac (hỗ trợ Telex/pass)…";
    } else {
      input.placeholder = "Soạn văn bản tiếng Việt rồi bấm Gửi (kèm Enter)…";
    }
  };
  updateKbPlaceholderRef = updateKbPlaceholder;

  const clearMods = () => {
    state.mods.clear();
    document.querySelectorAll("[data-mod]").forEach((b) => b.classList.remove("active"));
    updateKbPlaceholder();
  };

  const updateKbLiveUI = () => {
    const liveBtn = $("kb-live-toggle");
    if (liveBtn) {
      liveBtn.classList.toggle("active", state.kbLive);
      liveBtn.textContent = state.kbLive ? "Live" : "Soạn";
      liveBtn.setAttribute(
        "title",
        state.kbLive
          ? "Đang đồng bộ từng phím — bấm để chuyển sang chế độ Soạn"
          : "Đang ở chế độ Soạn — bấm Gửi để gửi toàn bộ"
      );
    }
    const sendBtn = $("kb-send-btn");
    if (sendBtn) {
      sendBtn.setAttribute(
        "aria-label",
        state.kbLive ? "Đồng bộ và gửi Enter" : "Gửi văn bản kèm Enter"
      );
      sendBtn.setAttribute(
        "title",
        state.kbLive ? "Đồng bộ phần còn lại và gửi Enter" : "Gửi toàn bộ văn bản kèm phím Enter"
      );
    }
    const textOnlyBtn = $("kb-send-enter-btn");
    if (textOnlyBtn) {
      textOnlyBtn.setAttribute("aria-label", "Chỉ gửi chữ (không Enter)");
      textOnlyBtn.setAttribute("title", "Chỉ gửi chữ (không Enter)");
    }
    updateKbPlaceholder();
  };

  const preventBlurOnTap = (el) => {
    if (!el) return;
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
    });
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
    });
  };
  preventBlurOnTap($("kb-send-btn"));
  preventBlurOnTap($("kb-send-enter-btn"));
  preventBlurOnTap($("kb-live-toggle"));

  $("btn-kb-toggle").addEventListener("click", () => {
    const drawer = $("keyboard-drawer");
    drawer.classList.toggle("hidden");
    if (!drawer.classList.contains("hidden")) {
      $("kb-text-input")?.focus();
    } else {
      flushPendingLiveSync();
      resetLiveBuffer();
    }
  });
  $("kb-close-btn").addEventListener("click", () => {
    $("keyboard-drawer").classList.add("hidden");
    flushPendingLiveSync();
    resetLiveBuffer();
    applyInputSecurityMode(false);
  });
  $("kb-live-toggle")?.addEventListener("click", () => {
    if (state.kbLive) {
      syncLiveDiff({ force: true });
    }
    state.kbLive = !state.kbLive;
    localStorage.setItem(KB_LIVE_KEY, state.kbLive ? "1" : "0");
    resetLiveBuffer();
    updateKbLiveUI();
    $("kb-text-input")?.focus();
  });
  updateKbLiveUI();

  const sendInputText = (enter) => {
    const input = $("kb-text-input");
    const rawVal = input.value;
    const val = rawVal.normalize("NFC");
    const chars = Array.from(val);

    if (state.mods.size > 0 && chars.length === 1 && !enter) {
      if (!sendWS({ t: "key", key: chars[0], mods: [...state.mods] })) {
        showHud("Chưa kết nối tới Mac", { isError: true });
        return;
      }
      resetLiveBuffer();
      clearMods();
      showHud("Đã gửi phím tắt");
      return;
    }

    if (state.kbLive) {
      const res = syncLiveDiff({ force: true });
      if (!res.ok) return;
      if (enter) {
        if (!sendWS({ t: "key", key: "return", mods: [] })) {
          showHud("Chưa kết nối tới Mac", { isError: true });
          return;
        }
        resetLiveBuffer();
        showHud(res.sent ? "Đã gửi + Enter" : "Đã gửi Enter");
        return;
      }
      if (!rawVal) {
        showHud("Ô nhập đang trống");
        return;
      }
      resetLiveBuffer();
      showHud(res.sent ? "Đã gửi" : "Đã đồng bộ sang Mac");
      return;
    }

    if (!rawVal && !enter) {
      showHud("Ô nhập đang trống");
      return;
    }
    if (!rawVal && enter) {
      if (!sendWS({ t: "key", key: "return", mods: [] })) {
        showHud("Chưa kết nối tới Mac", { isError: true });
        return;
      }
      showHud("Đã gửi Enter");
      return;
    }
    if (!sendWS({ t: "text", value: val, enter, direct: state.secureInput })) {
      showHud("Chưa kết nối tới Mac", { isError: true });
      return;
    }
    resetLiveBuffer();
    if (state.secureInput) {
      applyInputSecurityMode(false);
    }
    showHud(enter ? "Đã gửi + Enter" : "Đã gửi");
  };

  $("kb-text-input").addEventListener("compositionstart", () => {
    isComposing = true;
    cancelLiveSyncTimer();
  });
  $("kb-text-input").addEventListener("compositionend", () => {
    isComposing = false;
    if (state.kbLive && state.mods.size === 0) {
      syncLiveDiff({ force: true });
    }
  });
  $("kb-text-input").addEventListener("input", (e) => {
    const input = $("kb-text-input");
    const val = input.value;
    const chars = Array.from(val.normalize("NFC"));
    if (state.mods.size > 0 && chars.length === 1) {
      if (sendWS({ t: "key", key: chars[0], mods: [...state.mods] })) {
        resetLiveBuffer();
        clearMods();
        showHud("Đã gửi phím tắt");
      } else {
        showHud("Chưa kết nối tới Mac", { isError: true });
      }
      return;
    }
    if (!state.kbLive) return;
    if (e.isComposing || isComposing) {
      // If user hit space/newline/punctuation, composition usually commits.
      if (!/[\s\n.,!?]$/.test(val)) return;
      syncLiveDiff({ force: true });
      return;
    }
    if (/[\s\n.,!?]$/.test(val)) {
      syncLiveDiff({ force: true });
      return;
    }
    scheduleLiveSync();
  });

  $("kb-send-btn").addEventListener("click", () => sendInputText(true));
  $("kb-send-enter-btn").addEventListener("click", () => sendInputText(false));
  $("kb-text-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      sendInputText(true);
    } else if (e.key === "Backspace" && $("kb-text-input").value === "") {
      e.preventDefault();
      if (!sendWS({ t: "key", key: "backspace", mods: [...state.mods] })) {
        showHud("Chưa kết nối tới Mac", { isError: true });
      }
    }
  });

  $("keyboard-drawer").addEventListener("click", (e) => {
    const modBtn = e.target.closest("[data-mod]");
    if (modBtn) {
      const m = modBtn.dataset.mod;
      if (state.mods.has(m)) state.mods.delete(m);
      else state.mods.add(m);
      modBtn.classList.toggle("active", state.mods.has(m));
      updateKbPlaceholder();
      return;
    }
    const keyBtn = e.target.closest("[data-key]");
    if (keyBtn) {
      if (!sendWS({ t: "key", key: keyBtn.dataset.key, mods: [...state.mods] })) {
        showHud("Chưa kết nối tới Mac", { isError: true });
        return;
      }
      clearMods();
      return;
    }
    const comboBtn = e.target.closest("[data-combo]");
    if (comboBtn) {
      const [key, modStr] = comboBtn.dataset.combo.split(":");
      const mergedMods = [...new Set([...state.mods, ...modStr.split(",").filter(Boolean)])];
      if (!sendWS({ t: "key", key, mods: mergedMods })) {
        showHud("Chưa kết nối tới Mac", { isError: true });
        return;
      }
      clearMods();
    }
  });

  $("btn-refresh-shortcuts").addEventListener("click", refreshAll);

  $("range-sensitivity").value = String(state.sensitivity);
  $("lbl-sensitivity").textContent = state.sensitivity.toFixed(1);
  $("range-sensitivity").addEventListener("input", (e) => {
    state.sensitivity = Number(e.target.value);
    $("lbl-sensitivity").textContent = state.sensitivity.toFixed(1);
    localStorage.setItem(SENSITIVITY_KEY, String(state.sensitivity));
  });
  $("chk-natural-override").addEventListener("change", (e) => {
    state.naturalScroll = Boolean(e.target.checked);
  });
  const autoKbChk = $("chk-auto-keyboard");
  if (autoKbChk) {
    autoKbChk.checked = state.autoKeyboard;
    autoKbChk.addEventListener("change", (e) => {
      state.autoKeyboard = Boolean(e.target.checked);
      localStorage.setItem(AUTO_KB_KEY, state.autoKeyboard ? "1" : "0");
    });
  }
  const gestureSel = $("select-gesture-fingers");
  if (gestureSel) {
    gestureSel.value = state.gestureFingers;
    gestureSel.addEventListener("change", (e) => {
      state.gestureFingers = e.target.value;
      localStorage.setItem(GESTURE_FINGERS_KEY, state.gestureFingers);
    });
  }
  $("btn-sync-trackpad").addEventListener("click", async () => {
    try {
      state.profile = await apiFetch("/api/trackpad-profile/refresh", { method: "POST" });
      state.naturalScroll = null;
      renderStatus();
      showHud("Đã đồng bộ Trackpad");
    } catch (err) {
      showHud(err?.message || "Lỗi đồng bộ Trackpad", { isError: true });
    }
  });

  for (const btn of document.querySelectorAll("[data-power]")) {
    btn.addEventListener("click", async () => {
      try {
        await apiFetch("/api/action/power", {
          method: "POST",
          body: JSON.stringify({ action: btn.dataset.power }),
        });
        showHud(btn.textContent);
      } catch (err) {
        showHud(err?.message || "Lỗi điều khiển nguồn", { isError: true });
      }
    });
  }
  $("btn-keep-awake").addEventListener("click", async () => {
    const action = state.keepAwake ? "keep_awake_off" : "keep_awake_on";
    try {
      const res = await apiFetch("/api/action/power", {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      state.keepAwake = Boolean(res.keep_awake);
      $("btn-keep-awake").textContent = `Giữ máy thức: ${state.keepAwake ? "Bật" : "Tắt"}`;
      $("btn-keep-awake").classList.toggle("primary", state.keepAwake);
    } catch (err) {
      showHud(err?.message || "Lỗi giữ máy thức", { isError: true });
    }
  });
  $("btn-mac-sleep").addEventListener("click", async () => {
    if (!confirm("Cho Mac ngủ ngay bây giờ?")) return;
    try {
      await apiFetch("/api/action/power", {
        method: "POST",
        body: JSON.stringify({ action: "sleep" }),
      });
      showHud("Đang cho Mac ngủ");
    } catch (err) {
      showHud(err?.message || "Lỗi cho Mac ngủ", { isError: true });
    }
  });

  $("btn-unlock-open").addEventListener("click", () => {
    $("input-unlock-pw").value = "";
    $("modal-unlock").classList.remove("hidden");
  });
  $("btn-unlock-cancel").addEventListener("click", () => {
    $("input-unlock-pw").value = "";
    $("modal-unlock").classList.add("hidden");
  });
  $("form-unlock").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = $("input-unlock-pw").value;
    $("input-unlock-pw").value = "";
    $("modal-unlock").classList.add("hidden");
    if (!pw) return;
    try {
      await apiFetch("/api/action/unlock", {
        method: "POST",
        body: JSON.stringify({ password: pw }),
      });
      showHud("Đã gửi lệnh mở khóa");
    } catch (err) {
      showHud(err?.message || "Mở khóa thất bại", { isError: true });
    }
  });

  for (const btn of document.querySelectorAll("[data-copy-shortcut]")) {
    btn.addEventListener("click", async () => {
      const kind = btn.dataset.copyShortcut;
      let text = "";
      if (kind === "lock") {
        text = `POST ${location.origin}/api/action/power\nAuthorization: Bearer ${state.token}\nBody JSON: {"action":"lock"}`;
      } else if (kind === "keep_awake") {
        text = `POST ${location.origin}/api/action/power\nAuthorization: Bearer ${state.token}\nBody JSON: {"action":"keep_awake_on"}`;
      } else {
        text = `GET ${location.origin}/api/status\nAuthorization: Bearer ${state.token}`;
      }
      try {
        await navigator.clipboard.writeText(text);
        showHud("Đã sao chép");
      } catch {
        showHud("Trình duyệt chặn sao chép", { isError: true });
      }
    });
  }
}

async function registerSW() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register("./sw.js");
    reg.addEventListener("updatefound", () => {
      const worker = reg.installing;
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
          $("banner-reload").classList.remove("hidden");
        }
      });
    });
  } catch {
    // ignore SW failure in unsupported contexts
  }
}

consumeFragmentToken();
wireUI();
registerSW();
restoreBackupToken().finally(() => {
  connectWS();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.token && !state.wsConnected) {
    state.reconnectDelay = 500;
    connectWS();
  }
});
window.addEventListener("online", () => {
  if (state.token && !state.wsConnected) {
    state.reconnectDelay = 500;
    connectWS();
  }
});
window.addEventListener("offline", () => {
  setConnStatus("offline", "Mất mạng");
});

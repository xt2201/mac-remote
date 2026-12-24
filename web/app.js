import { TrackpadGestureEngine } from "./gestures.js";
import { ScreenClient } from "./screen.js";

const PROTOCOL_VERSION = 1;
const TOKEN_KEY = "macremote_token";
const PINNED_KEY = "macremote_pinned_shortcuts";
const SENSITIVITY_KEY = "macremote_sensitivity";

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
  mods: new Set(),
  privacyDim: false,
  muteMac: false,
  dragLock: false,
  keepAwake: false,
  audioEnabled: false,
};

const $ = (id) => document.getElementById(id);

// Extract `#token=...` from QR fragment immediately and strip from URL bar.
function consumeFragmentToken() {
  if (!location.hash || !location.hash.includes("token=")) return;
  const params = new URLSearchParams(location.hash.slice(1));
  const tok = params.get("token");
  if (tok) {
    state.token = tok.trim();
    localStorage.setItem(TOKEN_KEY, state.token);
  }
  history.replaceState(null, "", location.pathname + location.search);
}

let hudTimer = null;
function showHud(text) {
  const el = $("gesture-hud");
  el.textContent = text;
  el.classList.add("show");
  if (hudTimer) clearTimeout(hudTimer);
  hudTimer = setTimeout(() => el.classList.remove("show"), 650);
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
    throw new Error("Unauthorized");
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`HTTP ${resp.status}: ${errText}`);
  }
  return resp.json();
}

function connectWS() {
  if (!state.token) {
    setConnStatus("offline", "Need token");
    openPairModal();
    return;
  }
  if (state.ws) {
    try {
      state.ws.close();
    } catch {
      // ignore
    }
    state.ws = null;
  }
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }

  setConnStatus("connecting", "Connecting…");
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  state.ws = ws;
  state.wsConnected = false;

  ws.onopen = () => {
    ws.send(JSON.stringify({ t: "auth", token: state.token, protocol: PROTOCOL_VERSION }));
  };

  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.t === "auth_ok") {
      state.wsConnected = true;
      state.reconnectDelay = 1000;
      if (msg.protocol && msg.protocol !== PROTOCOL_VERSION) {
        $("banner-reload").classList.remove("hidden");
      }
      setConnStatus("online", "Connected");
      refreshAll();
    } else if (msg.t === "cursor") {
      screenClient.applyCursorSync(msg);
    } else if (msg.t === "pong" && typeof msg.c === "number") {
      screenClient.metrics.moveRttMs = Math.max(0, Math.round(performance.now() - msg.c));
    } else if (msg.t === "error") {
      if (msg.code === "protocol_mismatch") {
        $("banner-reload").classList.remove("hidden");
      } else {
        showHud(msg.message || msg.code || "Error");
      }
    }
  };

  ws.onclose = (ev) => {
    state.wsConnected = false;
    if (ev.code === 1008) {
      setConnStatus("offline", "Auth rejected");
      openPairModal();
      return;
    }
    setConnStatus("offline", "Offline — retrying…");
    const delay = state.reconnectDelay;
    state.reconnectDelay = Math.min(8000, state.reconnectDelay * 1.6);
    state.reconnectTimer = setTimeout(connectWS, delay);
  };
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
  $("host-meta").textContent = [state.wsConnected ? "Online" : "Offline", batt].filter(Boolean).join(" · ");

  if (s.protocol && s.protocol !== PROTOCOL_VERSION) {
    $("banner-reload").classList.remove("hidden");
  }

  const missing = [];
  if (s.accessibility_granted === false) missing.push("Accessibility");
  if (s.screen_recording_granted === false) missing.push("Screen Recording");
  const permBanner = $("banner-perm");
  if (missing.length > 0) {
    permBanner.classList.remove("hidden");
    $("banner-perm-text").textContent = `Thiếu quyền macOS: ${missing.join(", ")}. Mở System Settings → Privacy & Security để bật.`;
  } else {
    permBanner.classList.add("hidden");
  }

  state.keepAwake = Boolean(s.keep_awake);
  $("btn-keep-awake").textContent = `Keep Awake: ${state.keepAwake ? "On" : "Off"}`;
  $("btn-keep-awake").classList.toggle("primary", state.keepAwake);

  // Feature flags from server (hide disabled features per spike decisions)
  const feat = s.features || {};
  $("btn-unlock-open").classList.toggle("hidden", !feat.unlock);
  $("btn-keep-quiet").classList.toggle("hidden", !feat.keep_quiet);
  $("btn-audio-toggle").classList.toggle("hidden", !feat.audio);
  const selectedDisp = state.displays.find((d) => String(d.id) === $("select-display").value) || state.displays[0];
  const canDim = Boolean(feat.privacy_dim && (selectedDisp ? selectedDisp.can_dim !== false : true));
  $("btn-privacy-dim").classList.toggle("hidden", !canDim);

  // Launchpad vs Apps label on macOS 26+
  if (state.profile?.launchpad_label) {
    $("btn-launchpad-chip").textContent = state.profile.launchpad_label;
  }

  // Natural scrolling default matches Mac unless overridden
  if (state.profile) {
    const chk = $("chk-natural-override");
    if (state.naturalScroll === null) {
      chk.checked = Boolean(state.profile.natural_scroll);
    }
  }

  $("wol-mac").textContent = s.mac_address || "Không tìm thấy";
  $("sc-url-power").textContent = `${location.origin}/api/action/power`;

  const rows = [
    ["Version", `v${s.version} (proto ${s.protocol})`],
    ["Battery", batt || "—"],
    ["Accessibility", s.accessibility_granted ? "Granted" : "Missing"],
    ["Screen Recording", s.screen_recording_granted ? "Granted" : "Missing"],
    ["Streaming Clients", String(s.streaming_clients ?? 0)],
    ["Natural Scroll", state.profile ? String(state.profile.natural_scroll) : "—"],
    ["Three-Finger Drag", state.profile ? String(state.profile.three_finger_drag) : "—"],
    ["Swipe Fingers", state.profile ? `${state.profile.gesture_finger_count} ngón` : "—"],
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
    <span class="pin-btn ${isPinned ? "pinned" : ""}" data-pin="${sc.id}" title="Pin">${isPinned ? "★" : "☆"}</span>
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
    } catch {
      showHud("Shortcut error");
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
  $("input-token").value = state.token || "";
  $("modal-pair").classList.remove("hidden");
}

function closePairModal() {
  $("modal-pair").classList.add("hidden");
}

// Initialize ScreenClient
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
  onStateChange: (active) => {
    $("btn-stream-toggle").classList.toggle("active", active);
    $("btn-stream-toggle").textContent = active ? "Stop" : "Stream";
  },
});

// Initialize TrackpadGestureEngine (route `move` via DataChannel / predicted cursor!)
const trackpad = new TrackpadGestureEngine($("trackpad"), {
  send: (payload) => {
    if (payload && payload.t === "move") {
      return screenClient.sendFastMove({ ...payload, c: Math.round(performance.now()) });
    }
    return sendWS(payload);
  },
  onHud: showHud,
  getProfile: () => state.profile,
  getSettings: () => ({
    sensitivity: state.sensitivity,
    naturalScroll: state.naturalScroll,
  }),
});

function wireUI() {
  // Tabs
  for (const tabBtn of document.querySelectorAll(".tab-btn")) {
    tabBtn.addEventListener("click", () => {
      const target = tabBtn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === tabBtn));
      document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${target}`));
    });
  }

  // Pairing modal
  $("btn-pair-open").addEventListener("click", openPairModal);
  $("btn-pair-cancel").addEventListener("click", closePairModal);
  $("form-pair").addEventListener("submit", (e) => {
    e.preventDefault();
    const val = $("input-token").value.trim();
    if (!val) return;
    state.token = val;
    localStorage.setItem(TOKEN_KEY, val);
    closePairModal();
    connectWS();
  });

  $("btn-logout-token").addEventListener("click", () => {
    state.token = "";
    localStorage.removeItem(TOKEN_KEY);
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

  // Stream controls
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

  $("btn-audio-toggle").addEventListener("click", () => {
    state.audioEnabled = !state.audioEnabled;
    $("btn-audio-toggle").classList.toggle("active", state.audioEnabled);
    screenClient.setAudio(state.audioEnabled);
  });

  $("btn-keep-quiet").addEventListener("click", async () => {
    state.muteMac = !state.muteMac;
    $("btn-keep-quiet").classList.toggle("active", state.muteMac);
    try {
      await apiFetch("/api/stream/options", {
        method: "POST",
        body: JSON.stringify({ mute_mac: state.muteMac }),
      });
      showHud(state.muteMac ? "Mac Muted" : "Mac Unmuted");
    } catch {
      state.muteMac = !state.muteMac;
      $("btn-keep-quiet").classList.toggle("active", state.muteMac);
    }
  });

  $("btn-privacy-dim").addEventListener("click", async () => {
    state.privacyDim = !state.privacyDim;
    $("btn-privacy-dim").classList.toggle("active", state.privacyDim);
    try {
      await apiFetch("/api/stream/options", {
        method: "POST",
        body: JSON.stringify({
          display_id: Number($("select-display").value) || 1,
          privacy_dim: state.privacyDim,
        }),
      });
      showHud(state.privacyDim ? "Privacy Dim On" : "Privacy Dim Off");
    } catch {
      state.privacyDim = !state.privacyDim;
      $("btn-privacy-dim").classList.toggle("active", state.privacyDim);
    }
  });

  // Fullscreen Screen-as-Trackpad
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
  $("ft-click-mode").addEventListener("click", () => {
    const next = !screenClient.screenAsTrackpad;
    screenClient.setScreenAsTrackpad(next);
    $("ft-click-mode").textContent = next ? "Trackpad" : "Direct";
  });

  // Quick gesture buttons
  $("quick-gestures").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-gesture]");
    if (!btn) return;
    const g = btn.dataset.gesture;
    sendWS({ t: "gesture", name: g });
    showHud(btn.textContent);
  });

  // Trackpad buttons
  $("btn-left-click").addEventListener("click", () => sendWS({ t: "click", btn: "left", count: 1 }));
  $("btn-right-click").addEventListener("click", () => sendWS({ t: "click", btn: "right", count: 1 }));
  $("btn-drag-lock").addEventListener("click", () => {
    state.dragLock = !state.dragLock;
    $("btn-drag-lock").classList.toggle("active", state.dragLock);
    trackpad.setDragLock(state.dragLock);
    showHud(state.dragLock ? "Drag Hold" : "Drop");
  });
  $("btn-dictation").addEventListener("click", () => {
    $("keyboard-drawer").classList.remove("hidden");
    $("kb-text-input").focus();
  });

  // Floating Keyboard Drawer
  $("btn-kb-toggle").addEventListener("click", () => $("keyboard-drawer").classList.toggle("hidden"));
  $("kb-close-btn").addEventListener("click", () => $("keyboard-drawer").classList.add("hidden"));

  const sendInputText = (enter) => {
    const input = $("kb-text-input");
    const val = input.value;
    if (!val && !enter) return;
    sendWS({ t: "text", value: val, enter });
    input.value = "";
  };
  $("kb-send-btn").addEventListener("click", () => sendInputText(false));
  $("kb-send-enter-btn").addEventListener("click", () => sendInputText(true));
  $("kb-text-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      sendInputText(true);
    }
  });

  const clearMods = () => {
    state.mods.clear();
    document.querySelectorAll("[data-mod]").forEach((b) => b.classList.remove("active"));
  };

  $("keyboard-drawer").addEventListener("click", (e) => {
    const modBtn = e.target.closest("[data-mod]");
    if (modBtn) {
      const m = modBtn.dataset.mod;
      if (state.mods.has(m)) state.mods.delete(m);
      else state.mods.add(m);
      modBtn.classList.toggle("active", state.mods.has(m));
      return;
    }
    const keyBtn = e.target.closest("[data-key]");
    if (keyBtn) {
      sendWS({ t: "key", key: keyBtn.dataset.key, mods: [...state.mods] });
      clearMods();
      return;
    }
    const comboBtn = e.target.closest("[data-combo]");
    if (comboBtn) {
      const [key, modStr] = comboBtn.dataset.combo.split(":");
      sendWS({ t: "key", key, mods: modStr.split(",").filter(Boolean) });
      clearMods();
    }
  });

  // Shortcuts refresh
  $("btn-refresh-shortcuts").addEventListener("click", refreshAll);

  // Trackpad settings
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
  $("btn-sync-trackpad").addEventListener("click", async () => {
    try {
      state.profile = await apiFetch("/api/trackpad-profile/refresh", { method: "POST" });
      state.naturalScroll = null;
      renderStatus();
      showHud("Đã đồng bộ Trackpad");
    } catch {
      showHud("Sync error");
    }
  });

  // Power actions
  for (const btn of document.querySelectorAll("[data-power]")) {
    btn.addEventListener("click", async () => {
      try {
        await apiFetch("/api/action/power", {
          method: "POST",
          body: JSON.stringify({ action: btn.dataset.power }),
        });
        showHud(btn.textContent);
      } catch {
        showHud("Power error");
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
      $("btn-keep-awake").textContent = `Keep Awake: ${state.keepAwake ? "On" : "Off"}`;
      $("btn-keep-awake").classList.toggle("primary", state.keepAwake);
    } catch {
      showHud("Power error");
    }
  });
  $("btn-mac-sleep").addEventListener("click", async () => {
    if (!confirm("Cho Mac ngủ ngay bây giờ?")) return;
    try {
      await apiFetch("/api/action/power", {
        method: "POST",
        body: JSON.stringify({ action: "sleep" }),
      });
      showHud("Sleeping Mac");
    } catch {
      showHud("Sleep error");
    }
  });

  // Unlock modal (Face ID / iCloud Keychain)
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
    } catch {
      showHud("Unlock failed");
    }
  });

  // Apple Shortcuts copy helpers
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
        showHud("Copied!");
      } catch {
        showHud("Copy blocked");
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
connectWS();

// Reconnect immediately when returning to the PWA on iPhone or network recovers.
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
  setConnStatus("offline", "Network offline");
});

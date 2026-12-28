/**
 * Reactive state store for MacRemote with safe persistence and authoritative
 * control-availability derivation. Pure vanilla ES module.
 */

const VALID_MODS = ["cmd", "ctrl", "opt", "shift"];

const PERSISTED_KEYS = {
  mode: { key: "mr_mode", type: "string", allowed: ["screen", "trackpad", "type"] },
  splitMode: { key: "mr_split", type: "string", allowed: ["balanced", "screen", "full"] },
  screenTouchMode: { key: "mr_screen_touch_mode", type: "string", allowed: ["direct", "trackpad"] },
  kbMode: { key: "mr_kb_mode", type: "string", allowed: ["compose", "live"] },
  naturalScroll: { key: "mr_natural_scroll", type: "bool" },
  autoKeyboard: { key: "mr_auto_keyboard", type: "bool" },
  sensitivity: { key: "mr_sensitivity", type: "number", min: 0.4, max: 4.0 },
  gestureFingers: { key: "mr_gesture_fingers", type: "string", allowed: ["auto", "3", "4"] },
  autoStream: { key: "mr_auto_stream", type: "bool" },
  pinnedShortcuts: { key: "mr_pinned_shortcuts", type: "string_array" },
  onboardingDone: { key: "mr_onboarding_done", type: "bool" },
  quality: { key: "mr_quality", type: "string" },
  transport: { key: "mr_transport", type: "string", allowed: ["auto", "webrtc", "jpeg"] },
  showMouseButtons: { key: "mr_show_mouse_buttons", type: "bool" },
  trackpadHintSeen: { key: "mr_trackpad_hint_seen", type: "bool" },
  theme: { key: "mr_theme", type: "string", allowed: ["dark", "light", "system"] },
  token: { key: "macremote_token", type: "string" },
};

const CONN_LABELS = {
  disconnected: "Chưa kết nối",
  connecting: "Đang kết nối…",
  online: "Đã kết nối",
  reconnecting: "Đang kết nối lại…",
  auth_required: "Cần ghép nối",
  protocol_mismatch: "Cần tải lại ứng dụng",
};

const STREAM_LABELS = {
  idle: "Đang chờ",
  connecting: "Đang mở luồng…",
  webrtc: "WebRTC H.264",
  jpeg: "Chế độ tương thích",
  reconnecting: "Đang nối lại…",
  error: "Lỗi luồng",
};

const OFFLINE_REASONS = {
  disconnected: "Chưa kết nối tới Mac",
  connecting: "Đang thiết lập kết nối tới Mac…",
  reconnecting: "Đang mất kết nối — đang thử lại…",
  auth_required: "Cần mã ghép nối hoặc token",
  protocol_mismatch: "Phiên bản ứng dụng không khớp — hãy tải lại",
};

function getStorage() {
  try {
    if (typeof localStorage !== "undefined" && localStorage) return localStorage;
  } catch {
    // ignore storage access errors
  }
  return null;
}

function readPersistedValue(spec) {
  const storage = getStorage();
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(spec.key);
    if (raw === null || raw === undefined) return undefined;
    if (spec.type === "bool") {
      return raw === "1" || raw === "true";
    }
    if (spec.type === "number") {
      const n = Number(raw);
      if (!Number.isFinite(n)) return undefined;
      if (spec.min != null && n < spec.min) return spec.min;
      if (spec.max != null && n > spec.max) return spec.max;
      return n;
    }
    if (spec.type === "string_array") {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return undefined;
      return parsed.filter((item) => typeof item === "string");
    }
    if (spec.allowed && !spec.allowed.includes(raw)) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

function writePersistedValue(spec, value) {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (value === null || value === undefined || (spec.key === "macremote_token" && value === "")) {
      storage.removeItem(spec.key);
      return;
    }
    if (spec.type === "bool") {
      storage.setItem(spec.key, value ? "1" : "0");
    } else if (spec.type === "number") {
      storage.setItem(spec.key, String(value));
    } else if (spec.type === "string_array") {
      storage.setItem(spec.key, JSON.stringify(Array.isArray(value) ? value : []));
    } else {
      storage.setItem(spec.key, String(value));
    }
  } catch {
    // ignore storage quota/privacy errors
  }
}

function normalizeMods(list) {
  if (!list) return [];
  const seen = new Set();
  for (const item of list) {
    if (VALID_MODS.includes(item)) seen.add(item);
  }
  return VALID_MODS.filter((m) => seen.has(m));
}

function arraysEqual(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function getDefaultState() {
  return {
    connState: "disconnected",
    streamState: "idle",
    mode: "screen",
    splitMode: "screen",
    screenTouchMode: "trackpad",
    activeTab: "control",
    settingsSection: "power",
    dragging: false,
    activeMods: [],
    lockedMods: [],
    privacyDim: false,
    muteMac: false,
    audioEnabled: false,
    audioUnavailableReason: "",
    secureInput: false,
    focusHintLocked: false,
    keyboardDraft: "",
    kbMode: "compose",
    screenLocked: false,
    unlockEnabled: false,
    battery: null,
    naturalScroll: true,
    autoKeyboard: true,
    sensitivity: 1.3,
    gestureFingers: "auto",
    autoStream: false,
    pinnedShortcuts: [],
    onboardingDone: false,
    quality: "auto",
    transport: "auto",
    theme: "system",
    displayId: null,
    displays: [],
    shortcuts: [],
    hostName: "MacRemote",
    statusData: null,
    trackpadProfile: null,
    token: "",
    cursorVisible: true,
    statsVisible: false,
    showMouseButtons: false,
    trackpadHintSeen: false,
    cmdFilter: "all",
    cmdEditMode: false,
  };
}

/**
 * Single authoritative derivation of what controls are currently usable.
 */
export function getControlAvailability(state = {}) {
  const connState = state.connState || "disconnected";
  const streamState = state.streamState || "idle";
  const canControl = connState === "online";
  const canStream = connState === "online";
  const canAudio = streamState === "webrtc";
  const canUnlock = Boolean(state.unlockEnabled && state.screenLocked && canControl);
  const features = state.statusData?.features;
  const canToggleDim = Boolean(canControl && (features ? features.privacy_dim !== false : true));
  const canToggleMute = Boolean(canControl && (features ? features.keep_quiet !== false : true));

  return {
    canControl,
    canStream,
    canAudio,
    canUnlock,
    canToggleDim,
    canToggleMute,
    connLabel: CONN_LABELS[connState] || CONN_LABELS.disconnected,
    offlineReason: canControl ? "" : OFFLINE_REASONS[connState] || OFFLINE_REASONS.disconnected,
    streamLabel: STREAM_LABELS[streamState] || STREAM_LABELS.idle,
  };
}

export function createStore(initial = {}) {
  let state = { ...getDefaultState(), ...initial };
  state.activeMods = normalizeMods(state.activeMods);
  state.lockedMods = normalizeMods(state.lockedMods);
  const listeners = new Set();

  function loadPersisted() {
    const patch = {};
    for (const [prop, spec] of Object.entries(PERSISTED_KEYS)) {
      const value = readPersistedValue(spec);
      if (value !== undefined) {
        patch[prop] = value;
      }
    }
    if (Object.keys(patch).length > 0) {
      state = { ...state, ...patch };
    }
    return { ...state };
  }

  function persist(keys) {
    const targetKeys = keys || Object.keys(PERSISTED_KEYS);
    for (const prop of targetKeys) {
      const spec = PERSISTED_KEYS[prop];
      if (!spec) continue;
      // Never persist passwords or drafts to localStorage
      if (prop === "keyboardDraft") continue;
      writePersistedValue(spec, state[prop]);
    }
  }

  function getState() {
    return state;
  }

  function setState(updater, { persistChanges = true } = {}) {
    const partial = typeof updater === "function" ? updater(state) : updater;
    if (!partial || typeof partial !== "object") return state;

    const prev = state;
    const next = { ...prev };
    const changed = [];

    for (const [key, rawVal] of Object.entries(partial)) {
      let val = rawVal;
      if (key === "activeMods" || key === "lockedMods") {
        val = normalizeMods(rawVal);
        if (arraysEqual(prev[key], val)) continue;
      } else if (key === "pinnedShortcuts") {
        val = Array.isArray(rawVal) ? rawVal.filter((s) => typeof s === "string") : [];
        if (arraysEqual(prev[key], val)) continue;
      } else if (Object.is(prev[key], val)) {
        continue;
      }
      next[key] = val;
      changed.push(key);
    }

    if (changed.length === 0) return state;
    state = next;

    if (persistChanges) {
      const toPersist = changed.filter((k) => k in PERSISTED_KEYS);
      if (toPersist.length > 0) persist(toPersist);
    }

    for (const listener of [...listeners]) {
      listener(state, prev, changed);
    }
    return state;
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function isModActive(mod) {
    return state.activeMods.includes(mod) || state.lockedMods.includes(mod);
  }

  function isModLocked(mod) {
    return state.lockedMods.includes(mod);
  }

  function getMods() {
    return normalizeMods([...state.activeMods, ...state.lockedMods]);
  }

  function toggleMod(mod, { force } = {}) {
    if (!VALID_MODS.includes(mod)) return getMods();
    const currentlyActive = isModActive(mod);
    const shouldEnable = force !== undefined ? Boolean(force) : !currentlyActive;
    if (shouldEnable) {
      setState({
        activeMods: normalizeMods([...state.activeMods, mod]),
      });
    } else {
      setState({
        activeMods: state.activeMods.filter((m) => m !== mod),
        lockedMods: state.lockedMods.filter((m) => m !== mod),
      });
    }
    return getMods();
  }

  function setModLocked(mod, locked) {
    if (!VALID_MODS.includes(mod)) return getMods();
    if (locked) {
      setState({
        activeMods: normalizeMods([...state.activeMods, mod]),
        lockedMods: normalizeMods([...state.lockedMods, mod]),
      });
    } else {
      setState({
        lockedMods: state.lockedMods.filter((m) => m !== mod),
        activeMods: state.activeMods.filter((m) => m !== mod),
      });
    }
    return getMods();
  }

  function consumeOneShotMods() {
    if (state.activeMods.length === 0) return getMods();
    const remaining = normalizeMods(state.lockedMods);
    setState({ activeMods: remaining });
    return remaining;
  }

  function resetMods() {
    if (state.activeMods.length === 0 && state.lockedMods.length === 0) return;
    setState({ activeMods: [], lockedMods: [] });
  }

  return {
    getState,
    setState,
    subscribe,
    resetMods,
    releaseAllMods: resetMods,
    toggleMod,
    lockMod: (mod) => setModLocked(mod, true),
    setModLocked,
    consumeOneShotMods,
    getMods,
    getModsArray: getMods,
    isModActive,
    isModLocked,
    persist,
    loadPersisted,
  };
}

export const store = createStore();
store.loadPersisted();

/**
 * Map battery percentage (0..100) to a vernier ruler needle position (4..96%).
 * Returns null when battery percentage is missing or non-finite.
 */
export function computeBatteryNeedlePct(percent) {
  if (percent === null || percent === undefined || percent === "") return null;
  const n = Number(percent);
  if (!Number.isFinite(n)) return null;
  return Math.max(4, Math.min(96, Math.round(n * 10) / 10));
}

/**
 * Map RTT latency in ms to a smooth logarithmic vernier position (10..92%).
 * Returns null when RTT has not been measured yet.
 */
export function computeLatencyNeedlePct(rttMs) {
  if (rttMs === null || rttMs === undefined || rttMs === "") return null;
  const n = Number(rttMs);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ratio = Math.min(1, Math.log1p(n / 18) / Math.log1p(220 / 18));
  return Math.min(92, Math.max(10, Math.round(10 + 82 * ratio)));
}

/**
 * Build smooth quadratic-curve SVG sparkline paths and highlighted node coords.
 */
export function buildSparklinePath(samples = [], width = 320, height = 42) {
  const clean = (Array.isArray(samples) ? samples : [])
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0);
  const w = Math.max(1, Number(width) || 320);
  const h = Math.max(1, Number(height) || 42);
  const padTop = 7;
  const padBot = 7;
  const usableH = Math.max(1, h - padTop - padBot);

  if (clean.length === 0) {
    const midY = Math.round((h / 2) * 10) / 10;
    return {
      linePath: `M0 ${midY} L${w} ${midY}`,
      areaPath: `M0 ${midY} L${w} ${midY} L${w} ${h} L0 ${h} Z`,
      points: [],
      highlights: [],
    };
  }

  if (clean.length === 1) {
    const y = Math.round((h / 2) * 10) / 10;
    const pt = { x: Math.round((w / 2) * 10) / 10, y, value: clean[0] };
    return {
      linePath: `M0 ${y} L${w} ${y}`,
      areaPath: `M0 ${y} L${w} ${y} L${w} ${h} L0 ${h} Z`,
      points: [pt],
      highlights: [pt],
    };
  }

  const minVal = Math.min(...clean);
  const maxVal = Math.max(...clean);
  const span = Math.max(10, maxVal - minVal);
  const points = clean.map((value, idx) => {
    const x = Math.round(((idx / (clean.length - 1)) * w) * 10) / 10;
    // Lower RTT renders higher (better stability)
    const norm = (value - minVal) / span;
    const y = Math.round((padTop + norm * usableH) * 10) / 10;
    return { x, y, value };
  });

  let linePath = `M${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const midX = Math.round(((prev.x + curr.x) / 2) * 10) / 10;
    const midY = Math.round(((prev.y + curr.y) / 2) * 10) / 10;
    linePath += ` Q${prev.x} ${prev.y} ${midX} ${midY}`;
  }
  const last = points[points.length - 1];
  linePath += ` T${last.x} ${last.y}`;
  const areaPath = `${linePath} L${w} ${h} L0 ${h} Z`;

  const highlights = [points[points.length - 1]];
  if (points.length >= 4) {
    let bestIdx = 0;
    for (let i = 1; i < points.length - 1; i++) {
      if (points[i].value < points[bestIdx].value) bestIdx = i;
    }
    highlights.unshift(points[bestIdx]);
  }
  if (points.length >= 8) {
    const midIdx = Math.floor(points.length / 2);
    if (!highlights.includes(points[midIdx])) highlights.splice(1, 0, points[midIdx]);
  }

  return { linePath, areaPath, points, highlights };
}

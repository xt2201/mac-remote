/** Pure reducer and authoritative control-availability derivation. */

import {
  CONN_LABELS,
  OFFLINE_REASONS,
  STREAM_LABELS,
  VALID_MODS,
  type ModKey,
} from "../core/protocol";
import type { AppAction, AppState, ControlAvailability } from "./types";

const RTT_HISTORY_MAX = 16;

export function normalizeMods(list: ReadonlyArray<string> | undefined | null): ModKey[] {
  if (!list || list.length === 0) return [];
  const seen = new Set<string>();
  for (const item of list) {
    if (VALID_MODS.includes(item as ModKey)) seen.add(item);
  }
  return VALID_MODS.filter((m) => seen.has(m));
}

export function getActiveMods(state: Pick<AppState, "activeMods" | "lockedMods">): ModKey[] {
  return normalizeMods([...state.activeMods, ...state.lockedMods]);
}

export function isModActive(
  state: Pick<AppState, "activeMods" | "lockedMods">,
  mod: ModKey,
): boolean {
  return state.activeMods.includes(mod) || state.lockedMods.includes(mod);
}

export function isModLocked(state: Pick<AppState, "lockedMods">, mod: ModKey): boolean {
  return state.lockedMods.includes(mod);
}

export function getDefaultState(): AppState {
  return {
    connState: "disconnected",
    streamState: "idle",
    mode: "screen",
    splitMode: "screen",
    screenTouchMode: "trackpad",
    kbTouchOverride: null,
    kbMode: "compose",
    dragging: false,
    activeMods: [],
    lockedMods: [],
    modBarOpen: false,
    privacyDim: false,
    muteMac: false,
    audioEnabled: false,
    audioUnavailableReason: "",
    secureInput: false,
    focusHintLocked: false,
    keyboardDraft: "",
    keyboardOpen: false,
    screenLocked: false,
    unlockEnabled: false,
    keepAwake: false,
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
    locale: "auto",
    onboardedV1: false,
    displayId: null,
    displays: [],
    shortcuts: [],
    shortcutsLoadState: "idle",
    shortcutsError: "",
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
    activeSheet: "none",
    displaySubpage: "main",
    macSubpage: "main",
    activeModal: "none",
    isFullscreen: false,
    dockHidden: false,
    protocolMismatchBanner: false,
    loggedOut: false,
    rttMs: null,
    rttHistory: [],
    hud: null,
  };
}

export function deriveAvailability(
  state: Pick<AppState, "connState" | "streamState" | "unlockEnabled" | "screenLocked" | "statusData">,
): ControlAvailability {
  const canControl = state.connState === "online";
  const canStream = state.connState === "online";
  const canAudio = state.streamState === "webrtc";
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
    connLabel: CONN_LABELS[state.connState],
    offlineReason: state.connState === "online" ? "" : OFFLINE_REASONS[state.connState],
    streamLabel: STREAM_LABELS[state.streamState],
  };
}

let hudCounter = 0;

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case "PATCH": {
      const next: AppState = { ...state, ...action.patch };
      if (action.patch.activeMods !== undefined) {
        next.activeMods = normalizeMods(action.patch.activeMods);
      }
      if (action.patch.lockedMods !== undefined) {
        next.lockedMods = normalizeMods(action.patch.lockedMods);
      }
      if (action.patch.pinnedShortcuts !== undefined) {
        next.pinnedShortcuts = action.patch.pinnedShortcuts.filter(
          (s): s is string => typeof s === "string",
        );
      }
      return next;
    }

    case "TOGGLE_MOD": {
      const active = isModActive(state, action.mod);
      const shouldEnable = action.force !== undefined ? action.force : !active;
      if (shouldEnable) {
        return {
          ...state,
          activeMods: normalizeMods([...state.activeMods, action.mod]),
        };
      }
      return {
        ...state,
        activeMods: state.activeMods.filter((m) => m !== action.mod),
        lockedMods: state.lockedMods.filter((m) => m !== action.mod),
      };
    }

    case "SET_MOD_LOCKED": {
      if (action.locked) {
        return {
          ...state,
          activeMods: normalizeMods([...state.activeMods, action.mod]),
          lockedMods: normalizeMods([...state.lockedMods, action.mod]),
        };
      }
      return {
        ...state,
        activeMods: state.activeMods.filter((m) => m !== action.mod),
        lockedMods: state.lockedMods.filter((m) => m !== action.mod),
      };
    }

    case "CONSUME_ONESHOT_MODS": {
      if (state.activeMods.length === 0) return state;
      const remaining = normalizeMods(state.lockedMods);
      if (
        remaining.length === state.activeMods.length &&
        remaining.every((m, i) => m === state.activeMods[i])
      ) {
        return state;
      }
      return { ...state, activeMods: remaining };
    }

    case "RESET_MODS": {
      if (state.activeMods.length === 0 && state.lockedMods.length === 0) return state;
      return { ...state, activeMods: [], lockedMods: [] };
    }

    case "TOGGLE_PIN_SHORTCUT": {
      const list = [...state.pinnedShortcuts];
      const idx = list.indexOf(action.id);
      if (idx >= 0) list.splice(idx, 1);
      else list.push(action.id);
      return { ...state, pinnedShortcuts: list };
    }

    case "REORDER_PINNED": {
      const list = [...state.pinnedShortcuts];
      const i = list.indexOf(action.id);
      const j = i + action.delta;
      if (i < 0 || j < 0 || j >= list.length) return state;
      const a = list[i]!;
      const b = list[j]!;
      list[i] = b;
      list[j] = a;
      return { ...state, pinnedShortcuts: list };
    }

    case "RECORD_RTT": {
      const rtt = Math.max(1, Math.round(action.rttMs));
      const history = [...state.rttHistory, rtt];
      if (history.length > RTT_HISTORY_MAX) history.shift();
      return { ...state, rttMs: rtt, rttHistory: history };
    }

    case "SHOW_HUD": {
      hudCounter += 1;
      return {
        ...state,
        hud: { text: action.text, isError: Boolean(action.isError), seq: hudCounter },
      };
    }

    case "CLEAR_HUD":
      return state.hud ? { ...state, hud: null } : state;

    case "OPEN_SHEET":
      return {
        ...state,
        activeSheet: action.sheet,
        ...(action.sheet === "display" ? { displaySubpage: "main" } : {}),
        ...(action.sheet === "mac" ? { macSubpage: "main" } : {}),
      };

    case "CLOSE_SHEETS":
      return state.activeSheet === "none" ? state : { ...state, activeSheet: "none" };

    case "OPEN_MODAL":
      return {
        ...state,
        activeModal: action.modal,
        activeSheet: action.modal === "pair" ? "none" : state.activeSheet,
      };

    case "CLOSE_MODAL":
      return state.activeModal === "none" ? state : { ...state, activeModal: "none" };

    case "LOGOUT":
      return {
        ...state,
        token: "",
        loggedOut: true,
        connState: "auth_required",
        streamState: "idle",
        dragging: false,
        activeMods: [],
        lockedMods: [],
        activeModal: "pair",
        activeSheet: "none",
      };
  }
}

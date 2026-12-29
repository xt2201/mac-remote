/** Strongly-typed global state, actions, and derived control availability. */

import type { LocalePref } from "../i18n";
import type {
  BatteryInfo,
  CmdFilter,
  ConnState,
  DisplayInfo,
  GestureFingerPref,
  KeyboardMode,
  ModKey,
  QualityPreset,
  ScreenTouchMode,
  ShortcutItem,
  SplitMode,
  StatusResponse,
  StreamState,
  ThemePref,
  TrackpadProfile,
  TransportPref,
  ViewMode,
} from "../core/protocol";

export interface ToastHudState {
  text: string;
  isError: boolean;
  seq: number;
}

export type ActiveSheet = "none" | "commands" | "display" | "mac";
export type DisplaySubpage = "main" | "advanced";
export type MacSubpage =
  | "main"
  | "trackpad"
  | "theme"
  | "advanced"
  | "automation"
  | "diagnostics";
export type ActiveModal = "none" | "pair" | "unlock" | "confirm-sleep" | "confirm-logout";
export type ShortcutsLoadState = "idle" | "loading" | "error" | "ready";

export interface AppState {
  connState: ConnState;
  streamState: StreamState;
  mode: ViewMode;
  splitMode: SplitMode;
  screenTouchMode: ScreenTouchMode;
  kbTouchOverride: ScreenTouchMode | null;
  kbMode: KeyboardMode;
  dragging: boolean;
  activeMods: ModKey[];
  lockedMods: ModKey[];
  modBarOpen: boolean;
  privacyDim: boolean;
  muteMac: boolean;
  audioEnabled: boolean;
  audioUnavailableReason: string;
  secureInput: boolean;
  focusHintLocked: boolean;
  keyboardDraft: string;
  keyboardOpen: boolean;
  screenLocked: boolean;
  unlockEnabled: boolean;
  keepAwake: boolean;
  battery: BatteryInfo | null;
  naturalScroll: boolean;
  autoKeyboard: boolean;
  sensitivity: number;
  gestureFingers: GestureFingerPref;
  autoStream: boolean;
  pinnedShortcuts: string[];
  onboardingDone: boolean;
  quality: QualityPreset;
  transport: TransportPref;
  theme: ThemePref;
  locale: LocalePref;
  onboardedV1: boolean;
  displayId: number | null;
  displays: DisplayInfo[];
  shortcuts: ShortcutItem[];
  shortcutsLoadState: ShortcutsLoadState;
  shortcutsError: string;
  hostName: string;
  statusData: StatusResponse | null;
  trackpadProfile: TrackpadProfile | null;
  token: string;
  cursorVisible: boolean;
  statsVisible: boolean;
  showMouseButtons: boolean;
  trackpadHintSeen: boolean;
  cmdFilter: CmdFilter;
  cmdEditMode: boolean;
  activeSheet: ActiveSheet;
  displaySubpage: DisplaySubpage;
  macSubpage: MacSubpage;
  activeModal: ActiveModal;
  isFullscreen: boolean;
  dockHidden: boolean;
  protocolMismatchBanner: boolean;
  loggedOut: boolean;
  rttMs: number | null;
  rttHistory: number[];
  hud: ToastHudState | null;
}

export interface ControlAvailability {
  canControl: boolean;
  canStream: boolean;
  canAudio: boolean;
  canUnlock: boolean;
  canToggleDim: boolean;
  canToggleMute: boolean;
  connLabel: string;
  offlineReason: string;
  streamLabel: string;
}

export type AppAction =
  | { type: "PATCH"; patch: Partial<AppState> }
  | { type: "TOGGLE_MOD"; mod: ModKey; force?: boolean }
  | { type: "SET_MOD_LOCKED"; mod: ModKey; locked: boolean }
  | { type: "CONSUME_ONESHOT_MODS" }
  | { type: "RESET_MODS" }
  | { type: "TOGGLE_PIN_SHORTCUT"; id: string }
  | { type: "REORDER_PINNED"; id: string; delta: -1 | 1 }
  | { type: "RECORD_RTT"; rttMs: number }
  | { type: "SHOW_HUD"; text: string; isError?: boolean }
  | { type: "CLEAR_HUD" }
  | { type: "OPEN_SHEET"; sheet: Exclude<ActiveSheet, "none"> }
  | { type: "CLOSE_SHEETS" }
  | { type: "OPEN_MODAL"; modal: Exclude<ActiveModal, "none"> }
  | { type: "CLOSE_MODAL" }
  | { type: "LOGOUT" };

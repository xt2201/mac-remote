/** Split React Contexts (State + Dispatch) with safe persistence and theme sync. */

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
} from "react";
import {
  PERSISTED_SPECS,
  readPersistedValue,
  writePersistedValue,
  type PersistedKey,
} from "../core/storage";
import { applyDocumentTheme } from "../core/theme";
import { appReducer, deriveAvailability, getDefaultState } from "./reducer";
import type { AppAction, AppState, ControlAvailability } from "./types";

const AppStateContext = createContext<AppState | null>(null);
const AppDispatchContext = createContext<Dispatch<AppAction> | null>(null);
const AppStateRefContext = createContext<MutableRefObject<AppState> | null>(null);

function loadInitialState(): AppState {
  const base = getDefaultState();
  const patch: Record<string, unknown> = {};
  for (const [prop, spec] of Object.entries(PERSISTED_SPECS)) {
    const val = readPersistedValue(spec);
    if (val !== undefined) patch[prop] = val;
  }
  const merged = { ...base, ...patch } as AppState;
  const hasFragToken =
    typeof location !== "undefined" && location.hash.includes("token=");
  if (!merged.token && !hasFragToken) {
    merged.connState = "auth_required";
    merged.activeModal = "pair";
  }
  return merged;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(appReducer, undefined, loadInitialState);
  const stateRef = useRef<AppState>(state);
  stateRef.current = state;

  const prevPersistedRef = useRef<Partial<Record<PersistedKey, unknown>>>({});

  // Persist only keys whose value actually changed (never drafts or passwords).
  useEffect(() => {
    const keys = Object.keys(PERSISTED_SPECS) as PersistedKey[];
    for (const key of keys) {
      const value = state[key];
      if (!Object.is(prevPersistedRef.current[key], value)) {
        prevPersistedRef.current[key] = value;
        writePersistedValue(PERSISTED_SPECS[key], value);
      }
    }
  }, [state]);

  // Apply light/dark/system theme and react to OS changes.
  useEffect(() => {
    applyDocumentTheme(state.theme);
    if (state.theme !== "system" || typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => applyDocumentTheme("system");
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [state.theme]);

  return (
    <AppStateContext.Provider value={state}>
      <AppDispatchContext.Provider value={dispatch}>
        <AppStateRefContext.Provider value={stateRef}>{children}</AppStateRefContext.Provider>
      </AppDispatchContext.Provider>
    </AppStateContext.Provider>
  );
}

export function useAppState(): AppState {
  const ctx = useContext(AppStateContext);
  if (!ctx) throw new Error("useAppState must be used within AppProvider");
  return ctx;
}

export function useAppDispatch(): Dispatch<AppAction> {
  const ctx = useContext(AppDispatchContext);
  if (!ctx) throw new Error("useAppDispatch must be used within AppProvider");
  return ctx;
}

export function useAppStateRef(): MutableRefObject<AppState> {
  const ctx = useContext(AppStateRefContext);
  if (!ctx) throw new Error("useAppStateRef must be used within AppProvider");
  return ctx;
}

export function useAvailability(): ControlAvailability {
  const state = useAppState();
  return useMemo(
    () => deriveAvailability(state),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.connState, state.streamState, state.unlockEnabled, state.screenLocked, state.statusData],
  );
}

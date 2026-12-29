import { useCallback, useEffect, useRef } from "react";
import { Dock } from "./components/layout/Dock";
import { SplitHandle } from "./components/layout/SplitHandle";
import { TopBar } from "./components/layout/TopBar";
import { KeyboardDrawer } from "./components/keyboard/KeyboardDrawer";
import { CommandsSheet } from "./components/sheets/CommandsSheet";
import { ConfirmDialogs } from "./components/sheets/ConfirmDialogs";
import { DisplaySheet } from "./components/sheets/DisplaySheet";
import { MacSheet } from "./components/sheets/MacSheet";
import { OnboardingOverlay } from "./components/sheets/OnboardingOverlay";
import { PairModal } from "./components/sheets/PairModal";
import { UnlockModal } from "./components/sheets/UnlockModal";
import { ScreenStage } from "./components/stage/ScreenStage";
import { TrackpadSurface } from "./components/stage/TrackpadSurface";
import { cn } from "./components/ui/cn";
import { ToastHud } from "./components/ui/ToastHud";
import type { ModKey } from "./core/protocol";
import { applyDocumentTheme } from "./core/theme";
import { resolveLocale } from "./i18n";
import { ServicesProvider, useServices } from "./services/ServicesContext";
import { useAppDispatch, useAppState, useAppStateRef } from "./state/AppContext";
import { isModActive, isModLocked } from "./state/reducer";

const MOD_DOUBLE_TAP_MS = 350;
const DOCK_AUTO_HIDE_MS = 3000;

function isLandscapeShell(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(
    document.body.classList.contains("is-fullscreen") ||
      (window.innerWidth > window.innerHeight &&
        !(window.innerWidth >= 900 && window.innerHeight >= 520)),
  );
}

function MacRemoteShell() {
  const state = useAppState();
  const stateRef = useAppStateRef();
  const dispatch = useAppDispatch();
  const {
    stream,
    registerReleaseModsHandler,
    registerTapClickHandler,
  } = useServices();

  const lastModTapRef = useRef<{ mod: ModKey | ""; at: number }>({ mod: "", at: 0 });
  const dockHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleModTap = useCallback(
    (mod: ModKey) => {
      const now = performance.now();
      const st = stateRef.current;
      const isDouble =
        lastModTapRef.current.mod === mod && now - lastModTapRef.current.at <= MOD_DOUBLE_TAP_MS;
      const locked = isModLocked(st, mod);
      const active = isModActive(st, mod);

      if (locked) {
        dispatch({ type: "SET_MOD_LOCKED", mod, locked: false });
        lastModTapRef.current = { mod: "", at: 0 };
      } else if (isDouble) {
        dispatch({ type: "SET_MOD_LOCKED", mod, locked: true });
        lastModTapRef.current = { mod: "", at: 0 };
      } else {
        dispatch({ type: "TOGGLE_MOD", mod, force: !active });
        lastModTapRef.current = { mod, at: now };
      }
    },
    [dispatch, stateRef],
  );

  const scheduleDockAutoHide = useCallback(() => {
    if (dockHideTimerRef.current !== null) {
      clearTimeout(dockHideTimerRef.current);
      dockHideTimerRef.current = null;
    }
    dispatch({ type: "PATCH", patch: { dockHidden: false } });
    if (!isLandscapeShell()) return;
    dockHideTimerRef.current = setTimeout(() => {
      const st = stateRef.current;
      if (st.activeSheet === "none" && st.activeModal === "none" && isLandscapeShell()) {
        dispatch({ type: "PATCH", patch: { dockHidden: true } });
      }
    }, DOCK_AUTO_HIDE_MS);
  }, [dispatch, stateRef]);

  const enterFullscreen = useCallback(() => {
    dispatch({ type: "CLOSE_SHEETS" });
    stream.setFullscreen(true);
    dispatch({ type: "PATCH", patch: { isFullscreen: true } });
    document.body.classList.add("is-fullscreen");
    scheduleDockAutoHide();
  }, [dispatch, scheduleDockAutoHide, stream]);

  const exitFullscreen = useCallback(() => {
    if (dockHideTimerRef.current !== null) {
      clearTimeout(dockHideTimerRef.current);
      dockHideTimerRef.current = null;
    }
    stream.setFullscreen(false);
    document.body.classList.remove("is-fullscreen");
    dispatch({ type: "PATCH", patch: { isFullscreen: false, dockHidden: false } });
  }, [dispatch, stream]);

  const handleToggleKeyboard = useCallback(() => {
    const nextOpen = !stateRef.current.keyboardOpen;
    dispatch({ type: "PATCH", patch: { keyboardOpen: nextOpen, kbTouchOverride: null } });
    if (nextOpen) stream.enterKeyboardZoom();
    else stream.exitKeyboardZoom();
  }, [dispatch, stateRef, stream]);

  const handleCloseKeyboard = useCallback(() => {
    dispatch({ type: "PATCH", patch: { keyboardOpen: false, kbTouchOverride: null } });
    stream.exitKeyboardZoom();
  }, [dispatch, stream]);

  const handleToggleTouchMode = useCallback(() => {
    const next = stateRef.current.screenTouchMode === "trackpad" ? "direct" : "trackpad";
    dispatch({ type: "PATCH", patch: { screenTouchMode: next } });
    dispatch({
      type: "SHOW_HUD",
      text: next === "trackpad" ? "Chạm trên ảnh: Di chuột" : "Chạm trên ảnh: Chạm thẳng",
    });
    scheduleDockAutoHide();
  }, [dispatch, scheduleDockAutoHide, stateRef]);

  // Apply theme & listen to system color scheme changes.
  useEffect(() => {
    applyDocumentTheme(state.theme);
    if (state.theme !== "system" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => applyDocumentTheme("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [state.theme]);

  // Keep <html lang> synced with active EN/VI preference.
  useEffect(() => {
    document.documentElement.lang = resolveLocale(state.locale);
  }, [state.locale]);

  // Register modifier release & auto-keyboard-on-tap handlers with ServicesProvider.
  useEffect(() => {
    const unsubRelease = registerReleaseModsHandler(() => {
      lastModTapRef.current = { mod: "", at: 0 };
      dispatch({ type: "RESET_MODS" });
    });
    const unsubTap = registerTapClickHandler((btn) => {
      if (btn !== "left" || !stateRef.current.autoKeyboard) return;
      if (!stream.cursorIsIBeam && !stateRef.current.focusHintLocked) return;
      if (stateRef.current.focusHintLocked) {
        dispatch({ type: "PATCH", patch: { secureInput: true } });
      }
      dispatch({ type: "PATCH", patch: { keyboardOpen: true } });
    });
    return () => {
      unsubRelease();
      unsubTap();
    };
  }, [dispatch, registerReleaseModsHandler, registerTapClickHandler, stateRef, stream]);

  // Release modifiers whenever tab hidden, connection lost, or view mode changes.
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) {
        lastModTapRef.current = { mod: "", at: 0 };
        dispatch({ type: "RESET_MODS" });
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [dispatch]);

  useEffect(() => {
    if (state.connState !== "online") {
      lastModTapRef.current = { mod: "", at: 0 };
      dispatch({ type: "RESET_MODS" });
    }
  }, [state.connState, dispatch]);

  // Prevent iOS Safari / standalone PWA from zooming outer page chrome.
  useEffect(() => {
    const prevent = (e: Event) => e.preventDefault();
    const events = ["gesturestart", "gesturechange", "gestureend"];
    for (const ev of events) {
      document.addEventListener(ev, prevent, { passive: false });
    }
    return () => {
      for (const ev of events) {
        document.removeEventListener(ev, prevent);
      }
    };
  }, []);

  // Register Service Worker & surface update banner on waiting worker.
  useEffect(() => {
    if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
    navigator.serviceWorker
      .register("./sw.js")
      .then((reg) => {
        if (reg.waiting) {
          dispatch({ type: "PATCH", patch: { protocolMismatchBanner: true } });
        }
        reg.addEventListener("updatefound", () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              dispatch({ type: "PATCH", patch: { protocolMismatchBanner: true } });
            }
          });
        });
      })
      .catch((err: unknown) => {
        console.warn("[sw] Register failed:", (err as Error)?.name ?? "unknown");
      });
  }, [dispatch]);

  // Cleanup fullscreen class and dock timer on unmount.
  useEffect(() => {
    return () => {
      if (dockHideTimerRef.current !== null) clearTimeout(dockHideTimerRef.current);
      document.body.classList.remove("is-fullscreen");
    };
  }, []);

  const offline = state.connState !== "online";

  return (
    <div
      id="app-shell"
      className={cn(
        "app-shell",
        offline && "is-offline",
        state.dockHidden && "dock-hidden",
      )}
    >
      <TopBar />

      <main
        id="view-control"
        className="control-main"
        data-split={state.splitMode}
        aria-label="Điều khiển Mac"
      >
        <ScreenStage />
        <SplitHandle />
        <TrackpadSurface onModTap={handleModTap} />
        <Dock
          onToggleKeyboard={handleToggleKeyboard}
          onExitFullscreen={exitFullscreen}
          onRevealDock={scheduleDockAutoHide}
          onToggleTouchMode={handleToggleTouchMode}
        />
      </main>

      <CommandsSheet />
      <DisplaySheet onEnterFullscreen={enterFullscreen} />
      <MacSheet />

      <KeyboardDrawer onModTap={handleModTap} onClose={handleCloseKeyboard} />

      <ToastHud />

      <PairModal />
      <UnlockModal />
      <OnboardingOverlay />
      <ConfirmDialogs />
    </div>
  );
}

export function App() {
  return (
    <ServicesProvider>
      <MacRemoteShell />
    </ServicesProvider>
  );
}

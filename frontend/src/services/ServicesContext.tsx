/**
 * React context that owns ConnectionClient, StreamController, and DictationService
 * lifecycles cleanly inside the component tree (zero module-level globals).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  ControlMessage,
  DisplayInfo,
  ServerMessage,
  ShortcutItem,
  StatusResponse,
  TrackpadProfile,
} from "../core/protocol";
import { backupTokenToCache, restoreTokenFromCache } from "../core/storage";
import { useAppDispatch, useAppState, useAppStateRef } from "../state/AppContext";
import { ConnectionClient } from "./ConnectionClient";
import { DictationService } from "./DictationService";
import { StreamController, type StreamMetrics } from "./StreamController";

export interface PlaceholderState {
  visible: boolean;
  text: string;
  showCta: boolean;
}

export interface ServicesApi {
  conn: ConnectionClient;
  stream: StreamController;
  dictation: DictationService;
  metrics: StreamMetrics;
  placeholder: PlaceholderState;
  badgeText: string;
  refreshAll: () => Promise<void>;
  sendControl: (payload: ControlMessage) => boolean;
  sendLatencyPing: () => void;
  setPrivacyDim: (desired: boolean) => Promise<void>;
  setMuteMac: (desired: boolean) => Promise<void>;
  submitPowerAction: (action: string, label?: string) => Promise<void>;
  triggerRipple: () => void;
  rippleSeq: number;
  registerFocusHintHandler: (fn: (msg: ServerMessage) => void) => () => void;
  registerReleaseModsHandler: (fn: () => void) => () => void;
  registerTapClickHandler: (fn: (btn: "left" | "right") => void) => () => void;
  notifyTapClick: (btn: "left" | "right") => void;
  syncDrag: (active: boolean) => void;
  pairWithToken: (token: string) => Promise<void>;
  performLogout: () => Promise<void>;
}

const ServicesContext = createContext<ServicesApi | null>(null);

function consumeFragmentToken(): string {
  if (typeof location === "undefined" || !location.hash.includes("token=")) return "";
  const tok = new URLSearchParams(location.hash.slice(1)).get("token")?.trim() ?? "";
  history.replaceState(null, "", location.pathname + location.search);
  return tok;
}

export function ServicesProvider({ children }: { children: ReactNode }) {
  const state = useAppState();
  const stateRef = useAppStateRef();
  const dispatch = useAppDispatch();

  const [metrics, setMetrics] = useState<StreamMetrics>({
    path: "?",
    tailscalePath: "",
    iceType: "",
    iceState: "new",
    dcState: "closed",
    lastReason: "",
    fps: 0,
    kbps: 0,
    res: "?",
    capFps: 0,
    encMs: 0,
    jitterMs: 0,
    dropped: 0,
    moveRttMs: 0,
    cgMs: 0,
    frameLagMs: 0,
    baseLagMs: null,
    driftMs: 0,
  });
  const [placeholder, setPlaceholder] = useState<PlaceholderState>({
    visible: true,
    text: "Nhấn Bắt đầu để xem màn hình Mac trực tiếp",
    showCta: true,
  });
  const [badgeText, setBadgeText] = useState("Đang chờ");
  const [rippleSeq, setRippleSeq] = useState(0);

  const focusHintHandlerRef = useRef<((msg: ServerMessage) => void) | null>(null);
  const releaseModsHandlerRef = useRef<(() => void) | null>(null);
  const tapClickHandlerRef = useRef<((btn: "left" | "right") => void) | null>(null);

  const servicesRef = useRef<{
    conn: ConnectionClient;
    stream: StreamController;
    dictation: DictationService;
  } | null>(null);

  const refreshAllRef = useRef<() => Promise<void>>(async () => {});

  if (!servicesRef.current) {
    const dictation = new DictationService();
    let streamRefLocal: StreamController | null = null;
    const conn = new ConnectionClient({
      getState: () => stateRef.current,
      dispatch,
      onMessage: (msg) => {
        if (msg.t === "auth_ok") {
          dispatch({ type: "PATCH", patch: { dragging: false } });
          streamRefLocal?.resetCursorSync();
          void refreshAllRef.current();
          conn.send({ t: "ping", c: Math.round(performance.now()) });
        } else if (msg.t === "cursor") {
          streamRefLocal?.applyCursorSync(msg);
        } else if (msg.t === "cursor_shape") {
          streamRefLocal?.applyCursorShape(msg);
        } else if (msg.t === "focus_hint") {
          focusHintHandlerRef.current?.(msg);
        } else if (msg.t === "pong" && typeof msg.c === "number") {
          const rtt = Math.max(1, Math.round(performance.now() - msg.c));
          dispatch({ type: "RECORD_RTT", rttMs: rtt });
          setMetrics((prev) => ({ ...prev, moveRttMs: rtt }));
        }
      },
      onReleaseAll: () => {
        dispatch({ type: "PATCH", patch: { dragging: false } });
        releaseModsHandlerRef.current?.();
      },
    });

    const stream = new StreamController({
      getState: () => stateRef.current,
      dispatch,
      sendControl: (payload) => conn.send(payload),
      onMetricsChange: (next) => setMetrics(next),
      onPlaceholderChange: (visible, text, showCta) => setPlaceholder({ visible, text, showCta }),
      onStatusBadge: (text) => setBadgeText(text),
      onReleaseDrag: () => {
        dispatch({ type: "PATCH", patch: { dragging: false } });
        conn.send({ t: "up", btn: "left" });
      },
    });
    streamRefLocal = stream;
    servicesRef.current = { conn, stream, dictation };
  }

  const { conn, stream, dictation } = servicesRef.current;

  const sendControl = useCallback((payload: ControlMessage) => conn.send(payload), [conn]);

  const sendLatencyPing = useCallback(() => {
    if (stateRef.current.connState === "online") {
      conn.send({ t: "ping", c: Math.round(performance.now()) });
    }
  }, [conn, stateRef]);

  const refreshAll = useCallback(async () => {
    if (!stateRef.current.token) return;
    dispatch({ type: "PATCH", patch: { shortcutsLoadState: "loading", shortcutsError: "" } });
    try {
      const [status, profile, displays, shortcuts] = await Promise.all([
        conn.apiFetch<StatusResponse>("/api/status"),
        conn.apiFetch<TrackpadProfile>("/api/trackpad-profile"),
        conn.apiFetch<{ displays?: DisplayInfo[] }>("/api/displays"),
        conn.apiFetch<{ shortcuts?: ShortcutItem[] }>("/api/shortcuts"),
      ]);
      const displayList = displays.displays ?? [];
      const curDisp = stateRef.current.displayId;
      const resolvedDisp =
        curDisp !== null && displayList.some((d) => d.id === curDisp)
          ? curDisp
          : (displayList[0]?.id ?? null);
      const selectedDispObj = displayList.find((d) => d.id === resolvedDisp);
      if (selectedDispObj) {
        stream.setDisplayDimensions(selectedDispObj.width, selectedDispObj.height);
      }

      dispatch({
        type: "PATCH",
        patch: {
          shortcutsLoadState: "ready",
          statusData: status,
          battery: status.battery ?? null,
          keepAwake: Boolean(status.keep_awake),
          screenLocked: Boolean(status.screen_locked),
          unlockEnabled: Boolean(status.features?.unlock),
          privacyDim: Boolean(status.privacy_dim_active),
          muteMac: Boolean(status.mute_mac_active),
          trackpadProfile: profile ?? null,
          displays: displayList,
          displayId: resolvedDisp,
          shortcuts: shortcuts.shortcuts ?? [],
          ...(status.hostname ? { hostName: status.hostname } : {}),
        },
      });
    } catch (err) {
      dispatch({
        type: "PATCH",
        patch: {
          shortcutsLoadState: "error",
          shortcutsError: (err as Error)?.message || "Không tải được dữ liệu từ Mac.",
        },
      });
    }
  }, [conn, dispatch, stateRef, stream]);

  refreshAllRef.current = refreshAll;

  const setPrivacyDim = useCallback(
    async (desired: boolean) => {
      try {
        const res = await conn.apiFetch<{ privacy_dim?: boolean }>("/api/stream/options", {
          method: "POST",
          body: JSON.stringify({
            display_id: stateRef.current.displayId ?? 1,
            privacy_dim: desired,
          }),
        });
        const actual = Boolean(res.privacy_dim);
        dispatch({ type: "PATCH", patch: { privacyDim: actual } });
        dispatch({
          type: "SHOW_HUD",
          text:
            desired && !actual
              ? "Màn hình này không hỗ trợ làm tối"
              : actual
                ? "Đã làm tối màn hình Mac"
                : "Đã khôi phục độ sáng",
          isError: desired && !actual,
        });
      } catch (err) {
        dispatch({
          type: "SHOW_HUD",
          text: (err as Error)?.message || "Không đổi được độ sáng màn hình",
          isError: true,
        });
      }
    },
    [conn, dispatch, stateRef],
  );

  const setMuteMac = useCallback(
    async (desired: boolean) => {
      try {
        const res = await conn.apiFetch<{ mute_mac?: boolean }>("/api/stream/options", {
          method: "POST",
          body: JSON.stringify({ mute_mac: desired }),
        });
        const actual = Boolean(res.mute_mac);
        dispatch({ type: "PATCH", patch: { muteMac: actual } });
        dispatch({ type: "SHOW_HUD", text: actual ? "Đã tắt tiếng Mac" : "Đã mở lại tiếng Mac" });
      } catch (err) {
        dispatch({
          type: "SHOW_HUD",
          text: (err as Error)?.message || "Không đổi được trạng thái âm thanh",
          isError: true,
        });
      }
    },
    [conn, dispatch],
  );

  const submitPowerAction = useCallback(
    async (action: string, label?: string) => {
      try {
        const res = await conn.apiFetch<{ keep_awake?: boolean }>("/api/action/power", {
          method: "POST",
          body: JSON.stringify({ action }),
        });
        if (action === "keep_awake_on" || action === "keep_awake_off") {
          const awake = Boolean(res.keep_awake);
          dispatch({ type: "PATCH", patch: { keepAwake: awake } });
          dispatch({ type: "SHOW_HUD", text: awake ? "Đang giữ máy thức" : "Đã tắt giữ máy thức" });
        } else {
          dispatch({ type: "SHOW_HUD", text: label || "Đã gửi lệnh" });
        }
      } catch (err) {
        dispatch({
          type: "SHOW_HUD",
          text: (err as Error)?.message || "Lỗi điều khiển nguồn",
          isError: true,
        });
      }
    },
    [conn, dispatch],
  );

  const triggerRipple = useCallback(() => {
    setRippleSeq((s) => s + 1);
  }, []);

  const syncDrag = useCallback(
    (active: boolean) => {
      dispatch({ type: "PATCH", patch: { dragging: active } });
    },
    [dispatch],
  );

  const pairWithToken = useCallback(
    async (token: string) => {
      const clean = token.trim();
      if (!clean) return;
      await backupTokenToCache(clean);
      stateRef.current = { ...stateRef.current, token: clean, loggedOut: false, onboardingDone: true };
      dispatch({
        type: "PATCH",
        patch: { token: clean, loggedOut: false, onboardingDone: true },
      });
      dispatch({ type: "CLOSE_MODAL" });
      conn.connectWS();
    },
    [conn, dispatch, stateRef],
  );

  const performLogout = useCallback(async () => {
    stream.stop({ userInitiated: false });
    await backupTokenToCache("");
    conn.clearTokenAndStop();
  }, [conn, stream]);

  const registerFocusHintHandler = useCallback((fn: (msg: ServerMessage) => void) => {
    focusHintHandlerRef.current = fn;
    return () => {
      if (focusHintHandlerRef.current === fn) focusHintHandlerRef.current = null;
    };
  }, []);

  const registerReleaseModsHandler = useCallback((fn: () => void) => {
    releaseModsHandlerRef.current = fn;
    return () => {
      if (releaseModsHandlerRef.current === fn) releaseModsHandlerRef.current = null;
    };
  }, []);

  const registerTapClickHandler = useCallback((fn: (btn: "left" | "right") => void) => {
    tapClickHandlerRef.current = fn;
    return () => {
      if (tapClickHandlerRef.current === fn) tapClickHandlerRef.current = null;
    };
  }, []);

  const notifyTapClick = useCallback(
    (btn: "left" | "right") => {
      triggerRipple();
      tapClickHandlerRef.current?.(btn);
    },
    [triggerRipple],
  );

  // Sync live stream options when quality/cursor/display change while streaming.
  useEffect(() => {
    if (stream.active) {
      void stream.pushOptions();
    }
  }, [state.quality, state.cursorVisible, state.displayId, stream]);

  // Initial bootstrap: consume #token= fragment or restore CacheStorage backup, then connect WS.
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      const frag = consumeFragmentToken();
      if (frag) {
        await backupTokenToCache(frag);
        if (cancelled) return;
        stateRef.current = { ...stateRef.current, token: frag, onboardingDone: true, loggedOut: false };
        dispatch({ type: "PATCH", patch: { token: frag, onboardingDone: true, loggedOut: false } });
        conn.connectWS();
        return;
      }
      if (!stateRef.current.token) {
        const restored = await restoreTokenFromCache();
        if (cancelled) return;
        if (restored) {
          stateRef.current = { ...stateRef.current, token: restored, activeModal: "none" };
          dispatch({ type: "PATCH", patch: { token: restored, activeModal: "none" } });
        }
      }
      conn.connectWS();
    };
    void init();

    return () => {
      cancelled = true;
      dictation.stop();
      stream.destroy();
      conn.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll RTT every 4s only while Mac sheet is open and online.
  useEffect(() => {
    if (state.activeSheet !== "mac" || state.connState !== "online") return;
    sendLatencyPing();
    const id = setInterval(sendLatencyPing, 4000);
    return () => clearInterval(id);
  }, [state.activeSheet, state.connState, sendLatencyPing]);

  const value = useMemo<ServicesApi>(
    () => ({
      conn,
      stream,
      dictation,
      metrics,
      placeholder,
      badgeText,
      refreshAll,
      sendControl,
      sendLatencyPing,
      setPrivacyDim,
      setMuteMac,
      submitPowerAction,
      triggerRipple,
      rippleSeq,
      registerFocusHintHandler,
      registerReleaseModsHandler,
      registerTapClickHandler,
      notifyTapClick,
      syncDrag,
      pairWithToken,
      performLogout,
    }),
    [
      conn,
      stream,
      dictation,
      metrics,
      placeholder,
      badgeText,
      refreshAll,
      sendControl,
      sendLatencyPing,
      setPrivacyDim,
      setMuteMac,
      submitPowerAction,
      triggerRipple,
      rippleSeq,
      registerFocusHintHandler,
      registerReleaseModsHandler,
      registerTapClickHandler,
      notifyTapClick,
      syncDrag,
      pairWithToken,
      performLogout,
    ],
  );

  return <ServicesContext.Provider value={value}>{children}</ServicesContext.Provider>;
}

export function useServices(): ServicesApi {
  const ctx = useContext(ServicesContext);
  if (!ctx) throw new Error("useServices must be used within ServicesProvider");
  return ctx;
}

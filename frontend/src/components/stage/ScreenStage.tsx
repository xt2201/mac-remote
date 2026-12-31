import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, LockOpen, Play, Pointer } from "lucide-react";
import { useI18n } from "../../i18n";
import { GestureEngine } from "../../services/GestureEngine";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState, useAppStateRef } from "../../state/AppContext";
import { getActiveMods } from "../../state/reducer";
import { cn } from "../ui/cn";

export function ScreenStage() {
  const state = useAppState();
  const stateRef = useAppStateRef();
  const dispatch = useAppDispatch();
  const { stream, metrics, placeholder, sendControl, notifyTapClick, rippleSeq } = useServices();
  const { t } = useI18n();

  const stageRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const jpegRef = useRef<HTMLImageElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const cursorImgRef = useRef<HTMLImageElement>(null);
  const cursorSvgRef = useRef<SVGSVGElement>(null);
  const zoomBtnRef = useRef<HTMLButtonElement>(null);
  const zoomWrapRef = useRef<HTMLDivElement>(null);
  const rippleRef = useRef<HTMLDivElement>(null);
  const hudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [hudFaded, setHudFaded] = useState(false);

  const isOverlayHudMode = () => {
    if (typeof window === "undefined") return false;
    return (
      document.body.classList.contains("is-fullscreen") ||
      (window.innerWidth > window.innerHeight &&
        (window.innerWidth < 900 || window.innerHeight < 520))
    );
  };

  const revealHud = () => {
    setHudFaded(false);
    if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
    if (!isOverlayHudMode() || zoomMenuOpen) return;
    hudTimerRef.current = setTimeout(() => {
      if (isOverlayHudMode() && !zoomMenuOpen) {
        setHudFaded(true);
      }
    }, 2500);
  };

  useEffect(() => {
    const syncOverlayMode = () => {
      if (!isOverlayHudMode()) {
        if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
        setHudFaded(false);
        return;
      }
      if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
      if (zoomMenuOpen) {
        setHudFaded(false);
        return;
      }
      hudTimerRef.current = setTimeout(() => {
        if (isOverlayHudMode()) setHudFaded(true);
      }, 2500);
    };
    syncOverlayMode();
    window.addEventListener("resize", syncOverlayMode);
    const mo = new MutationObserver(syncOverlayMode);
    mo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => {
      if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
      window.removeEventListener("resize", syncOverlayMode);
      mo.disconnect();
    };
  }, [zoomMenuOpen]);

  // Close zoom menu on outside tap or Escape key.
  useEffect(() => {
    if (!zoomMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (zoomWrapRef.current && !zoomWrapRef.current.contains(e.target as Node)) {
        setZoomMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoomMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [zoomMenuOpen]);

  // Bind DOM refs into StreamController and attach screen GestureEngine once.
  useEffect(() => {
    stream.bindDom({
      stage: stageRef.current,
      viewport: viewportRef.current,
      video: videoRef.current,
      jpeg: jpegRef.current,
      cursor: cursorRef.current,
      cursorImg: cursorImgRef.current,
      cursorSvg: cursorSvgRef.current,
      zoomBtn: zoomBtnRef.current,
    });

    const engine = new GestureEngine({
      element: stageRef.current,
      surface: "screen",
      send: (payload) => {
        if (!stream.active) return false;
        if (payload.t === "move" || payload.t === "scroll") {
          return stream.sendFastMove({ ...payload, c: Math.round(performance.now()) }, { reliable: Boolean(payload._reliable) });
        }
        if (payload.t === "move_abs") {
          return stream.sendFastMove(payload);
        }
        if (payload.t === "click" || payload.t === "gesture" || payload.t === "key") {
          stream.noteInteraction();
        }
        return sendControl(payload);
      },
      onHud: (text, opts) => dispatch({ type: "SHOW_HUD", text, isError: opts?.isError }),
      onTapClick: (btn) => notifyTapClick(btn),
      getScreenBox: () => stream.getScreenBox(),
      getZoomState: () => stream.getZoomState(),
      getTouchMode: () => {
        const st = stateRef.current;
        return st.keyboardOpen && stream.active
          ? (st.kbTouchOverride ?? "direct")
          : st.screenTouchMode;
      },
      getConnected: () => stateRef.current.connState === "online",
      getDragging: () => stateRef.current.dragging,
      setDragging: (active) => dispatch({ type: "PATCH", patch: { dragging: active } }),
      getMods: () => getActiveMods(stateRef.current),
      consumeMods: () => dispatch({ type: "CONSUME_ONESHOT_MODS" }),
      getProfile: () => stateRef.current.trackpadProfile,
      getSettings: () => ({
        sensitivity: stateRef.current.sensitivity,
        naturalScroll: stateRef.current.naturalScroll,
        gestureFingers: stateRef.current.gestureFingers,
      }),
      onZoomChange: (p) => stream.applyPinch(p),
      onZoomEnd: () => stream.endPinch(),
      onZoomToggle: (mid) => stream.toggleQuickZoom(mid),
      onPanChange: ({ dx, dy }) => stream.panBy(dx, dy),
    });

    return () => engine.destroy();
  }, [stream, sendControl, dispatch, stateRef, notifyTapClick]);

  // Trigger click ripple animation cleanly without hacks.
  useEffect(() => {
    if (rippleSeq === 0 || !rippleRef.current || !viewportRef.current || !stream.active) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const el = rippleRef.current;
    el.style.setProperty("--rx", `${(stream.cursorNx * rect.width).toFixed(1)}px`);
    el.style.setProperty("--ry", `${(stream.cursorNy * rect.height).toFixed(1)}px`);
    el.classList.remove("show");
    void el.offsetWidth;
    el.classList.add("show");
  }, [rippleSeq, stream]);

  const live = state.streamState === "webrtc" || state.streamState === "jpeg";
  const rtt = state.rttMs ?? metrics.moveRttMs;
  const qualityWarn = state.streamState === "jpeg" || (rtt !== null && rtt >= 60);
  const qualityBad = state.connState === "reconnecting" || (rtt !== null && rtt >= 150);
  const pillText =
    state.connState === "reconnecting"
      ? t("streamReconnecting")
      : state.streamState === "jpeg"
        ? t("streamCompat")
        : rtt && rtt > 0
          ? `${rtt} ms`
          : t("streamLive");

  const showRetry =
    stream.active &&
    ((state.streamState === "jpeg" && state.transport !== "jpeg") || state.streamState === "error");

  const effectiveTouchMode =
    state.keyboardOpen && stream.active
      ? (state.kbTouchOverride ?? "direct")
      : state.screenTouchMode;
  const isDirect = effectiveTouchMode !== "trackpad";

  const statusData = state.statusData;
  const missingPerms = [
    statusData?.accessibility_granted === false ? t("permAccessibility") : null,
    statusData?.screen_recording_granted === false ? t("permScreenRecording") : null,
  ].filter(Boolean) as string[];

  const drift = metrics.baseLagMs !== null ? `${metrics.driftMs >= 0 ? "+" : ""}${metrics.driftMs}ms` : "—";
  const statsText = [
    `${state.streamState === "webrtc" ? t("statsWebrtc", { dc: metrics.dcState }) : state.streamState === "jpeg" ? t("statsCompat") : t("statsConnecting", { ice: metrics.iceState })} | ${metrics.path}`,
    `${metrics.res} ${metrics.fps}fps ${metrics.kbps}kbps ${t("statsDropped")}:${metrics.dropped}`,
    `enc:${metrics.encMs}ms jit:${metrics.jitterMs}ms lag:${metrics.frameLagMs}ms drift:${drift}`,
    `RTT:${metrics.moveRttMs}ms CG:${metrics.cgMs}ms`,
    metrics.lastReason ? `trace:${metrics.lastReason}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <section
      id="screen-stage"
      ref={stageRef}
      className="control-stage"
      data-stream-live={String(live)}
      data-reconnecting={String(live && state.connState === "reconnecting")}
      aria-label={t("screenAria")}
      onPointerDown={revealHud}
    >
      <div
        id="screen-hud-top"
        className={cn("stage-hud-bar", hudFaded && "is-hud-faded")}
      >
        <div className="pointer-events-auto flex items-center gap-1">
          <button
            id="stream-badge"
            className={cn(
              "hud-pill-btn",
              qualityBad && "is-bad",
              !live && state.connState !== "reconnecting" && "hidden",
            )}
            type="button"
            aria-label={t("hudQualityAria")}
            onClick={() => {
              revealHud();
              dispatch({ type: "OPEN_SHEET", sheet: "display" });
            }}
          >
            <span className="hud-pill-face">
              <span
                id="stream-quality-dot"
                className={cn("quality-dot", qualityBad ? "bad" : qualityWarn && "warn")}
                aria-hidden="true"
              />
              <span id="stream-badge-text">{pillText}</span>
              <ChevronRight size={12} strokeWidth={1.9} className="opacity-70" aria-hidden="true" />
            </span>
          </button>

          <button
            id="btn-retry-webrtc"
            className={cn("hud-pill-btn primary", !showRetry && "hidden")}
            type="button"
            onClick={() => {
              revealHud();
              stream.retryWebRTC();
            }}
          >
            <span className="hud-pill-face">{t("hudRetryHigh")}</span>
          </button>
        </div>

        <div className="pointer-events-auto flex items-center gap-1">
          <button
            id="btn-hud-touch-mode"
            className={cn("hud-pill-btn", state.dragging && "is-dragging")}
            type="button"
            aria-label={
              state.dragging
                ? t("hudDragReleaseAria")
                : t("hudTouchSwitchAria", { mode: isDirect ? t("touchDirect") : t("touchTrackpad") })
            }
            onClick={() => {
              revealHud();
              if (state.dragging) {
                sendControl({ t: "up", btn: "left" });
                dispatch({ type: "PATCH", patch: { dragging: false } });
                dispatch({ type: "SHOW_HUD", text: t("mouseReleased") });
                return;
              }
              const nextMode = isDirect ? "trackpad" : "direct";
              if (state.keyboardOpen && stream.active) {
                dispatch({ type: "PATCH", patch: { kbTouchOverride: nextMode } });
              } else {
                dispatch({ type: "PATCH", patch: { screenTouchMode: nextMode } });
              }
            }}
          >
            <span className="hud-pill-face">
              <Pointer size={13} strokeWidth={1.65} aria-hidden="true" />
              <span id="hud-touch-label">{state.dragging ? t("dragStop") : isDirect ? t("touchDirect") : t("touchTrackpad")}</span>
            </span>
          </button>

          <div ref={zoomWrapRef} className="relative inline-flex items-center">
            <button
              id="btn-zoom-reset"
              ref={zoomBtnRef}
              className="hud-pill-btn hidden"
              type="button"
              aria-label={t("hudZoomResetAria")}
              aria-expanded={zoomMenuOpen}
              onClick={() => {
                revealHud();
                setZoomMenuOpen((prev) => !prev);
              }}
            >
              <span className="hud-pill-face">
                <span data-zoom-label>1x</span>
                <ChevronDown size={12} strokeWidth={1.9} aria-hidden="true" />
              </span>
            </button>
            <div
              id="zoom-menu"
              className={cn(
                "absolute top-[calc(100%+4px)] right-0 z-15 flex gap-1 rounded-full border border-[var(--glass-hud-border)] bg-[var(--glass-hud)] p-1 backdrop-blur-lg",
                !zoomMenuOpen && "hidden",
              )}
              role="menu"
              aria-label={t("hudZoomMenuAria")}
            >
              {[1, 2, 3].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="stage-action-pill"
                  role="menuitem"
                  data-zoom-preset={preset}
                  onClick={() => {
                    revealHud();
                    setZoomMenuOpen(false);
                    if (preset === 1) stream.resetZoom();
                    else stream.setZoomPreset(preset);
                  }}
                >
                  {preset}x
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div
        id="screen-viewport"
        ref={viewportRef}
        className="relative flex min-h-0 flex-1 w-full origin-top-left items-center justify-center overflow-hidden will-change-transform"
      >
        <video
          id="screen-video"
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="pointer-events-none hidden h-full w-full object-contain"
        />
        <img
          id="screen-jpeg"
          ref={jpegRef}
          alt={t("screenAria")}
          className="pointer-events-none hidden h-full w-full object-contain"
        />
        <div id="click-ripple" ref={rippleRef} className="click-ripple" aria-hidden="true" />
        <div
          id="local-cursor"
          ref={cursorRef}
          className={cn(
            "pointer-events-none absolute top-0 left-0 z-[4] origin-top-left will-change-transform",
            (!state.cursorVisible || !live) && "hidden",
          )}
          aria-hidden="true"
        >
          <img id="local-cursor-img" ref={cursorImgRef} className="hidden select-none" alt="" draggable={false} />
          <svg id="local-cursor-svg" ref={cursorSvgRef} viewBox="0 0 24 24" width="18" height="18">
            <path
              d="M1 1 L1 19 L6 14 L9.5 21 L12 19.8 L8.6 12.9 L15 12.5 Z"
              strokeWidth="1.8"
              strokeLinejoin="round"
              fill="var(--stage-cursor-fill)"
              stroke="var(--stage-cursor-stroke)"
            />
          </svg>
        </div>

        <div
          id="screen-placeholder"
          className={cn(
            "absolute inset-0 z-[5] flex flex-col items-center justify-center gap-3 bg-stage p-4 text-center text-stage-foreground",
            !placeholder.visible && "hidden",
          )}
        >
          <div
            id="cta-ring-wrap"
            className={cn("cta-ring-wrap", state.streamState === "connecting" && "is-connecting")}
          >
            <span className="cta-ring outer" aria-hidden="true" />
            <span className="cta-ring mid" aria-hidden="true" />
            <span className="cta-ring inner" aria-hidden="true" />
            <button
              id="btn-stream-cta"
              className={cn("cta-circle-btn", !placeholder.showCta && "hidden")}
              type="button"
              aria-label={t("displayStartStream")}
              onClick={() => void stream.start({ userInitiated: true })}
            >
              <Play size={24} strokeWidth={1.55} aria-hidden="true" />
              <span>{t("displayStartStream")}</span>
            </button>
          </div>
          <p id="screen-placeholder-text" className="m-0 max-w-[260px] text-[0.6875rem] text-[var(--stat-dark-muted)]">
            {placeholder.text}
          </p>
        </div>

        <div
          id="perm-overlay"
          className={cn(
            "absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-stage p-4 text-center text-stage-foreground",
            missingPerms.length === 0 && "hidden",
          )}
          role="alert"
        >
          <AlertTriangle size={32} strokeWidth={1.55} aria-hidden="true" />
          <h2 className="m-0 text-[1.0625rem]">{t("permTitle")}</h2>
          <p id="banner-perm-text" className="m-0 max-w-[300px] text-[0.8125rem] text-[var(--stat-dark-muted)]">
            {missingPerms.length > 0 ? t("permBody", { perms: missingPerms.join(", ") }) : ""}
          </p>
        </div>

        <button
          id="btn-stage-unlock"
          className={cn(
            "absolute bottom-3 left-1/2 z-[9] inline-flex min-h-[44px] -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--glass-hud-border)] bg-[var(--glass-hud)] px-4 text-[0.8125rem] font-semibold whitespace-nowrap text-stage-foreground shadow-[0_6px_20px_var(--shadow-edge)] backdrop-blur-xl",
            !(state.unlockEnabled && state.screenLocked) && "hidden",
          )}
          type="button"
          aria-label={t("unlockMacBtn")}
          onClick={() => dispatch({ type: "OPEN_MODAL", modal: "unlock" })}
        >
          <LockOpen size={16} strokeWidth={1.55} aria-hidden="true" />
          <span>{t("unlockMacBtn")}</span>
        </button>

        <pre
          id="stats-overlay"
          className={cn(
            "pointer-events-none absolute bottom-2 left-2 z-[7] m-0 max-w-[calc(100%-16px)] rounded-md border border-[var(--glass-hud-border)] bg-[var(--glass-hud)] px-2.5 py-1.5 font-mono text-[0.6875rem] leading-tight whitespace-pre-wrap text-success",
            (!state.statsVisible || !live) && "hidden",
          )}
        >
          {statsText}
        </pre>
      </div>
    </section>
  );
}

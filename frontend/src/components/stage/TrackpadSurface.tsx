import { useEffect, useRef } from "react";
import { Sparkles } from "lucide-react";
import type { ModKey } from "../../core/protocol";
import { useI18n } from "../../i18n";
import { GestureEngine } from "../../services/GestureEngine";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState, useAppStateRef } from "../../state/AppContext";
import { getActiveMods, isModActive, isModLocked } from "../../state/reducer";
import { cn } from "../ui/cn";

const MOD_BUTTONS: ReadonlyArray<{ mod: ModKey; symbol: string; label: string }> = [
  { mod: "cmd", symbol: "⌘", label: "Command" },
  { mod: "opt", symbol: "⌥", label: "Option" },
  { mod: "ctrl", symbol: "⌃", label: "Control" },
  { mod: "shift", symbol: "⇧", label: "Shift" },
];

export interface TrackpadSurfaceProps {
  onModTap: (mod: ModKey) => void;
}

export function TrackpadSurface({ onModTap }: TrackpadSurfaceProps) {
  const state = useAppState();
  const stateRef = useAppStateRef();
  const dispatch = useAppDispatch();
  const { stream, sendControl, notifyTapClick } = useServices();
  const { t } = useI18n();

  const trackpadRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<GestureEngine | null>(null);

  useEffect(() => {
    const engine = new GestureEngine({
      element: trackpadRef.current,
      surface: "trackpad",
      send: (payload) => {
        if (!stateRef.current.trackpadHintSeen && payload.t) {
          dispatch({ type: "PATCH", patch: { trackpadHintSeen: true } });
        }
        if (payload.t === "move" || payload.t === "scroll") {
          return stream.sendFastMove(
            { ...payload, c: Math.round(performance.now()) },
            { reliable: Boolean(payload._reliable) },
          );
        }
        if (payload.t === "click" || payload.t === "gesture" || payload.t === "key") {
          stream.noteInteraction();
        }
        return sendControl(payload);
      },
      onHud: (text, opts) => dispatch({ type: "SHOW_HUD", text, isError: opts?.isError }),
      onTapClick: (btn) => notifyTapClick(btn),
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
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, [stream, sendControl, dispatch, stateRef, notifyTapClick]);

  useEffect(() => {
    engineRef.current?.syncDrag(state.dragging);
  }, [state.dragging]);

  const sendClick = (btn: "left" | "right") => {
    if (btn === "left" && state.dragging) {
      if (sendControl({ t: "up", btn: "left" })) {
        dispatch({ type: "PATCH", patch: { dragging: false } });
        dispatch({ type: "SHOW_HUD", text: t("mouseReleased") });
      } else {
        dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
      }
      return;
    }
    const mods = getActiveMods(state);
    const ok = sendControl(mods.length > 0 ? { t: "click", btn, count: 1, mods } : { t: "click", btn, count: 1 });
    if (ok) {
      if (mods.length > 0) dispatch({ type: "CONSUME_ONESHOT_MODS" });
    } else {
      dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
    }
  };

  const toggleDrag = () => {
    const next = !state.dragging;
    const ok = engineRef.current?.setDragLock(next) ?? false;
    if (!ok) {
      dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
      return;
    }
    dispatch({ type: "PATCH", patch: { dragging: next } });
    dispatch({ type: "SHOW_HUD", text: next ? t("dragHolding") : t("mouseReleased") });
  };

  return (
    <>
      <section id="trackpad-panel" className="trackpad-panel flex min-h-0 flex-1 flex-col gap-2 px-3 pt-2" aria-label="Trackpad">
        <div id="trackpad" ref={trackpadRef} role="application" aria-label={t("trackpadAria")}>
          <button
            id="trackpad-gestures-link"
            className="trackpad-gestures-btn"
            type="button"
            onClick={() => {
              dispatch({ type: "PATCH", patch: { cmdFilter: "gestures" } });
              dispatch({ type: "OPEN_SHEET", sheet: "commands" });
            }}
          >
            <span className="trackpad-gestures-face">
              <Sparkles size={13} strokeWidth={1.7} aria-hidden="true" />
              <span>{t("trackpadGesturesBtn")}</span>
            </span>
          </button>
          <div className="pointer-events-none absolute right-3 bottom-2 left-3 flex items-center justify-center">
            <span
              id="trackpad-hint"
              className={cn(
                "truncate text-[0.6875rem] leading-tight text-muted-foreground transition-opacity",
                state.trackpadHintSeen && "opacity-0",
              )}
            >
              {t("trackpadHint")}
            </span>
          </div>
        </div>

        <div
          id="a11y-mouse-bar"
          className={cn("grid shrink-0 grid-cols-3 gap-2", !state.showMouseButtons && "hidden")}
          role="group"
          aria-label={t("trackpadButtonsAria")}
        >
          <button id="btn-left-click" className="ui-btn secondary" type="button" onClick={() => sendClick("left")}>
            {t("leftClick")}
          </button>
          <button id="btn-right-click" className="ui-btn secondary" type="button" onClick={() => sendClick("right")}>
            {t("rightClick")}
          </button>
          <button
            id="btn-drag-a11y"
            className={cn("ui-btn secondary", state.dragging && "active")}
            type="button"
            aria-pressed={state.dragging}
            onClick={toggleDrag}
          >
            {t("dragFullLabel")}
          </button>
        </div>
      </section>

      <div
        id="control-mod-bar"
        className={cn(
          "control-mod-bar grid shrink-0 grid-cols-6 gap-1 px-3 pt-2",
          !state.modBarOpen && "hidden",
        )}
        role="group"
        aria-label={t("trackpadToolsAria")}
      >
        <button
          id="btn-quick-right-click"
          className="ui-key min-w-0 px-0.5 text-[0.8125rem]"
          type="button"
          aria-label={t("rightClick")}
          onClick={() => sendClick("right")}
        >
          {t("rightShort")}
        </button>
        <button
          id="btn-drag-lock"
          className={cn("ui-key min-w-0 px-0.5 text-[0.8125rem]", state.dragging && "active")}
          type="button"
          aria-pressed={state.dragging}
          aria-label={t("dragFullLabel")}
          onClick={toggleDrag}
        >
          {t("dragAction")}
        </button>
        {MOD_BUTTONS.map(({ mod, symbol, label }) => {
          const active = isModActive(state, mod);
          const locked = isModLocked(state, mod);
          return (
            <button
              key={mod}
              className={cn("ui-key min-w-0 px-0.5 text-[0.9375rem]", active && "active", locked && "locked")}
              type="button"
              data-mod={mod}
              aria-pressed={active}
              aria-label={label}
              onClick={() => onModTap(mod)}
            >
              {symbol}
            </button>
          );
        })}
      </div>
    </>
  );
}

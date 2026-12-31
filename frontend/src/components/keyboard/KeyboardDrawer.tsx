import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CompositionEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { ArrowLeftRight, Check, Mic, SendHorizontal, X } from "lucide-react";
import { computeLiveDiff } from "../../core/liveDiff";
import type { ModKey, ServerMessage } from "../../core/protocol";
import { useI18n } from "../../i18n";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState, useAppStateRef } from "../../state/AppContext";
import { getActiveMods, isModActive, isModLocked } from "../../state/reducer";
import { cn } from "../ui/cn";

const LIVE_SYNC_DEBOUNCE_MS = 40;
const LIVE_IDLE_FLUSH_MS = 1200;
const NON_SHIFT_MODS: readonly ModKey[] = ["cmd", "ctrl", "opt"];

const MOD_KEYS: ReadonlyArray<{ mod: ModKey; symbol: string; label: string; isText?: boolean }> = [
  { mod: "cmd", symbol: "⌘", label: "Command" },
  { mod: "opt", symbol: "⌥", label: "Option" },
  { mod: "ctrl", symbol: "ctrl", label: "Control", isText: true },
  { mod: "shift", symbol: "⇧", label: "Shift" },
];

export interface KeyboardDrawerProps {
  onModTap: (mod: ModKey) => void;
  onClose: () => void;
}

export function KeyboardDrawer({ onModTap, onClose }: KeyboardDrawerProps) {
  const state = useAppState();
  const stateRef = useAppStateRef();
  const dispatch = useAppDispatch();
  const { sendControl, dictation, registerFocusHintHandler, stream } = useServices();
  const { t } = useI18n();

  const navKeys: ReadonlyArray<{ key: string; symbol: string; label: string }> = [
    { key: "left", symbol: "←", label: t("kbArrowLeft") },
    { key: "down", symbol: "↓", label: t("kbArrowDown") },
    { key: "up", symbol: "↑", label: t("kbArrowUp") },
    { key: "right", symbol: "→", label: t("kbArrowRight") },
    { key: "backspace", symbol: "⌫", label: t("kbBackspace") },
  ];

  const inputRef = useRef<HTMLInputElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const lastSyncedRef = useRef("");
  const isComposingRef = useRef(false);
  const liveSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncedTickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevOpenRef = useRef(false);

  const [value, setValue] = useState(() =>
    state.secureInput ? "" : state.keyboardDraft,
  );
  const [bottomOffset, setBottomOffset] = useState(0);
  const [listening, setListening] = useState(false);
  const [syncedTick, setSyncedTick] = useState(false);

  const hasNonShiftMod = useCallback(() => {
    const mods = getActiveMods(stateRef.current);
    return mods.some((m) => NON_SHIFT_MODS.includes(m));
  }, [stateRef]);

  const flashSyncedTick = useCallback(() => {
    setSyncedTick(true);
    if (syncedTickTimerRef.current !== null) clearTimeout(syncedTickTimerRef.current);
    syncedTickTimerRef.current = setTimeout(() => {
      syncedTickTimerRef.current = null;
      setSyncedTick(false);
    }, 900);
  }, []);

  const cancelLiveTimer = useCallback(() => {
    if (liveSyncTimerRef.current !== null) {
      clearTimeout(liveSyncTimerRef.current);
      liveSyncTimerRef.current = null;
    }
    if (liveIdleTimerRef.current !== null) {
      clearTimeout(liveIdleTimerRef.current);
      liveIdleTimerRef.current = null;
    }
  }, []);

  const resetLiveBuffer = useCallback(
    (clearDraft = true) => {
      cancelLiveTimer();
      setValue("");
      if (inputRef.current) inputRef.current.value = "";
      lastSyncedRef.current = "";
      isComposingRef.current = false;
      if (clearDraft) {
        dispatch({ type: "PATCH", patch: { keyboardDraft: "" } });
      }
    },
    [cancelLiveTimer, dispatch],
  );

  const syncLiveDiff = useCallback(
    (opts?: { force?: boolean; currentValue?: string }): { ok: boolean; sent: boolean } => {
      if (opts?.force) cancelLiveTimer();
      const raw = opts?.currentValue ?? inputRef.current?.value ?? value;
      const diff = computeLiveDiff(lastSyncedRef.current, raw);
      if (!diff.changed) {
        lastSyncedRef.current = diff.cur;
        return { ok: true, sent: false };
      }
      const isAsciiOnly = /^[\x20-\x7e\n]*$/.test(diff.added);
      if (
        !sendControl({
          t: "text",
          value: diff.added,
          backspaces: diff.backspaces,
          enter: false,
          direct: isAsciiOnly,
        })
      ) {
        dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
        return { ok: false, sent: false };
      }
      lastSyncedRef.current = diff.cur;
      if (!isComposingRef.current && diff.cur.length > 0 && /\s$/.test(diff.cur)) {
        resetLiveBuffer(true);
        flashSyncedTick();
      } else if (!isComposingRef.current && diff.cur.length > 0) {
        if (liveIdleTimerRef.current !== null) clearTimeout(liveIdleTimerRef.current);
        liveIdleTimerRef.current = setTimeout(() => {
          liveIdleTimerRef.current = null;
          if (!isComposingRef.current && stateRef.current.kbMode === "live" && !hasNonShiftMod()) {
            const latest = inputRef.current?.value ?? "";
            if (latest && latest === lastSyncedRef.current) {
              resetLiveBuffer(true);
              flashSyncedTick();
            }
          }
        }, LIVE_IDLE_FLUSH_MS);
      }
      return { ok: true, sent: true };
    },
    [cancelLiveTimer, dispatch, flashSyncedTick, hasNonShiftMod, resetLiveBuffer, sendControl, stateRef, t, value],
  );

  const scheduleLiveSync = useCallback(() => {
    cancelLiveTimer();
    liveSyncTimerRef.current = setTimeout(() => {
      liveSyncTimerRef.current = null;
      if (stateRef.current.kbMode === "live" && !hasNonShiftMod()) {
        syncLiveDiff();
      }
    }, LIVE_SYNC_DEBOUNCE_MS);
  }, [cancelLiveTimer, hasNonShiftMod, stateRef, syncLiveDiff]);

  const sendInputText = useCallback(
    (enter: boolean): boolean => {
      const st = stateRef.current;
      const rawVal = inputRef.current?.value ?? value;
      const val = rawVal.normalize("NFC");
      const chars = Array.from(val);
      const mods = getActiveMods(st);

      if (mods.length > 0 && chars.length === 1 && !enter) {
        if (!sendControl({ t: "key", key: chars[0]!, mods })) {
          dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
          return false;
        }
        resetLiveBuffer(true);
        dispatch({ type: "CONSUME_ONESHOT_MODS" });
        dispatch({ type: "SHOW_HUD", text: t("kbSentShortcut") });
        return true;
      }

      if (st.kbMode === "live") {
        const res = syncLiveDiff({ force: true, currentValue: rawVal });
        if (!res.ok) return false;
        if (enter) {
          if (!sendControl({ t: "key", key: "return", mods: [] })) {
            dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
            return false;
          }
          resetLiveBuffer(true);
          dispatch({ type: "SHOW_HUD", text: res.sent ? t("kbSentAndEnter") : t("kbSentEnter") });
          return true;
        }
        if (!rawVal) {
          dispatch({ type: "SHOW_HUD", text: t("kbInputEmpty") });
          return false;
        }
        resetLiveBuffer(true);
        dispatch({ type: "SHOW_HUD", text: res.sent ? t("kbSent") : t("kbSyncedMac") });
        return true;
      }

      // Compose mode
      if (!rawVal && !enter) {
        dispatch({ type: "SHOW_HUD", text: t("kbInputEmpty") });
        return false;
      }
      if (!rawVal && enter) {
        if (!sendControl({ t: "key", key: "return", mods: [] })) {
          dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
          return false;
        }
        dispatch({ type: "SHOW_HUD", text: t("kbSentEnter") });
        return true;
      }
      if (!sendControl({ t: "text", value: val, enter, direct: st.secureInput })) {
        dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
        return false;
      }
      resetLiveBuffer(true);
      if (st.secureInput) {
        dispatch({ type: "PATCH", patch: { secureInput: false } });
      }
      dispatch({ type: "SHOW_HUD", text: enter ? t("kbSentAndEnter") : t("kbSent") });
      return true;
    },
    [dispatch, resetLiveBuffer, sendControl, stateRef, syncLiveDiff, t, value],
  );

  // Sync visualViewport offset for iOS software keyboard anchoring.
  useEffect(() => {
    const updateOffset = () => {
      const vv = window.visualViewport;
      const offset = vv ? Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop))) : 0;
      setBottomOffset(offset);
      document.documentElement.style.setProperty("--kb-bottom-offset", `${offset}px`);
      document.body.classList.toggle("kb-ios-active", stateRef.current.keyboardOpen && offset > 100);
      if (stateRef.current.keyboardOpen) stream.recenterIfZoomed();
    };
    updateOffset();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", updateOffset);
    vv?.addEventListener("scroll", updateOffset);
    return () => {
      vv?.removeEventListener("resize", updateOffset);
      vv?.removeEventListener("scroll", updateOffset);
      document.body.classList.remove("kb-ios-active");
    };
  }, [stateRef, stream]);

  // Measure actual KeyboardDrawer height so .app-shell shrinks cleanly above it.
  useEffect(() => {
    const root = document.documentElement;
    if (!state.keyboardOpen) {
      root.style.setProperty("--kb-drawer-height", "0px");
      document.body.classList.remove("kb-ios-active");
      return;
    }
    const el = drawerRef.current;
    if (!el) return;
    const syncHeight = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      root.style.setProperty("--kb-drawer-height", `${h}px`);
      stream.recenterIfZoomed();
    };
    syncHeight();
    const vv = window.visualViewport;
    const offset = vv ? Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop))) : 0;
    document.body.classList.toggle("kb-ios-active", offset > 100);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [state.keyboardOpen, stream]);

  // Register daemon focus_hint handler (always mask secure input regardless of autoKeyboard).
  useEffect(() => {
    const handleFocusHint = (msg: ServerMessage) => {
      const st = stateRef.current;
      const locked = Boolean(msg.locked);
      dispatch({ type: "PATCH", patch: { focusHintLocked: locked } });

      if (msg.secure) {
        dispatch({ type: "PATCH", patch: { secureInput: true } });
      } else if (!msg.is_text && st.secureInput) {
        const curVal = inputRef.current?.value ?? "";
        if (curVal === "") {
          dispatch({ type: "PATCH", patch: { secureInput: false } });
        }
      } else if (msg.is_text && !msg.secure && st.secureInput) {
        dispatch({ type: "PATCH", patch: { secureInput: false } });
      }

      if (msg.initial === true || !st.autoKeyboard) return;

      if (msg.is_text) {
        dispatch({ type: "PATCH", patch: { keyboardOpen: true } });
        requestAnimationFrame(() => inputRef.current?.focus());
        if (msg.secure) {
          dispatch({
            type: "SHOW_HUD",
            text: locked ? t("kbSecureLockedHud") : t("kbSecureMaskedHud"),
          });
        }
      }
    };
    return registerFocusHintHandler(handleFocusHint);
  }, [dispatch, registerFocusHintHandler, stateRef, t]);

  // Handle drawer open/close lifecycle.
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = state.keyboardOpen;

    document.body.classList.toggle("kb-open", state.keyboardOpen);

    if (state.keyboardOpen && !wasOpen) {
      if (!stateRef.current.secureInput && stateRef.current.keyboardDraft) {
        setValue(stateRef.current.keyboardDraft);
      } else if (stateRef.current.secureInput) {
        setValue("");
      }
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (!state.keyboardOpen && wasOpen) {
      const st = stateRef.current;
      if (st.kbMode === "live" && liveSyncTimerRef.current !== null && !hasNonShiftMod()) {
        syncLiveDiff({ force: true });
      }
      cancelLiveTimer();
      dispatch({ type: "RESET_MODS" });
      if (st.secureInput) {
        resetLiveBuffer(true);
        dispatch({ type: "PATCH", patch: { secureInput: false } });
      } else {
        dispatch({ type: "PATCH", patch: { keyboardDraft: inputRef.current?.value ?? value } });
      }
    }
  }, [state.keyboardOpen, cancelLiveTimer, dispatch, hasNonShiftMod, resetLiveBuffer, stateRef, syncLiveDiff, value]);

  useEffect(() => {
    return () => {
      cancelLiveTimer();
      if (syncedTickTimerRef.current !== null) clearTimeout(syncedTickTimerRef.current);
      document.body.classList.remove("kb-open", "kb-ios-active");
      document.documentElement.style.setProperty("--kb-drawer-height", "0px");
    };
  }, [cancelLiveTimer]);

  // Attach native beforeinput listener to intercept iOS virtual keyboard shortcuts cleanly.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const onBeforeInput = (e: Event) => {
      const ie = e as InputEvent;
      if (!hasNonShiftMod()) return;
      if (ie.inputType === "insertText" && typeof ie.data === "string") {
        const chars = Array.from(ie.data.normalize("NFC"));
        if (chars.length === 1) {
          ie.preventDefault();
          const mods = getActiveMods(stateRef.current);
          const key = chars[0]!.toLowerCase();
          if (sendControl({ t: "key", key, mods })) {
            dispatch({ type: "CONSUME_ONESHOT_MODS" });
            dispatch({
              type: "SHOW_HUD",
              text: t("kbSentCombo", { combo: `${mods.join("+").toUpperCase()}+${key.toUpperCase()}` }),
            });
          } else {
            dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
          }
        }
      }
    };
    el.addEventListener("beforeinput", onBeforeInput);
    return () => el.removeEventListener("beforeinput", onBeforeInput);
  }, [dispatch, hasNonShiftMod, sendControl, stateRef, t]);

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const mods = getActiveMods(stateRef.current);
    if (hasNonShiftMod() && typeof e.key === "string" && Array.from(e.key).length === 1) {
      e.preventDefault();
      const key = e.key.toLowerCase();
      if (sendControl({ t: "key", key, mods })) {
        dispatch({ type: "CONSUME_ONESHOT_MODS" });
        dispatch({
          type: "SHOW_HUD",
          text: t("kbSentCombo", { combo: `${mods.join("+").toUpperCase()}+${key.toUpperCase()}` }),
        });
      } else {
        dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      sendInputText(true);
    } else if (e.key === "Backspace" && (inputRef.current?.value ?? value) === "") {
      e.preventDefault();
      if (!sendControl({ t: "key", key: "backspace", mods })) {
        dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
      } else if (mods.length > 0) {
        dispatch({ type: "CONSUME_ONESHOT_MODS" });
      }
    }
  };

  const handleInput = (e: FormEvent<HTMLInputElement>) => {
    const val = e.currentTarget.value;
    setValue(val);
    const st = stateRef.current;
    if (!st.secureInput) {
      dispatch({ type: "PATCH", patch: { keyboardDraft: val } });
    }
    if (st.kbMode !== "live" || hasNonShiftMod()) return;
    const native = e.nativeEvent as InputEvent;
    if (native.isComposing || isComposingRef.current) {
      if (/[\s\n.,!?]$/.test(val)) syncLiveDiff({ force: true, currentValue: val });
      return;
    }
    if (/[\s\n.,!?]$/.test(val)) {
      syncLiveDiff({ force: true, currentValue: val });
      return;
    }
    scheduleLiveSync();
  };

  const handleCompositionStart = () => {
    isComposingRef.current = true;
    cancelLiveTimer();
  };

  const handleCompositionEnd = (e: CompositionEvent<HTMLInputElement>) => {
    isComposingRef.current = false;
    if (stateRef.current.kbMode === "live" && getActiveMods(stateRef.current).length === 0) {
      syncLiveDiff({ force: true, currentValue: e.currentTarget.value });
    }
  };

  const toggleMode = () => {
    const wasLive = stateRef.current.kbMode === "live";
    if (wasLive) syncLiveDiff({ force: true });
    dispatch({ type: "PATCH", patch: { kbMode: wasLive ? "compose" : "live" } });
    resetLiveBuffer(wasLive);
    inputRef.current?.focus();
  };

  const sendAccessoryKey = (key: string) => {
    const mods = getActiveMods(stateRef.current);
    if (!sendControl({ t: "key", key, mods })) {
      dispatch({ type: "SHOW_HUD", text: t("notConnected"), isError: true });
      return;
    }
    if (mods.length > 0) dispatch({ type: "CONSUME_ONESHOT_MODS" });
  };

  const handleDictation = () => {
    dictation.toggle({
      onResult: (text) => {
        if (!sendControl({ t: "text", value: text, enter: false })) {
          dispatch({ type: "PATCH", patch: { keyboardOpen: true } });
          setValue(text);
          dispatch({
            type: "SHOW_HUD",
            text: t("kbDictationHeld"),
            isError: true,
          });
        } else {
          dispatch({ type: "SHOW_HUD", text: t("kbDictationSent") });
        }
      },
      onError: (hint) => {
        dispatch({ type: "PATCH", patch: { keyboardOpen: true } });
        requestAnimationFrame(() => inputRef.current?.focus());
        dispatch({ type: "SHOW_HUD", text: hint });
      },
      onStateChange: (active) => setListening(active),
      onUnsupported: () => {
        dispatch({ type: "PATCH", patch: { keyboardOpen: true } });
        requestAnimationFrame(() => inputRef.current?.focus());
        dispatch({ type: "SHOW_HUD", text: t("kbDictationUnsupported") });
      },
    });
  };

  const mods = getActiveMods(state);
  const isLive = state.kbMode === "live";
  const hasText = value.length > 0;
  const placeholder =
    mods.length > 0
      ? t("kbPlaceholderMod", { mods: mods.join("+").toUpperCase() })
      : state.secureInput
        ? t("kbPlaceholderSecure")
        : isLive
          ? t("kbPlaceholderLive")
          : t("kbPlaceholderCompose");

  return (
    <div
      id="keyboard-drawer"
      ref={drawerRef}
      className={cn("keyboard-drawer", !state.keyboardOpen && "hidden")}
      style={{ bottom: `${bottomOffset}px` }}
      role="region"
      aria-label={t("kbRegionAria")}
    >
      <div className="kb-compose-row">
        <button
          id="kb-live-toggle"
          className={cn("kb-mode-chip", isLive && "active")}
          type="button"
          aria-pressed={isLive}
          title={isLive ? t("kbLiveTitle") : t("kbComposeTitle")}
          aria-label={isLive ? t("kbLiveAria") : t("kbComposeAria")}
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleMode}
        >
          <ArrowLeftRight size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>{isLive ? t("kbLive") : t("kbCompose")}</span>
        </button>

        <div className="kb-input-pill">
          <input
            id="kb-text-input"
            ref={inputRef}
            type={state.secureInput ? "password" : "text"}
            value={value}
            placeholder={placeholder}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onKeyDown={handleKeyDown}
            onInput={handleInput}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
          />
          <span
            className={cn("kb-synced-tick", syncedTick && "show")}
            aria-hidden="true"
          >
            <Check size={14} strokeWidth={2.2} />
          </span>
          <button
            id="btn-dictation"
            className={cn("kb-input-action", hasText && "hidden", listening && "is-listening")}
            type="button"
            aria-label={listening ? t("kbDictationListening") : t("kbDictationAria")}
            aria-pressed={listening}
            onClick={handleDictation}
          >
            <Mic size={18} strokeWidth={1.55} aria-hidden="true" />
          </button>
          <button
            id="kb-send-no-enter"
            className={cn("kb-input-action send-mode", !hasText && "hidden")}
            type="button"
            aria-label={t("kbSendNoEnterAria")}
            onPointerDown={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => sendInputText(false)}
          >
            <SendHorizontal size={18} strokeWidth={1.55} aria-hidden="true" />
          </button>
        </div>

        <button
          id="kb-close-btn"
          className="kb-close-btn"
          type="button"
          aria-label={t("kbCloseAria")}
          onClick={onClose}
        >
          <X size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="kb-grid" id="kb-mods-row">
        <div className="kb-grid-row">
          <button
            className="ui-key is-text-key"
            type="button"
            data-key="esc"
            onClick={() => sendAccessoryKey("esc")}
          >
            esc
          </button>
          <button
            className="ui-key is-text-key"
            type="button"
            data-key="tab"
            onClick={() => sendAccessoryKey("tab")}
          >
            tab
          </button>
          {MOD_KEYS.map(({ mod, symbol, label, isText }) => {
            const active = isModActive(state, mod);
            const locked = isModLocked(state, mod);
            return (
              <button
                key={mod}
                className={cn("ui-key", isText ? "is-text-key" : "is-symbol", active && "active", locked && "locked")}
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
        <div className="kb-grid-row">
          {navKeys.map(({ key, symbol, label }) => (
            <button
              key={key}
              className="ui-key is-symbol"
              type="button"
              data-key={key}
              aria-label={label}
              onClick={() => sendAccessoryKey(key)}
            >
              {symbol}
            </button>
          ))}
          <button
            id="kb-return-btn"
            className="ui-key is-symbol primary"
            type="button"
            aria-label={isLive ? t("kbReturnLiveAria") : t("kbReturnComposeAria")}
            onPointerDown={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => sendInputText(true)}
          >
            ↵
          </button>
        </div>
      </div>
    </div>
  );
}

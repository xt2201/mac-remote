import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";

export interface UseHoldConfirmResult {
  holding: boolean;
  style: CSSProperties;
  handlers: {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => void;
    onPointerUp: () => void;
    onPointerLeave: () => void;
    onPointerCancel: () => void;
    onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  };
}

export function useHoldConfirm(onTrigger: () => void, holdMs = 600): UseHoldConfirmResult {
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const rafRef = useRef<number | null>(null);
  const startedAtRef = useRef(0);
  const activeRef = useRef(false);
  const triggeredRef = useRef(false);
  const onTriggerRef = useRef(onTrigger);
  onTriggerRef.current = onTrigger;

  const cancel = useCallback(() => {
    activeRef.current = false;
    triggeredRef.current = false;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setHolding(false);
    setProgress(0);
  }, []);

  useEffect(() => cancel, [cancel]);

  const tick = useCallback(() => {
    if (!activeRef.current || triggeredRef.current) return;
    const elapsed = performance.now() - startedAtRef.current;
    const next = Math.min(1, elapsed / holdMs);
    setProgress(next);
    if (next >= 1) {
      triggeredRef.current = true;
      activeRef.current = false;
      rafRef.current = null;
      setHolding(false);
      setProgress(0);
      try {
        navigator.vibrate?.(15);
      } catch (err) {
        console.warn("[hold] Vibrate ignored:", (err as Error)?.name ?? "unknown");
      }
      onTriggerRef.current();
      return;
    }
    rafRef.current = requestAnimationFrame(tick);
  }, [holdMs]);

  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      cancel();
      activeRef.current = true;
      startedAtRef.current = performance.now();
      setHolding(true);
      rafRef.current = requestAnimationFrame(tick);
    },
    [cancel, tick],
  );

  const onClick = useCallback((e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  return {
    holding,
    style: { "--hold-progress": String(progress) } as CSSProperties,
    handlers: {
      onPointerDown,
      onPointerUp: cancel,
      onPointerLeave: cancel,
      onPointerCancel: cancel,
      onClick,
    },
  };
}

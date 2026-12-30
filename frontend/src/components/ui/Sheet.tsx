import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "./cn";
import { useFocusTrap } from "./useFocusTrap";

const EXIT_DURATION_MS = 220;

export interface SheetProps {
  id: string;
  open: boolean;
  title: string;
  titleId: string;
  initialDetent?: "half" | "full";
  lockFullOnSwipeDown?: boolean;
  luminousWash?: boolean;
  headerExtra?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

export function Sheet({
  id,
  open,
  title,
  titleId,
  initialDetent = "half",
  lockFullOnSwipeDown = false,
  luminousWash = false,
  headerExtra,
  onClose,
  children,
}: SheetProps) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  const [rendered, setRendered] = useState(open);
  const [detent, setDetent] = useState<"half" | "full">(initialDetent);
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const startYRef = useRef<number | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useFocusTrap(open, backdropRef, onClose);

  // Keep sheet mounted for 220ms after close for smooth slide-down exit transition.
  useEffect(() => {
    if (exitTimerRef.current !== null) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }

    const reduceMotion =
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

    if (open) {
      setDetent(initialDetent);
      setDragY(0);
      setIsDragging(false);
      startYRef.current = null;
      activePointerIdRef.current = null;
      setRendered(true);
      return undefined;
    }

    setIsDragging(false);
    setDragY(0);
    if (reduceMotion) {
      setRendered(false);
      return undefined;
    }
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      setRendered(false);
    }, EXIT_DURATION_MS);
    return () => {
      if (exitTimerRef.current !== null) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
    };
  }, [open, initialDetent]);

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if ((e.target as HTMLElement | null)?.closest("button, a, input, select, textarea")) return;
    startYRef.current = e.clientY;
    activePointerIdRef.current = e.pointerId;
    setIsDragging(true);
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Synthetic or inactive pointer events do not have a capturable pointer ID.
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (startYRef.current === null || activePointerIdRef.current !== e.pointerId) return;
    const rawDy = e.clientY - startYRef.current;
    if (rawDy < 0) {
      // Rubber-band resistance when pulling upward past full detent.
      const factor = detent === "full" ? 0.25 : 0.45;
      setDragY(rawDy * factor);
    } else {
      setDragY(rawDy);
    }
  };

  const finishPointerDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (startYRef.current === null || activePointerIdRef.current !== e.pointerId) return;
    const dy = e.clientY - startYRef.current;
    startYRef.current = null;
    activePointerIdRef.current = null;
    setIsDragging(false);
    setDragY(0);
    if (e.type === "pointercancel") return;
    if (dy < -60) setDetent("full");
    else if (dy > 90) {
      if (detent === "full" && !lockFullOnSwipeDown) setDetent("half");
      else onClose();
    }
  };

  const dragHandlers = {
    onPointerDown: handlePointerDown,
    onPointerMove: handlePointerMove,
    onPointerUp: finishPointerDrag,
    onPointerCancel: finishPointerDrag,
  };

  const mounted = open || rendered;
  const isClosing = !open && rendered;

  return (
    <div
      id={id}
      ref={backdropRef}
      className={cn(
        "ui-drawer-backdrop",
        !mounted && "hidden",
        isClosing && "is-closing",
        isDragging && "is-dragging",
      )}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-hidden={!open}
      onClick={(e) => {
        if (e.target === backdropRef.current) onClose();
      }}
    >
      <div
        ref={drawerRef}
        className={cn(
          "ui-drawer",
          luminousWash && "has-luminous-wash",
          isDragging && "is-dragging",
          isClosing && "is-closing",
        )}
        data-detent={detent}
        style={dragY !== 0 ? { transform: `translateY(${dragY}px)` } : undefined}
      >
        <div className="ui-sheet-cap" aria-hidden="true" {...dragHandlers}>
          <svg className="ui-sheet-rim" viewBox="0 0 390 26" preserveAspectRatio="none">
            <path
              d="M0 26 C0 10 12 2 32 2 L134 2 C158 2 172 15 195 15 C218 15 232 2 256 2 L358 2 C378 2 390 10 390 26"
              fill="none"
              stroke="var(--surface-rim)"
              strokeWidth="1.25"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <div className="ui-sheet-grabber" />
        </div>
        <div className="ui-sheet-surface">
          <div className="ui-sheet-header" {...dragHandlers}>
            <div className="ui-sheet-title-row">
              <h2 id={titleId} className="ui-sheet-title">
                {title}
              </h2>
              <button
                className="ui-sheet-close"
                type="button"
                data-close-sheet
                aria-label={t("close")}
                onClick={onClose}
              >
                <X size={20} strokeWidth={1.55} />
              </button>
            </div>
            {headerExtra}
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

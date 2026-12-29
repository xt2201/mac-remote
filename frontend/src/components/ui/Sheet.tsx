import { useRef, useState, type ReactNode, type TouchEvent } from "react";
import { X } from "lucide-react";
import { cn } from "./cn";
import { useFocusTrap } from "./useFocusTrap";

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
  const [detent, setDetent] = useState<"half" | "full">(initialDetent);
  const [dragY, setDragY] = useState(0);
  const startYRef = useRef<number | null>(null);

  useFocusTrap(open, backdropRef, onClose);

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    startYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    if (startYRef.current === null) return;
    const dy = (e.touches[0]?.clientY ?? startYRef.current) - startYRef.current;
    setDragY(dy > 0 ? dy : 0);
  };

  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    if (startYRef.current === null) return;
    const dy = (e.changedTouches[0]?.clientY ?? startYRef.current) - startYRef.current;
    startYRef.current = null;
    setDragY(0);
    if (dy < -60) setDetent("full");
    else if (dy > 90) {
      if (detent === "full" && !lockFullOnSwipeDown) setDetent("half");
      else onClose();
    }
  };

  return (
    <div
      id={id}
      ref={backdropRef}
      className={cn("ui-drawer-backdrop", !open && "hidden")}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === backdropRef.current) onClose();
      }}
    >
      <div
        ref={drawerRef}
        className={cn("ui-drawer", luminousWash && "has-luminous-wash")}
        data-detent={detent}
        style={dragY > 0 ? { transform: `translateY(${dragY}px)` } : undefined}
      >
        <div className="ui-sheet-cap" aria-hidden="true">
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
          <div
            className="ui-sheet-header"
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchEnd}
          >
            <div className="ui-sheet-title-row">
              <h2 id={titleId} className="ui-sheet-title">
                {title}
              </h2>
              <button
                className="ui-sheet-close"
                type="button"
                data-close-sheet
                aria-label="Đóng"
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

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { SplitMode } from "../../core/protocol";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState } from "../../state/AppContext";
import { cn } from "../ui/cn";

const ORDER: readonly SplitMode[] = ["balanced", "screen", "full"];

export function SplitHandle() {
  const { splitMode } = useAppState();
  const dispatch = useAppDispatch();
  const { stream } = useServices();

  const [dragging, setDragging] = useState(false);
  const startYRef = useRef<number | null>(null);
  const lastTapRef = useRef(0);

  const curIdx = Math.max(0, ORDER.indexOf(splitMode));

  const applySplit = (next: SplitMode) => {
    dispatch({ type: "PATCH", patch: { splitMode: next } });
    stream.setSplitMode(next);
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    startYRef.current = e.clientY;
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const finishDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (startYRef.current === null) return;
    const dy = e.clientY - startYRef.current;
    startYRef.current = null;
    setDragging(false);

    if (Math.abs(dy) < 12) {
      const now = performance.now();
      if (now - lastTapRef.current < 320) {
        lastTapRef.current = 0;
        applySplit(splitMode === "full" ? "screen" : "full");
      } else {
        lastTapRef.current = now;
      }
      return;
    }

    const nextIdx = Math.max(0, Math.min(2, curIdx + (dy > 0 ? 1 : -1)));
    applySplit(ORDER[nextIdx] ?? "screen");
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      applySplit(ORDER[Math.min(2, curIdx + 1)] ?? "full");
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      applySplit(ORDER[Math.max(0, curIdx - 1)] ?? "balanced");
    }
  };

  return (
    <div
      id="split-handle"
      className={cn("split-handle", dragging && "is-dragging")}
      role="separator"
      aria-orientation="horizontal"
      aria-label="Kéo để chia màn hình và trackpad"
      aria-valuemin={0}
      aria-valuemax={2}
      aria-valuenow={curIdx}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onKeyDown={handleKeyDown}
    >
      <span className="split-grip" aria-hidden="true" />
    </div>
  );
}

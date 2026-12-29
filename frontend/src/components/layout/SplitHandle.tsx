import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { SplitMode } from "../../core/protocol";
import { useI18n } from "../../i18n";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState } from "../../state/AppContext";
import { cn } from "../ui/cn";

const ORDER: readonly SplitMode[] = ["balanced", "screen", "full"];
const SPLIT_HINT_KEY = "mr_split_hint_seen";

export function SplitHandle() {
  const { splitMode } = useAppState();
  const dispatch = useAppDispatch();
  const { stream } = useServices();
  const { t } = useI18n();

  const splitLabels: Record<SplitMode, string> = {
    balanced: t("splitBalanced"),
    screen: t("splitScreen"),
    full: t("splitFull"),
  };

  const [dragging, setDragging] = useState(false);
  const [previewMode, setPreviewMode] = useState<SplitMode | null>(null);
  const [showOnceCue, setShowOnceCue] = useState(false);
  const startYRef = useRef<number | null>(null);
  const lastTapRef = useRef(0);

  const curIdx = Math.max(0, ORDER.indexOf(splitMode));

  useEffect(() => {
    try {
      if (localStorage.getItem(SPLIT_HINT_KEY) === "1") return;
      setShowOnceCue(true);
      localStorage.setItem(SPLIT_HINT_KEY, "1");
      const timer = setTimeout(() => setShowOnceCue(false), 3000);
      return () => clearTimeout(timer);
    } catch {
      return undefined;
    }
  }, []);

  const applySplit = (next: SplitMode) => {
    dispatch({ type: "PATCH", patch: { splitMode: next } });
    stream.setSplitMode(next);
  };

  const computeTargetMode = (dy: number): SplitMode => {
    if (Math.abs(dy) < 12) return splitMode;
    const nextIdx = Math.max(0, Math.min(2, curIdx + (dy > 0 ? 1 : -1)));
    return ORDER[nextIdx] ?? "screen";
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    startYRef.current = e.clientY;
    setDragging(true);
    setPreviewMode(splitMode);
    setShowOnceCue(false);
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Synthetic or inactive pointer events do not have a capturable pointer ID.
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (startYRef.current === null) return;
    setPreviewMode(computeTargetMode(e.clientY - startYRef.current));
  };

  const finishDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (startYRef.current === null) return;
    const dy = e.clientY - startYRef.current;
    startYRef.current = null;
    setDragging(false);
    setPreviewMode(null);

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

    applySplit(computeTargetMode(dy));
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

  const activeLabel = splitLabels[previewMode ?? splitMode];

  return (
    <div
      id="split-handle"
      className={cn("split-handle", dragging && "is-dragging")}
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("splitAria")}
      aria-valuemin={0}
      aria-valuemax={2}
      aria-valuenow={curIdx}
      aria-valuetext={activeLabel}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onKeyDown={handleKeyDown}
    >
      <span className="split-grip" aria-hidden="true" />
      {(dragging && previewMode) ? (
        <span className="split-cue" aria-hidden="true">
          {splitLabels[previewMode]}
        </span>
      ) : showOnceCue ? (
        <span className="split-cue is-once" aria-hidden="true">
          {t("splitHint")}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Unified multi-touch gesture & pointer physics engine for both the Trackpad
 * surface and the Live Screen surface (direct & trackpad touch modes).
 */

import {
  accelerate,
  avgPoint,
  avgSpread,
  mapScreenCoords,
  type Point2D,
  type ScreenBoxInput,
} from "../core/math";
import {
  GESTURE_LABELS,
  type ControlMessage,
  type ModKey,
  type MouseButton,
  type ScreenTouchMode,
  type TrackpadProfile,
} from "../core/protocol";

const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_DIST_PX = 18;
const DOUBLE_TAP_HOLD_MS = 260;
const LONG_PRESS_MS = 420;
const HOLD_DRAG_MS = 220;
const MOVE_SLOP_PX = 8;
const OFFLINE_HUD_THROTTLE_MS = 1500;

export interface ZoomState {
  scale: number;
  tx: number;
  ty: number;
}

export interface PinchPayload {
  scale: number;
  startMid: Point2D;
  curMid: Point2D;
  startScale: number;
  startTx: number;
  startTy: number;
  live?: boolean;
}

export interface GestureSettings {
  sensitivity: number;
  naturalScroll: boolean;
  gestureFingers: "auto" | "3" | "4";
}

export interface GestureEngineOptions {
  element: HTMLElement | null;
  surface: "trackpad" | "screen";
  send: (payload: ControlMessage) => boolean;
  onHud?: (text: string, opts?: { isError?: boolean }) => void;
  onZoomChange?: (payload: PinchPayload) => void;
  onZoomEnd?: () => void;
  onZoomToggle?: (mid: Point2D | null) => void;
  onPanChange?: (delta: { dx: number; dy: number }) => void;
  getScreenBox?: () => ScreenBoxInput | null;
  getZoomState?: () => ZoomState;
  getTouchMode?: () => ScreenTouchMode;
  getConnected?: () => boolean;
  onTapClick?: (btn: MouseButton) => void;
  getDragging?: () => boolean;
  setDragging?: (active: boolean) => void;
  getMods?: () => ModKey[];
  consumeMods?: () => void;
  getProfile?: () => TrackpadProfile | null;
  getSettings?: () => GestureSettings;
  delaySingleTap?: boolean;
}

function vibrateLight(): void {
  try {
    if (typeof navigator !== "undefined") navigator.vibrate?.(15);
  } catch (err) {
    console.warn("[gesture] Vibrate unsupported:", (err as Error)?.name ?? "unknown");
  }
}

export class GestureEngine {
  private readonly el: HTMLElement | null;
  private readonly surface: "trackpad" | "screen";
  private readonly send: (payload: ControlMessage) => boolean;
  private readonly opts: GestureEngineOptions;

  private profile: TrackpadProfile | null = null;
  private localDragLock = false;
  private threeFingerDragging = false;
  private tapHoldDragging = false;
  private directDragging = false;

  private maxFingers = 0;
  private startTime = 0;
  private startPos: Point2D | null = null;
  private lastPos: Point2D | null = null;
  private startSpread = 0;
  private movedDist = 0;
  private gestureFired = false;
  private isScrolling = false;
  private twoFingerTravel = 0;
  private startFingers: [Point2D, Point2D] | null = null;
  private pinchZooming = false;
  private pinchStartScale = 1;
  private pinchStartDist = 0;
  private pinchStartMid: Point2D | null = null;
  private pinchStartTx = 0;
  private pinchStartTy = 0;
  private pendingPinch: PinchPayload | null = null;
  private pinchRaf: number | null = null;
  private last2fTapAt = 0;

  private lastTapTime = 0;
  private lastTapPos: Point2D | null = null;
  private pendingSingleTapTimer: ReturnType<typeof setTimeout> | null = null;
  private doubleTapCandidate = false;
  private doubleTapHoldActive = false;
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;
  private longPressFired = false;
  private dragGraceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastOfflineHudAt = -Infinity;

  private scrollVelX = 0;
  private scrollVelY = 0;
  private inertiaAccumX = 0;
  private inertiaAccumY = 0;
  private lastMoveTs = 0;
  private inertiaRaf: number | null = null;

  private pendingMoveX = 0;
  private pendingMoveY = 0;
  private pendingScrollX = 0;
  private pendingScrollY = 0;
  private flushRaf: number | null = null;
  private touchActive = false;

  private readonly onStart = (e: TouchEvent) => this.handleTouchStart(e);
  private readonly onMove = (e: TouchEvent) => this.handleTouchMove(e);
  private readonly onEnd = (e: TouchEvent) => this.handleTouchEnd(e);
  private readonly onCancel = (e: TouchEvent) => this.handleTouchCancel(e);
  private readonly onWheel = (e: WheelEvent) => this.handleWheel(e);
  private readonly onReset = () => this.resetTransientState();

  constructor(options: GestureEngineOptions) {
    this.opts = options;
    this.el = options.element;
    this.surface = options.surface;
    this.send = options.send;

    if (this.el) {
      this.el.addEventListener("touchstart", this.onStart, { passive: false });
      this.el.addEventListener("touchmove", this.onMove, { passive: false });
      this.el.addEventListener("touchend", this.onEnd, { passive: false });
      this.el.addEventListener("touchcancel", this.onCancel, { passive: false });
      this.el.addEventListener("wheel", this.onWheel, { passive: false });
    }
    if (typeof window !== "undefined") {
      window.addEventListener("blur", this.onReset);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onReset);
    }
  }

  setProfile(profile: TrackpadProfile | null): void {
    this.profile = profile;
  }

  syncDrag(active: boolean): void {
    this.localDragLock = active;
    if (!active) {
      this.threeFingerDragging = false;
      this.tapHoldDragging = false;
      this.directDragging = false;
    }
  }

  setDragLock(enabled: boolean): boolean {
    this.flushPendingMoves({ reliable: true });
    if (enabled) {
      const mods = this.opts.getMods?.() ?? [];
      const payload: ControlMessage = mods.length > 0 ? { t: "down", btn: "left", mods } : { t: "down", btn: "left" };
      const ok = this.send(payload);
      if (ok) {
        this.setDragging(true);
        if (mods.length > 0) this.opts.consumeMods?.();
      }
      return ok;
    }
    this.threeFingerDragging = false;
    this.tapHoldDragging = false;
    this.directDragging = false;
    const ok = this.send({ t: "up", btn: "left" });
    this.setDragging(false);
    return ok;
  }

  destroy(): void {
    this.stopInertia();
    this.clearTimers();
    this.cancelPendingSingleTap();
    if (this.flushRaf !== null) {
      cancelAnimationFrame(this.flushRaf);
      this.flushRaf = null;
    }
    if (this.pinchRaf !== null) {
      cancelAnimationFrame(this.pinchRaf);
      this.pinchRaf = null;
    }
    this.pendingPinch = null;
    if (this.el) {
      this.el.removeEventListener("touchstart", this.onStart);
      this.el.removeEventListener("touchmove", this.onMove);
      this.el.removeEventListener("touchend", this.onEnd);
      this.el.removeEventListener("touchcancel", this.onCancel);
      this.el.removeEventListener("wheel", this.onWheel);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("blur", this.onReset);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onReset);
    }
  }

  private resolveProfile(): TrackpadProfile | null {
    return this.profile ?? this.opts.getProfile?.() ?? null;
  }

  private resolveSettings(): GestureSettings {
    const profile = this.resolveProfile();
    const s = this.opts.getSettings?.();
    return {
      sensitivity: Number(s?.sensitivity ?? 1.3) || 1.3,
      naturalScroll: s?.naturalScroll ?? profile?.natural_scroll ?? true,
      gestureFingers: s?.gestureFingers ?? "auto",
    };
  }

  private isDirectMode(): boolean {
    if (this.surface !== "screen") return false;
    return (this.opts.getTouchMode?.() ?? "trackpad") === "direct";
  }

  private isDragging(): boolean {
    return this.opts.getDragging?.() ?? this.localDragLock;
  }

  private setDragging(active: boolean): void {
    this.localDragLock = active;
    this.opts.setDragging?.(active);
  }

  private isOffline(): boolean {
    return this.opts.getConnected ? !this.opts.getConnected() : false;
  }

  private notifyOfflineThrottled(): void {
    const now = performance.now();
    if (now - this.lastOfflineHudAt >= OFFLINE_HUD_THROTTLE_MS) {
      this.lastOfflineHudAt = now;
      this.opts.onHud?.("Đang mất kết nối — đang thử lại…");
    }
  }

  private hud(key: string): void {
    if (!this.opts.onHud) return;
    const profile = this.resolveProfile();
    if (key === "launchpad" && profile?.launchpad_label) {
      this.opts.onHud(profile.launchpad_label);
      return;
    }
    this.opts.onHud(GESTURE_LABELS[key] ?? key);
  }

  private anchorPinch(touches: TouchList, pos: Point2D): void {
    const t0 = touches[0];
    const t1 = touches[1];
    if (!t0 || !t1) return;
    const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    const zs = this.opts.getZoomState?.() ?? { scale: 1, tx: 0, ty: 0 };
    this.pinchStartDist = Math.max(1, dist);
    this.pinchStartScale = zs.scale || 1;
    this.pinchStartMid = pos;
    this.pinchStartTx = zs.tx || 0;
    this.pinchStartTy = zs.ty || 0;
  }

  private schedulePinch(payload: PinchPayload): void {
    this.pendingPinch = payload;
    if (this.pinchRaf !== null) return;
    this.pinchRaf = requestAnimationFrame(() => {
      this.pinchRaf = null;
      const p = this.pendingPinch;
      this.pendingPinch = null;
      if (p) this.opts.onZoomChange?.(p);
    });
  }

  private flushPinch(): void {
    if (this.pinchRaf !== null) {
      cancelAnimationFrame(this.pinchRaf);
      this.pinchRaf = null;
    }
    const p = this.pendingPinch;
    this.pendingPinch = null;
    if (p) this.opts.onZoomChange?.(p);
  }

  private clearTimers(): void {
    if (this.dragGraceTimer !== null) {
      clearTimeout(this.dragGraceTimer);
      this.dragGraceTimer = null;
    }
    if (this.longPressTimer !== null) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }

  private cancelPendingSingleTap(): void {
    if (this.pendingSingleTapTimer !== null) {
      clearTimeout(this.pendingSingleTapTimer);
      this.pendingSingleTapTimer = null;
    }
  }

  private stopInertia(): void {
    if (this.inertiaRaf !== null) {
      cancelAnimationFrame(this.inertiaRaf);
      this.inertiaRaf = null;
    }
    this.scrollVelX = 0;
    this.scrollVelY = 0;
  }

  private resetTransientState(): void {
    this.stopInertia();
    this.clearTimers();
    this.cancelPendingSingleTap();
    if (this.threeFingerDragging || this.tapHoldDragging || this.directDragging) {
      this.threeFingerDragging = false;
      this.tapHoldDragging = false;
      this.directDragging = false;
      this.setDragging(false);
      this.send({ t: "up", btn: "left" });
    }
    this.maxFingers = 0;
    this.lastPos = null;
    this.startPos = null;
    this.startFingers = null;
    this.isScrolling = false;
    this.twoFingerTravel = 0;
    this.gestureFired = false;
    this.pinchZooming = false;
    this.longPressFired = false;
    this.doubleTapCandidate = false;
    this.doubleTapHoldActive = false;
    this.touchActive = false;
  }

  private flushPendingMoves({ reliable = false } = {}): void {
    if (this.flushRaf !== null) {
      cancelAnimationFrame(this.flushRaf);
      this.flushRaf = null;
    }
    if (this.pinchRaf !== null) {
      cancelAnimationFrame(this.pinchRaf);
      this.pinchRaf = null;
    }
    this.pendingPinch = null;
    const isDrag =
      reliable ||
      this.threeFingerDragging ||
      this.tapHoldDragging ||
      this.directDragging ||
      this.isDragging();

    if (Math.abs(this.pendingMoveX) >= 0.1 || Math.abs(this.pendingMoveY) >= 0.1) {
      this.send({
        t: "move",
        dx: Number(this.pendingMoveX.toFixed(2)),
        dy: Number(this.pendingMoveY.toFixed(2)),
        _reliable: isDrag,
      });
      this.pendingMoveX = 0;
      this.pendingMoveY = 0;
    }
    if (Math.abs(this.pendingScrollX) >= 1.0 || Math.abs(this.pendingScrollY) >= 1.0) {
      const sdx = Math.trunc(this.pendingScrollX);
      const sdy = Math.trunc(this.pendingScrollY);
      if (sdx !== 0 || sdy !== 0) {
        this.pendingScrollX -= sdx;
        this.pendingScrollY -= sdy;
        this.send({ t: "scroll", dx: sdx, dy: sdy });
      }
    }
  }

  private scheduleFlush(): void {
    if (this.flushRaf !== null) return;
    this.flushRaf = requestAnimationFrame(() => {
      this.flushRaf = null;
      this.flushPendingMoves({
        reliable:
          this.threeFingerDragging ||
          this.tapHoldDragging ||
          this.directDragging ||
          this.isDragging(),
      });
    });
  }

  private startInertia(): void {
    const profile = this.resolveProfile();
    if (profile?.momentum_scroll === false) return;
    if (Math.hypot(this.scrollVelX, this.scrollVelY) < 1.2) return;

    const step = () => {
      this.scrollVelX *= 0.94;
      this.scrollVelY *= 0.94;
      if (Math.hypot(this.scrollVelX, this.scrollVelY) < 0.35) {
        this.inertiaRaf = null;
        this.inertiaAccumX = 0;
        this.inertiaAccumY = 0;
        return;
      }
      this.inertiaAccumX += this.scrollVelX;
      this.inertiaAccumY += this.scrollVelY;
      const dx = Math.trunc(this.inertiaAccumX);
      const dy = Math.trunc(this.inertiaAccumY);
      if (dx !== 0 || dy !== 0) {
        this.inertiaAccumX -= dx;
        this.inertiaAccumY -= dy;
        this.send({ t: "scroll", dx, dy });
      }
      this.inertiaRaf = requestAnimationFrame(step);
    };
    this.inertiaRaf = requestAnimationFrame(step);
  }

  private emitMappedGesture(slot: string): boolean {
    const mapped = this.resolveProfile()?.gesture_map?.[slot];
    if (!mapped || mapped === "none" || mapped === "drag") return false;
    if (this.send({ t: "gesture", name: mapped })) {
      this.hud(mapped);
    }
    return true;
  }

  private sendMoveAbs(clientX: number, clientY: number): boolean {
    const coord = mapScreenCoords(clientX, clientY, this.opts.getScreenBox?.() ?? null);
    if (!coord) return false;
    return this.send({
      t: "move_abs",
      nx: Number(coord.nx.toFixed(4)),
      ny: Number(coord.ny.toFixed(4)),
    });
  }

  private sendClick(btn: MouseButton, count = 1): boolean {
    if (btn === "left" && this.isDragging()) {
      this.setDragging(false);
      this.threeFingerDragging = false;
      this.tapHoldDragging = false;
      this.directDragging = false;
      this.send({ t: "up", btn: "left" });
      return true;
    }
    const mods = this.opts.getMods?.() ?? [];
    const payload: ControlMessage = mods.length > 0 ? { t: "click", btn, count, mods } : { t: "click", btn, count };
    const ok = this.send(payload);
    if (ok) {
      if (mods.length > 0) this.opts.consumeMods?.();
      this.opts.onTapClick?.(btn);
    }
    return ok;
  }

  private isInteractiveTarget(target: EventTarget | null): boolean {
    return Boolean((target as Element | null)?.closest?.('button, a, input, select, textarea, [role="button"]'));
  }

  private handleWheel(e: WheelEvent): void {
    if (this.isOffline()) {
      this.notifyOfflineThrottled();
      return;
    }
    e.preventDefault();
    const { naturalScroll } = this.resolveSettings();
    const sign = naturalScroll ? -1 : 1;
    const dx = Math.round((e.deltaX || 0) * sign);
    const dy = Math.round((e.deltaY || 0) * sign);
    if (dx !== 0 || dy !== 0) {
      this.send({ t: "scroll", dx, dy });
    }
  }

  private handleTouchStart(e: TouchEvent): void {
    if (this.isInteractiveTarget(e.target)) return;
    this.touchActive = true;
    e.preventDefault();
    this.stopInertia();
    if (this.isOffline()) this.notifyOfflineThrottled();

    const touches = e.touches;
    const touchList = Array.from(touches);
    const count = touches.length;
    const now = performance.now();

    if (this.dragGraceTimer !== null && count === 3 && this.threeFingerDragging) {
      clearTimeout(this.dragGraceTimer);
      this.dragGraceTimer = null;
    }

    const isFresh = count === e.changedTouches.length && !this.threeFingerDragging;
    if (isFresh) {
      this.maxFingers = count;
      this.startTime = now;
      this.movedDist = 0;
      this.gestureFired = false;
      this.isScrolling = false;
      this.twoFingerTravel = 0;
      this.pendingScrollX = 0;
      this.pendingScrollY = 0;
      this.pinchZooming = false;
      this.longPressFired = false;
      this.doubleTapHoldActive = false;
      this.directDragging = false;
    } else if (count > this.maxFingers) {
      this.maxFingers = count;
      if (this.longPressTimer !== null) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
      }
      this.cancelPendingSingleTap();
    }

    const pos = avgPoint(touchList);
    this.startPos = pos;
    this.lastPos = pos;
    this.lastMoveTs = now;

    if (count === 1 && isFresh) {
      const withinDoubleTime = this.lastTapTime > 0 && now - this.lastTapTime <= DOUBLE_TAP_MS;
      const withinDoubleDist =
        this.lastTapPos !== null &&
        Math.hypot(pos.x - this.lastTapPos.x, pos.y - this.lastTapPos.y) <= DOUBLE_TAP_DIST_PX;

      if (this.isDirectMode()) {
        this.doubleTapCandidate = withinDoubleTime && withinDoubleDist;
        if (this.doubleTapCandidate) this.cancelPendingSingleTap();
        if (this.longPressTimer !== null) clearTimeout(this.longPressTimer);
        this.longPressTimer = setTimeout(() => {
          this.longPressTimer = null;
          if (!this.startPos || this.maxFingers !== 1 || this.movedDist > MOVE_SLOP_PX || this.directDragging) return;
          this.longPressFired = true;
          this.sendMoveAbs(this.startPos.x, this.startPos.y);
          if (this.sendClick("right", 1)) {
            vibrateLight();
            this.hud("right_click");
          }
        }, LONG_PRESS_MS);
      } else {
        this.doubleTapCandidate = this.lastTapTime > 0 && now - this.lastTapTime <= DOUBLE_TAP_HOLD_MS;
        if (this.doubleTapCandidate) this.cancelPendingSingleTap();
      }
    }

    if (count > 1) {
      this.cancelPendingSingleTap();
      if (this.longPressTimer !== null) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
      }
      this.startSpread = avgSpread(touchList, pos);
      this.gestureFired = false;
      if (count === 2 && touches[0] && touches[1]) {
        this.startFingers = [
          { x: touches[0].clientX, y: touches[0].clientY },
          { x: touches[1].clientX, y: touches[1].clientY },
        ];
        this.anchorPinch(touches, pos);
        this.isScrolling = false;
        this.twoFingerTravel = 0;
      } else {
        this.startFingers = null;
      }
    } else {
      this.startFingers = null;
    }
  }

  private handleTouchMove(e: TouchEvent): void {
    if (!this.touchActive || !this.lastPos || !this.startPos) return;
    e.preventDefault();
    const touches = e.touches;
    const touchList = Array.from(touches);
    const count = touches.length;

    const now = performance.now();
    const dt = Math.max(8, now - this.lastMoveTs);
    const pos = avgPoint(touchList);
    const rawDx = pos.x - this.lastPos.x;
    const rawDy = pos.y - this.lastPos.y;
    const totalDx = pos.x - this.startPos.x;
    const totalDy = pos.y - this.startPos.y;
    const settings = this.resolveSettings();
    const profile = this.resolveProfile();
    const elapsed = now - this.startTime;

    this.movedDist += Math.hypot(rawDx, rawDy);
    this.lastPos = pos;
    this.lastMoveTs = now;

    if (this.surface === "screen" && count === 2 && this.maxFingers === 2 && this.opts.onZoomChange) {
      const t0 = touches[0];
      const t1 = touches[1];
      if (!t0 || !t1 || !this.pinchStartMid) return;
      this.pinchZooming = true;
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      const rawScale = Math.max(
        0.4,
        Math.min(9, this.pinchStartScale * (dist / Math.max(10, this.pinchStartDist))),
      );
      this.schedulePinch({
        scale: rawScale,
        startMid: this.pinchStartMid,
        curMid: pos,
        startScale: this.pinchStartScale,
        startTx: this.pinchStartTx,
        startTy: this.pinchStartTy,
        live: true,
      });
      return;
    }

    if (this.isDirectMode()) {
      if (count === 1 && this.maxFingers === 1) {
        if (this.movedDist > MOVE_SLOP_PX && this.longPressTimer !== null) {
          clearTimeout(this.longPressTimer);
          this.longPressTimer = null;
        }
        if (this.longPressFired) return;
        if (!this.directDragging && elapsed >= HOLD_DRAG_MS && this.movedDist > MOVE_SLOP_PX) {
          this.directDragging = true;
          this.sendMoveAbs(this.startPos.x, this.startPos.y);
          const mods = this.opts.getMods?.() ?? [];
          const payload: ControlMessage = mods.length > 0 ? { t: "down", btn: "left", mods } : { t: "down", btn: "left" };
          if (this.send(payload)) {
            this.setDragging(true);
            if (mods.length > 0) this.opts.consumeMods?.();
            this.hud("drag_start");
          }
        }
        if (this.directDragging) {
          this.sendMoveAbs(pos.x, pos.y);
          return;
        }
        const zs = this.opts.getZoomState?.();
        if (zs && zs.scale > 1.02 && this.opts.onPanChange && this.movedDist > 4) {
          this.opts.onPanChange({ dx: rawDx, dy: rawDy });
        }
      }
      return;
    }

    if (count === 1 && this.maxFingers === 1) {
      if (this.doubleTapCandidate && !this.doubleTapHoldActive && this.movedDist > 6) {
        this.doubleTapHoldActive = true;
        this.tapHoldDragging = true;
        this.flushPendingMoves({ reliable: true });
        const mods = this.opts.getMods?.() ?? [];
        const payload: ControlMessage = mods.length > 0 ? { t: "down", btn: "left", mods } : { t: "down", btn: "left" };
        if (this.send(payload)) {
          this.setDragging(true);
          if (mods.length > 0) this.opts.consumeMods?.();
          this.hud("drag_start");
        }
      }
      const accel = accelerate({ dx: rawDx, dy: rawDy }, settings.sensitivity);
      this.pendingMoveX += accel.dx;
      this.pendingMoveY += accel.dy;
      this.scheduleFlush();
      return;
    }

    if (count === 2 && this.maxFingers === 2) {
      const spread = avgSpread(touchList, pos);
      const spreadDelta = spread - this.startSpread;
      this.twoFingerTravel += Math.hypot(rawDx, rawDy);

      if (!this.isScrolling && this.twoFingerTravel > 16 && Math.abs(spreadDelta) < 28) {
        this.isScrolling = true;
      }

      if (!this.isScrolling && !this.gestureFired && Math.abs(spreadDelta) > 65 && this.startFingers) {
        const t0 = touches[0];
        const t1 = touches[1];
        if (t0 && t1) {
          const v1x = t0.clientX - this.startFingers[0].x;
          const v1y = t0.clientY - this.startFingers[0].y;
          const v2x = t1.clientX - this.startFingers[1].x;
          const v2y = t1.clientY - this.startFingers[1].y;
          const dot = v1x * v2x + v1y * v2y;
          if (Math.hypot(v1x, v1y) >= 22 && Math.hypot(v2x, v2y) >= 22 && dot < 0) {
            this.gestureFired = true;
            const g = spreadDelta > 0 ? "zoom_in" : "zoom_out";
            if (this.send({ t: "gesture", name: g })) this.hud(g);
            return;
          }
        }
      }

      const sign = settings.naturalScroll ? 1 : -1;
      const sx = rawDx * 1.45 * sign;
      const sy = rawDy * 1.45 * sign;
      const scaleToFrame = 16.0 / dt;
      this.scrollVelX = sx * scaleToFrame * 0.65 + this.scrollVelX * 0.35;
      this.scrollVelY = sy * scaleToFrame * 0.65 + this.scrollVelY * 0.35;
      this.pendingScrollX += sx;
      this.pendingScrollY += sy;
      this.scheduleFlush();
      return;
    }

    const swipePref = settings.gestureFingers;
    const useThreeFingerDrag =
      count === 3 && this.maxFingers === 3 && Boolean(profile?.three_finger_drag) && swipePref !== "3";

    if (useThreeFingerDrag) {
      if (!this.threeFingerDragging && this.movedDist > 2) {
        this.threeFingerDragging = true;
        this.flushPendingMoves({ reliable: true });
        const mods = this.opts.getMods?.() ?? [];
        const payload: ControlMessage = mods.length > 0 ? { t: "down", btn: "left", mods } : { t: "down", btn: "left" };
        if (this.send(payload)) {
          this.setDragging(true);
          if (mods.length > 0) this.opts.consumeMods?.();
        }
        this.hud("drag_start");
      }
      if (this.threeFingerDragging) {
        const accel = accelerate({ dx: rawDx, dy: rawDy }, settings.sensitivity);
        this.pendingMoveX += accel.dx;
        this.pendingMoveY += accel.dy;
        this.scheduleFlush();
      }
      return;
    }

    if ((count >= 3 || this.maxFingers >= 3) && !this.gestureFired) {
      const spread = avgSpread(touchList, pos);
      const spreadDelta = spread - this.startSpread;
      const effectiveCount = Math.max(count, Math.min(4, this.maxFingers));
      const swipeThreshold = effectiveCount === 4 ? 38 : 44;
      const mapCount =
        effectiveCount === 3 && swipePref === "3" && profile?.three_finger_drag ? 4 : effectiveCount;

      if (effectiveCount >= 4 && count >= 4 && Math.abs(spreadDelta) > 48) {
        this.gestureFired = true;
        this.emitMappedGesture(spreadDelta > 0 ? "4_spread" : "4_pinch");
        return;
      }
      if (Math.abs(totalDx) > swipeThreshold && Math.abs(totalDx) > Math.abs(totalDy) * 1.25) {
        this.gestureFired = true;
        this.emitMappedGesture(`${mapCount}_swipe_${totalDx < 0 ? "left" : "right"}`);
        return;
      }
      if (Math.abs(totalDy) > swipeThreshold && Math.abs(totalDy) > Math.abs(totalDx) * 1.25) {
        this.gestureFired = true;
        this.emitMappedGesture(`${mapCount}_swipe_${totalDy < 0 ? "up" : "down"}`);
      }
    }
  }

  private handleTouchCancel(e: TouchEvent): void {
    if (!this.touchActive) return;
    e.preventDefault();
    this.touchActive = false;
    this.stopInertia();
    this.clearTimers();
    this.cancelPendingSingleTap();
    this.flushPendingMoves({ reliable: true });
    if (this.pinchZooming) {
      this.flushPinch();
      this.opts.onZoomEnd?.();
    }
    if (this.threeFingerDragging || this.tapHoldDragging || this.directDragging) {
      this.threeFingerDragging = false;
      this.tapHoldDragging = false;
      this.directDragging = false;
      this.setDragging(false);
      this.send({ t: "up", btn: "left" });
      this.hud("drag_end");
    }
    this.finishTouch();
  }

  private handleTouchEnd(e: TouchEvent): void {
    if (!this.touchActive) return;
    e.preventDefault();
    const remaining = e.touches.length;
    const elapsed = performance.now() - this.startTime;
    const profile = this.resolveProfile();

    if (remaining > 0) {
      const pos = avgPoint(Array.from(e.touches));
      this.lastPos = pos;
      if (this.maxFingers < 3) this.startPos = pos;
      if (this.surface === "screen" && remaining === 2 && this.opts.onZoomChange) {
        this.anchorPinch(e.touches, pos);
      } else if (this.surface === "screen" && remaining < 2 && this.pinchZooming) {
        this.flushPinch();
        this.opts.onZoomEnd?.();
      }
      return;
    }

    if (this.longPressTimer !== null) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }

    if (this.directDragging) {
      this.directDragging = false;
      this.setDragging(false);
      this.send({ t: "up", btn: "left" });
      this.hud("drag_end");
      this.finishTouch();
      return;
    }

    if (this.tapHoldDragging) {
      this.flushPendingMoves({ reliable: true });
      this.tapHoldDragging = false;
      this.doubleTapHoldActive = false;
      this.doubleTapCandidate = false;
      this.setDragging(false);
      this.send({ t: "up", btn: "left" });
      this.hud("drag_end");
      this.finishTouch();
      return;
    }

    this.flushPendingMoves({ reliable: this.threeFingerDragging || this.isDragging() });

    if (this.threeFingerDragging) {
      this.dragGraceTimer = setTimeout(() => {
        this.threeFingerDragging = false;
        this.dragGraceTimer = null;
        this.flushPendingMoves({ reliable: true });
        this.setDragging(false);
        this.send({ t: "up", btn: "left" });
        this.hud("drag_end");
      }, 140);
      this.finishTouch();
      return;
    }

    if (this.surface === "screen" && (this.pinchZooming || this.maxFingers === 2)) {
      const now = performance.now();
      const isQuick2fTap = !this.pinchZooming && this.maxFingers === 2 && elapsed < 220 && this.movedDist < 12;
      this.flushPinch();
      if (isQuick2fTap && this.opts.onZoomToggle) {
        if (this.last2fTapAt > 0 && now - this.last2fTapAt <= 320) {
          this.last2fTapAt = 0;
          this.opts.onZoomToggle(this.pinchStartMid ?? this.startPos);
        } else {
          this.last2fTapAt = now;
        }
      } else {
        this.opts.onZoomEnd?.();
      }
      this.finishTouch();
      return;
    }

    if (this.longPressFired) {
      this.finishTouch();
      return;
    }

    const delayTap = this.opts.delaySingleTap ?? true;
    if (this.isDirectMode()) {
      if (!this.pinchZooming && this.maxFingers === 1 && elapsed < 280 && this.movedDist < 12 && this.startPos) {
        const tapPos = { ...this.startPos };
        if (this.doubleTapCandidate) {
          this.cancelPendingSingleTap();
          this.lastTapTime = 0;
          this.lastTapPos = null;
          this.sendMoveAbs(tapPos.x, tapPos.y);
          this.sendClick("left", 2);
        } else {
          this.lastTapTime = performance.now();
          this.lastTapPos = tapPos;
          if (delayTap) {
            this.cancelPendingSingleTap();
            this.pendingSingleTapTimer = setTimeout(() => {
              this.pendingSingleTapTimer = null;
              this.lastTapTime = 0;
              this.lastTapPos = null;
              this.sendMoveAbs(tapPos.x, tapPos.y);
              this.sendClick("left", 1);
            }, DOUBLE_TAP_MS);
          } else {
            this.sendMoveAbs(tapPos.x, tapPos.y);
            this.sendClick("left", 1);
          }
        }
      }
      this.finishTouch();
      return;
    }

    if (!this.gestureFired && elapsed < 260 && this.movedDist < 12) {
      if (this.maxFingers === 1 && (profile?.tap_to_click ?? true)) {
        const now = performance.now();
        const isDouble = this.doubleTapCandidate || (this.lastTapTime > 0 && now - this.lastTapTime < 280);
        if (isDouble) {
          this.cancelPendingSingleTap();
          this.lastTapTime = 0;
          this.lastTapPos = null;
          this.sendClick("left", 2);
        } else {
          this.lastTapTime = now;
          this.lastTapPos = this.startPos ? { ...this.startPos } : null;
          if (delayTap) {
            this.cancelPendingSingleTap();
            this.pendingSingleTapTimer = setTimeout(() => {
              this.pendingSingleTapTimer = null;
              this.lastTapTime = 0;
              this.lastTapPos = null;
              this.sendClick("left", 1);
            }, 260);
          } else {
            this.sendClick("left", 1);
          }
        }
      } else if (this.maxFingers === 2 && (profile?.two_finger_right_click ?? true)) {
        if (this.sendClick("right", 1)) this.hud("right_click");
      } else if (this.maxFingers === 3) {
        this.emitMappedGesture("3_tap");
      }
    } else if (this.maxFingers === 2 && !this.gestureFired) {
      this.startInertia();
    }

    this.finishTouch();
  }

  private finishTouch(): void {
    this.maxFingers = 0;
    this.lastPos = null;
    this.startFingers = null;
    this.isScrolling = false;
    this.twoFingerTravel = 0;
    this.gestureFired = false;
    this.pinchZooming = false;
    this.longPressFired = false;
    this.doubleTapCandidate = false;
    this.doubleTapHoldActive = false;
    this.touchActive = false;
  }
}

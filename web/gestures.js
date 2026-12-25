/**
 * Multi-touch trackpad gesture recognizer (1-4 fingers) synced to macOS profile.
 * Supports macOS-like pointer acceleration, natural scrolling, inertia/momentum,
 * three-finger drag with grace period, reliable ordered drag moves, and HUD feedback.
 */

const GESTURE_LABELS = {
  mission_control: "Mission Control",
  app_expose: "App Exposé",
  space_left: "Space ←",
  space_right: "Space →",
  show_desktop: "Màn hình nền",
  launchpad: "Ứng dụng",
  lookup: "Tra cứu",
  nav_back: "Quay lại",
  nav_forward: "Đi tới",
  zoom_in: "Phóng to",
  zoom_out: "Thu nhỏ",
  drag_start: "Kéo 3 ngón",
  drag_end: "Thả",
  right_click: "Chuột phải",
};

function accelerate(delta, sensitivity) {
  const mag = Math.hypot(delta.dx, delta.dy);
  if (mag < 0.01) return { dx: 0, dy: 0 };
  const gain = sensitivity * (0.85 + Math.min(2.4, Math.pow(mag, 0.55) * 0.28));
  return { dx: delta.dx * gain, dy: delta.dy * gain };
}

function avgPoint(touches) {
  let x = 0;
  let y = 0;
  for (let i = 0; i < touches.length; i++) {
    x += touches[i].clientX;
    y += touches[i].clientY;
  }
  return { x: x / touches.length, y: y / touches.length };
}

function avgSpread(touches, center) {
  let sum = 0;
  for (let i = 0; i < touches.length; i++) {
    sum += Math.hypot(touches[i].clientX - center.x, touches[i].clientY - center.y);
  }
  return sum / touches.length;
}

export class TrackpadGestureEngine {
  constructor(element, { send, onHud, getProfile, getSettings, onTapClick }) {
    this.el = element;
    this.send = send;
    this.onHud = onHud;
    this.getProfile = getProfile;
    this.getSettings = getSettings;
    this.onTapClick = onTapClick;

    this.maxFingers = 0;
    this.startTime = 0;
    this.startPos = null;
    this.lastPos = null;
    this.lastSpread = 0;
    this.startSpread = 0;
    this.movedDist = 0;
    this.gestureFired = false;
    this.isScrolling = false;
    this.twoFingerTravel = 0;
    this.startFingers = null;

    this.lastTapTime = 0;
    this.threeFingerDragging = false;
    this.dragGraceTimer = null;
    this.dragLock = false;

    // Velocity & inertia scrolling (preserve fractional pixels for slow smooth scroll)
    this.scrollVelX = 0;
    this.scrollVelY = 0;
    this.inertiaAccumX = 0;
    this.inertiaAccumY = 0;
    this.lastMoveTs = 0;
    this.inertiaRaf = null;

    // Batch move deltas on requestAnimationFrame (60-120Hz)
    this.pendingMoveX = 0;
    this.pendingMoveY = 0;
    this.pendingScrollX = 0;
    this.pendingScrollY = 0;
    this.flushRaf = null;

    this._onStart = this.onTouchStart.bind(this);
    this._onMove = this.onTouchMove.bind(this);
    this._onEnd = this.onTouchEnd.bind(this);
    this._onCancel = this.onTouchCancel.bind(this);
    this._onResetState = () => this._resetTransientState();

    this.el.addEventListener("touchstart", this._onStart, { passive: false });
    this.el.addEventListener("touchmove", this._onMove, { passive: false });
    this.el.addEventListener("touchend", this._onEnd, { passive: false });
    this.el.addEventListener("touchcancel", this._onCancel, { passive: false });
    if (typeof window !== "undefined") {
      window.addEventListener("blur", this._onResetState);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this._onResetState);
    }
  }

  _resetTransientState() {
    this.stopInertia();
    if (this.dragGraceTimer) {
      clearTimeout(this.dragGraceTimer);
      this.dragGraceTimer = null;
    }
    if (this.threeFingerDragging) {
      this.threeFingerDragging = false;
      this.send({ t: "up", btn: "left" });
    }
    this.maxFingers = 0;
    this.lastPos = null;
    this.startFingers = null;
    this.isScrolling = false;
    this.twoFingerTravel = 0;
    this.gestureFired = false;
  }

  destroy() {
    this.stopInertia();
    if (this.flushRaf) cancelAnimationFrame(this.flushRaf);
    if (this.dragGraceTimer) clearTimeout(this.dragGraceTimer);
    this.el.removeEventListener("touchstart", this._onStart);
    this.el.removeEventListener("touchmove", this._onMove);
    this.el.removeEventListener("touchend", this._onEnd);
    this.el.removeEventListener("touchcancel", this._onCancel);
    if (typeof window !== "undefined") {
      window.removeEventListener("blur", this._onResetState);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this._onResetState);
    }
  }

  setDragLock(enabled) {
    this.flushPendingMoves({ reliable: true });
    this.dragLock = enabled;
    if (enabled) {
      return this.send({ t: "down", btn: "left" });
    }
    return this.send({ t: "up", btn: "left" });
  }

  hud(key) {
    if (!this.onHud) return;
    const profile = this.getProfile();
    if (key === "launchpad" && profile?.launchpad_label) {
      this.onHud(profile.launchpad_label);
      return;
    }
    this.onHud(GESTURE_LABELS[key] || key);
  }

  stopInertia() {
    if (this.inertiaRaf) {
      cancelAnimationFrame(this.inertiaRaf);
      this.inertiaRaf = null;
    }
    this.scrollVelX = 0;
    this.scrollVelY = 0;
  }

  flushPendingMoves({ reliable = false } = {}) {
    if (this.flushRaf) {
      cancelAnimationFrame(this.flushRaf);
      this.flushRaf = null;
    }
    if (Math.abs(this.pendingMoveX) >= 0.1 || Math.abs(this.pendingMoveY) >= 0.1) {
      this.send({
        t: "move",
        dx: Number(this.pendingMoveX.toFixed(2)),
        dy: Number(this.pendingMoveY.toFixed(2)),
        _reliable: reliable || this.threeFingerDragging || this.dragLock,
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
        this.send({
          t: "scroll",
          dx: sdx,
          dy: sdy,
        });
      }
    }
  }

  scheduleFlush() {
    if (this.flushRaf) return;
    this.flushRaf = requestAnimationFrame(() => {
      this.flushRaf = null;
      this.flushPendingMoves({
        reliable: this.threeFingerDragging || this.dragLock,
      });
    });
  }

  startInertia() {
    const profile = this.getProfile();
    if (profile && profile.momentum_scroll === false) return;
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

  emitMappedGesture(slot) {
    const profile = this.getProfile();
    const mapped = profile?.gesture_map?.[slot];
    if (!mapped || mapped === "none" || mapped === "drag") return false;
    if (this.send({ t: "gesture", name: mapped })) {
      this.hud(mapped);
    }
    return true;
  }

  onTouchStart(e) {
    e.preventDefault();
    this.stopInertia();

    const touches = e.touches;
    const count = touches.length;
    const now = performance.now();

    if (this.dragGraceTimer && count === 3 && this.threeFingerDragging) {
      clearTimeout(this.dragGraceTimer);
      this.dragGraceTimer = null;
    }

    const changedCount = e.changedTouches?.length ?? count;
    if (count === changedCount && !this.threeFingerDragging) {
      // Fresh gesture starting from 0 fingers (recovers cleanly if iOS dropped an earlier touchend).
      this.maxFingers = count;
      this.startTime = now;
      this.movedDist = 0;
      this.gestureFired = false;
      this.isScrolling = false;
      this.twoFingerTravel = 0;
      this.pendingScrollX = 0;
      this.pendingScrollY = 0;
    } else if (count > this.maxFingers) {
      this.maxFingers = count;
    }

    const pos = avgPoint(touches);
    this.startPos = pos;
    this.lastPos = pos;
    this.lastMoveTs = now;

    if (count > 1) {
      this.startSpread = avgSpread(touches, pos);
      this.lastSpread = this.startSpread;
      this.gestureFired = false;
      if (count === 2) {
        this.startFingers = [
          { x: touches[0].clientX, y: touches[0].clientY },
          { x: touches[1].clientX, y: touches[1].clientY },
        ];
        this.isScrolling = false;
        this.twoFingerTravel = 0;
      } else {
        this.startFingers = null;
      }
    } else {
      this.startFingers = null;
    }
  }

  onTouchMove(e) {
    e.preventDefault();
    const touches = e.touches;
    const count = touches.length;
    if (!this.lastPos) return;

    const now = performance.now();
    const dt = Math.max(8, now - this.lastMoveTs);
    const pos = avgPoint(touches);
    const rawDx = pos.x - this.lastPos.x;
    const rawDy = pos.y - this.lastPos.y;
    const totalDx = pos.x - this.startPos.x;
    const totalDy = pos.y - this.startPos.y;
    const settings = this.getSettings();
    const profile = this.getProfile();

    this.movedDist += Math.hypot(rawDx, rawDy);
    this.lastPos = pos;
    this.lastMoveTs = now;

    if (count === 1 && this.maxFingers === 1) {
      const accel = accelerate({ dx: rawDx, dy: rawDy }, settings.sensitivity);
      this.pendingMoveX += accel.dx;
      this.pendingMoveY += accel.dy;
      this.scheduleFlush();
      return;
    }

    if (count === 2 && this.maxFingers === 2) {
      const spread = avgSpread(touches, pos);
      const spreadDelta = spread - this.startSpread;
      this.twoFingerTravel += Math.hypot(rawDx, rawDy);

      // Lock into scrolling once parallel drag exceeds 16px so natural drift never zooms.
      if (!this.isScrolling && this.twoFingerTravel > 16 && Math.abs(spreadDelta) < 28) {
        this.isScrolling = true;
      }

      // Only trigger Cmd+/Cmd- zoom on large (>65px radius = >130px separation) symmetric pinch/spread.
      let isSymmetricPinch = false;
      if (
        !this.isScrolling &&
        !this.gestureFired &&
        Math.abs(spreadDelta) > 65 &&
        this.startFingers?.length === 2
      ) {
        const v1x = touches[0].clientX - this.startFingers[0].x;
        const v1y = touches[0].clientY - this.startFingers[0].y;
        const v2x = touches[1].clientX - this.startFingers[1].x;
        const v2y = touches[1].clientY - this.startFingers[1].y;
        const m1 = Math.hypot(v1x, v1y);
        const m2 = Math.hypot(v2x, v2y);
        const dot = v1x * v2x + v1y * v2y;
        isSymmetricPinch = m1 >= 22 && m2 >= 22 && dot < 0;
      }

      if (isSymmetricPinch) {
        this.gestureFired = true;
        const g = spreadDelta > 0 ? "zoom_in" : "zoom_out";
        if (this.send({ t: "gesture", name: g })) {
          this.hud(g);
        }
        return;
      }

      // Natural scroll direction matches macOS setting (or user override); never auto-trigger Cmd+[ / Cmd+]
      const natural = settings.naturalScroll ?? (profile ? profile.natural_scroll : true);
      const sign = natural ? 1 : -1;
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

    const swipePref = settings.gestureFingers || "auto";
    const useThreeFingerDrag =
      count === 3 && this.maxFingers === 3 && profile?.three_finger_drag && swipePref !== "3";

    if (useThreeFingerDrag) {
      if (!this.threeFingerDragging && this.movedDist > 2) {
        this.threeFingerDragging = true;
        this.flushPendingMoves({ reliable: true });
        this.send({ t: "down", btn: "left" });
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

    if ((count === 3 || count === 4 || this.maxFingers >= 3) && !this.gestureFired) {
      const spread = avgSpread(touches, pos);
      const spreadDelta = spread - this.startSpread;
      const effectiveCount = Math.max(count, Math.min(4, this.maxFingers));
      const swipeThreshold = effectiveCount === 4 ? 38 : 44;
      // Map 3-finger swipes cleanly to the active system gesture slot when user chooses 3-finger gestures.
      const mapCount =
        effectiveCount === 3 && swipePref === "3" && profile?.three_finger_drag ? 4 : effectiveCount;

      if (effectiveCount >= 4 && count >= 4 && Math.abs(spreadDelta) > 48) {
        this.gestureFired = true;
        const slot = spreadDelta > 0 ? "4_spread" : "4_pinch";
        this.emitMappedGesture(slot);
        return;
      }

      if (Math.abs(totalDx) > swipeThreshold && Math.abs(totalDx) > Math.abs(totalDy) * 1.25) {
        this.gestureFired = true;
        const dir = totalDx < 0 ? "left" : "right";
        this.emitMappedGesture(`${mapCount}_swipe_${dir}`);
        return;
      }

      if (Math.abs(totalDy) > swipeThreshold && Math.abs(totalDy) > Math.abs(totalDx) * 1.25) {
        this.gestureFired = true;
        const dir = totalDy < 0 ? "up" : "down";
        this.emitMappedGesture(`${mapCount}_swipe_${dir}`);
      }
    }
  }

  onTouchCancel(e) {
    e.preventDefault();
    this.stopInertia();
    if (this.dragGraceTimer) {
      clearTimeout(this.dragGraceTimer);
      this.dragGraceTimer = null;
    }
    this.flushPendingMoves({ reliable: true });
    if (this.threeFingerDragging) {
      this.threeFingerDragging = false;
      this.send({ t: "up", btn: "left" });
      this.hud("drag_end");
    }
    this.maxFingers = 0;
    this.lastPos = null;
    this.startFingers = null;
    this.isScrolling = false;
    this.twoFingerTravel = 0;
    this.gestureFired = false;
  }

  onTouchEnd(e) {
    e.preventDefault();
    const remaining = e.touches.length;
    const elapsed = performance.now() - this.startTime;
    const profile = this.getProfile();

    if (remaining > 0) {
      // Re-anchor lastPos so lifting one finger never causes a cursor jump,
      // while preserving startPos for 3/4-finger swipe distance checks.
      const pos = avgPoint(e.touches);
      this.lastPos = pos;
      if (this.maxFingers < 3) {
        this.startPos = pos;
      }
      return;
    }

    if (remaining === 0) {
      const isDragging = this.threeFingerDragging || this.dragLock;
      this.flushPendingMoves({ reliable: isDragging });
      if (this.threeFingerDragging) {
        // Short grace period (140ms) matching macOS three-finger drag lift/re-touch.
        this.dragGraceTimer = setTimeout(() => {
          this.threeFingerDragging = false;
          this.dragGraceTimer = null;
          this.flushPendingMoves({ reliable: true });
          this.send({ t: "up", btn: "left" });
          this.hud("drag_end");
        }, 140);
      } else if (!this.gestureFired && elapsed < 260 && this.movedDist < 12) {
        if (this.maxFingers === 1 && (profile?.tap_to_click ?? true)) {
          const now = performance.now();
          const isDouble = this.lastTapTime > 0 && now - this.lastTapTime < 280;
          this.lastTapTime = isDouble ? 0 : now;
          this.send({ t: "click", btn: "left", count: isDouble ? 2 : 1 });
          this.onTapClick?.("left");
        } else if (this.maxFingers === 2 && (profile?.two_finger_right_click ?? true)) {
          if (this.send({ t: "click", btn: "right", count: 1 })) {
            this.hud("right_click");
          }
        } else if (this.maxFingers === 3) {
          this.emitMappedGesture("3_tap");
        }
      } else if (this.maxFingers === 2 && !this.gestureFired) {
        this.startInertia();
      }

      this.maxFingers = 0;
      this.lastPos = null;
      this.gestureFired = false;
    }
  }
}

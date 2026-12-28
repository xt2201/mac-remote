/**
 * Unified multi-touch gesture & pointer physics engine for both the Trackpad
 * surface and the Live Screen surface (direct & trackpad touch modes).
 * Shares identical acceleration, sensitivity, naturalScroll, inertia, and drag state.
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
  drag_start: "Kéo thả",
  drag_end: "Thả",
  right_click: "Chuột phải",
};

const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_DIST_PX = 18;
const DOUBLE_TAP_HOLD_MS = 260;
const LONG_PRESS_MS = 420;
const HOLD_DRAG_MS = 220;
const MOVE_SLOP_PX = 8;
const OFFLINE_HUD_THROTTLE_MS = 1500;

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

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function mapScreenCoords(clientX, clientY, box) {
  if (!box) return null;
  const drawW = box.drawW ?? box.width ?? 0;
  const drawH = box.drawH ?? box.height ?? 0;
  const left = box.imgLeft ?? (box.left ?? 0) + (box.offX ?? 0);
  const top = box.imgTop ?? (box.top ?? 0) + (box.offY ?? 0);
  if (drawW <= 0 || drawH <= 0) return null;
  return {
    nx: clamp01((clientX - left) / drawW),
    ny: clamp01((clientY - top) / drawH),
  };
}

export class UnifiedGestureEngine {
  constructor(options = {}) {
    const {
      element,
      surface = "trackpad",
      store = null,
      send = () => false,
      onHud = null,
      onZoomChange = null,
      onZoomEnd = null,
      onZoomToggle = null,
      onPanChange = null,
      getScreenBox = null,
      getZoomState = null,
      getTouchMode = null,
      getConnected = null,
      onClickButton = null,
      onTapClick = null,
      getMods = null,
      consumeMods = null,
      syncDrag = null,
      getProfile = null,
      getSettings = null,
      sensitivity = null,
      naturalScroll = null,
      gestureFingers = null,
      delaySingleTap = true,
    } = options;

    this.el = element;
    this.surface = surface;
    this.store = store;
    this.send = send;
    this.onHud = onHud;
    this.onZoomChange = onZoomChange;
    this.onZoomEnd = onZoomEnd;
    this.onZoomToggle = onZoomToggle;
    this.onPanChange = onPanChange;
    this.getScreenBox = getScreenBox;
    this.getZoomState = getZoomState;
    this.getTouchMode = getTouchMode;
    this.getConnected = getConnected;
    this.onClickButton = onClickButton;
    this.onTapClick = onTapClick;
    this.getMods = getMods;
    this.consumeMods = consumeMods;
    this.syncDragCb = syncDrag;
    this.getProfile = getProfile || (() => this.store?.getState().trackpadProfile || null);
    this.getSettings = getSettings;
    this._sensitivity = sensitivity;
    this._naturalScroll = naturalScroll;
    this._gestureFingers = gestureFingers;
    this.delaySingleTap = Boolean(delaySingleTap);

    this._profile = null;
    this._dragLock = false;
    this.threeFingerDragging = false;
    this.tapHoldDragging = false;
    this.directDragging = false;

    this.maxFingers = 0;
    this.startTime = 0;
    this.startPos = null;
    this.lastPos = null;
    this.startSpread = 0;
    this.lastSpread = 0;
    this.movedDist = 0;
    this.gestureFired = false;
    this.isScrolling = false;
    this.twoFingerTravel = 0;
    this.startFingers = null;
    this.pinchZooming = false;
    this.pinchStartScale = 1;
    this.pinchStartDist = 0;
    this.pinchStartMid = null;
    this.pinchStartTx = 0;
    this.pinchStartTy = 0;
    this._pendingPinch = null;
    this._pinchRaf = null;
    this._last2fTapAt = 0;

    this.lastTapTime = 0;
    this.lastTapPos = null;
    this.pendingSingleTapTimer = null;
    this.doubleTapCandidate = false;
    this.doubleTapHoldActive = false;
    this.longPressTimer = null;
    this.longPressFired = false;
    this.dragGraceTimer = null;
    this._lastOfflineHudAt = -Infinity;

    // Velocity & inertia scrolling
    this.scrollVelX = 0;
    this.scrollVelY = 0;
    this.inertiaAccumX = 0;
    this.inertiaAccumY = 0;
    this.lastMoveTs = 0;
    this.inertiaRaf = null;

    // Batched move & scroll deltas
    this.pendingMoveX = 0;
    this.pendingMoveY = 0;
    this.pendingScrollX = 0;
    this.pendingScrollY = 0;
    this.flushRaf = null;
    this._touchActive = false;

    this._onStart = this.onTouchStart.bind(this);
    this._onMove = this.onTouchMove.bind(this);
    this._onEnd = this.onTouchEnd.bind(this);
    this._onCancel = this.onTouchCancel.bind(this);
    this._onWheel = this.onWheel.bind(this);
    this._onResetState = () => this._resetTransientState();

    if (this.el?.addEventListener) {
      this.el.addEventListener("touchstart", this._onStart, { passive: false });
      this.el.addEventListener("touchmove", this._onMove, { passive: false });
      this.el.addEventListener("touchend", this._onEnd, { passive: false });
      this.el.addEventListener("touchcancel", this._onCancel, { passive: false });
      this.el.addEventListener("wheel", this._onWheel, { passive: false });
    }
    if (typeof window !== "undefined" && window.addEventListener) {
      window.addEventListener("blur", this._onResetState);
    }
    if (typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("visibilitychange", this._onResetState);
    }
  }

  get dragLock() {
    return this._isDragging();
  }

  set dragLock(val) {
    this.syncDrag(val);
  }

  setProfile(profile) {
    this._profile = profile;
  }

  _resolveProfile() {
    return this._profile || this.getProfile?.() || this.store?.getState().trackpadProfile || null;
  }

  _resolveSettings() {
    const custom = this.getSettings?.() || {};
    const st = this.store?.getState() || {};
    const profile = this._resolveProfile();
    const sensitivity = custom.sensitivity ?? this._sensitivity ?? st.sensitivity ?? 1.3;
    const naturalScroll =
      custom.naturalScroll ??
      this._naturalScroll ??
      st.naturalScroll ??
      (profile ? profile.natural_scroll : true);
    const gestureFingers = custom.gestureFingers ?? this._gestureFingers ?? st.gestureFingers ?? "auto";
    return {
      sensitivity: Number(sensitivity) || 1.3,
      naturalScroll: naturalScroll !== false,
      gestureFingers,
    };
  }

  _isDirectMode() {
    if (this.surface !== "screen") return false;
    const mode = this.getTouchMode?.() ?? this.store?.getState().screenTouchMode ?? "trackpad";
    return mode === "direct";
  }

  _anchorPinch(touches, pos) {
    const dist = Math.hypot(
      touches[1].clientX - touches[0].clientX,
      touches[1].clientY - touches[0].clientY
    );
    const zs = this.getZoomState?.() || { scale: 1, tx: 0, ty: 0 };
    this.pinchStartDist = Math.max(1, dist);
    this.pinchStartScale = zs.scale || 1;
    this.pinchStartMid = pos;
    this.pinchStartTx = zs.tx || 0;
    this.pinchStartTy = zs.ty || 0;
  }

  _schedulePinch(payload) {
    this._pendingPinch = payload;
    if (this._pinchRaf) return;
    this._pinchRaf = requestAnimationFrame(() => {
      this._pinchRaf = null;
      const p = this._pendingPinch;
      this._pendingPinch = null;
      if (p && this.onZoomChange) this.onZoomChange(p);
    });
  }

  _flushPinch() {
    if (this._pinchRaf) {
      cancelAnimationFrame(this._pinchRaf);
      this._pinchRaf = null;
    }
    const p = this._pendingPinch;
    this._pendingPinch = null;
    if (p && this.onZoomChange) this.onZoomChange(p);
  }

  _isOffline() {
    if (this.getConnected) return this.getConnected() === false;
    if (this.store) return this.store.getState().connState !== "online";
    return false;
  }

  _notifyOfflineThrottled() {
    const now = performance.now();
    if (now - this._lastOfflineHudAt >= OFFLINE_HUD_THROTTLE_MS) {
      this._lastOfflineHudAt = now;
      this.onHud?.("Đang mất kết nối — đang thử lại…");
    }
  }

  _isDragging() {
    if (this.store) return Boolean(this.store.getState().dragging);
    return Boolean(this._dragLock);
  }

  _setDragging(active) {
    const next = Boolean(active);
    this._dragLock = next;
    if (this.store) {
      this.store.setState({ dragging: next });
    }
    this.syncDragCb?.(next);
  }

  syncDrag(active) {
    const next = Boolean(active);
    this._dragLock = next;
    if (!next) {
      this.threeFingerDragging = false;
      this.tapHoldDragging = false;
      this.directDragging = false;
    }
    if (this.store && this.store.getState().dragging !== next) {
      this.store.setState({ dragging: next });
    }
  }

  releaseDrag() {
    this._clearTimers();
    this.flushPendingMoves({ reliable: true });
    if (this._isDragging() || this.threeFingerDragging || this.tapHoldDragging || this.directDragging) {
      this.threeFingerDragging = false;
      this.tapHoldDragging = false;
      this.directDragging = false;
      this._setDragging(false);
      this.send({ t: "up", btn: "left" });
    }
  }

  setDragLock(enabled) {
    this.flushPendingMoves({ reliable: true });
    const next = Boolean(enabled);
    if (next) {
      const mods = this._readMods();
      const ok = this.send(this._withMods({ t: "down", btn: "left" }, mods));
      if (ok) {
        this._setDragging(true);
        this._consumeOneShotMods();
      }
      return ok;
    }
    this.threeFingerDragging = false;
    this.tapHoldDragging = false;
    this.directDragging = false;
    const ok = this.send({ t: "up", btn: "left" });
    this._setDragging(false);
    return ok;
  }

  _readMods() {
    if (this.getMods) return this.getMods() || [];
    if (this.store) return this.store.getMods() || [];
    return [];
  }

  _consumeOneShotMods() {
    if (this.consumeMods) {
      this.consumeMods();
    } else if (this.store) {
      this.store.consumeOneShotMods();
    }
  }

  _withMods(payload, mods) {
    if (Array.isArray(mods) && mods.length > 0) {
      return { ...payload, mods };
    }
    return payload;
  }

  _sendClick(btn, count = 1) {
    if (btn === "left" && this._isDragging()) {
      this._setDragging(false);
      this.threeFingerDragging = false;
      this.tapHoldDragging = false;
      this.directDragging = false;
      this.send({ t: "up", btn: "left" });
      return true;
    }
    const mods = this._readMods();
    const ok = this.send(this._withMods({ t: "click", btn, count }, mods));
    if (ok) {
      if (mods.length > 0) this._consumeOneShotMods();
      this.onClickButton?.(btn, count);
      this.onTapClick?.(btn);
    }
    return ok;
  }

  _clearTimers() {
    if (this.dragGraceTimer) {
      clearTimeout(this.dragGraceTimer);
      this.dragGraceTimer = null;
    }
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }

  _cancelPendingSingleTap() {
    if (this.pendingSingleTapTimer) {
      clearTimeout(this.pendingSingleTapTimer);
      this.pendingSingleTapTimer = null;
    }
  }

  _resetTransientState() {
    this.stopInertia();
    this._clearTimers();
    this._cancelPendingSingleTap();
    if (this.threeFingerDragging || this.tapHoldDragging || this.directDragging) {
      this.threeFingerDragging = false;
      this.tapHoldDragging = false;
      this.directDragging = false;
      this._setDragging(false);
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
    this._touchActive = false;
  }

  destroy() {
    this.stopInertia();
    this._clearTimers();
    this._cancelPendingSingleTap();
    if (this.flushRaf) {
      cancelAnimationFrame(this.flushRaf);
      this.flushRaf = null;
    }
    if (this._pinchRaf) {
      cancelAnimationFrame(this._pinchRaf);
      this._pinchRaf = null;
    }
    this._pendingPinch = null;
    if (this.el?.removeEventListener) {
      this.el.removeEventListener("touchstart", this._onStart);
      this.el.removeEventListener("touchmove", this._onMove);
      this.el.removeEventListener("touchend", this._onEnd);
      this.el.removeEventListener("touchcancel", this._onCancel);
      this.el.removeEventListener("wheel", this._onWheel);
    }
    if (typeof window !== "undefined" && window.removeEventListener) {
      window.removeEventListener("blur", this._onResetState);
    }
    if (typeof document !== "undefined" && document.removeEventListener) {
      document.removeEventListener("visibilitychange", this._onResetState);
    }
  }

  hud(key) {
    if (!this.onHud) return;
    const profile = this._resolveProfile();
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
    if (this._pinchRaf) {
      cancelAnimationFrame(this._pinchRaf);
      this._pinchRaf = null;
    }
    this._pendingPinch = null;
    const isDrag =
      reliable ||
      this.threeFingerDragging ||
      this.tapHoldDragging ||
      this.directDragging ||
      this._isDragging();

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

  scheduleFlush() {
    if (this.flushRaf) return;
    this.flushRaf = requestAnimationFrame(() => {
      this.flushRaf = null;
      this.flushPendingMoves({
        reliable:
          this.threeFingerDragging ||
          this.tapHoldDragging ||
          this.directDragging ||
          this._isDragging(),
      });
    });
  }

  startInertia() {
    const profile = this._resolveProfile();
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
    const profile = this._resolveProfile();
    const mapped = profile?.gesture_map?.[slot];
    if (!mapped || mapped === "none" || mapped === "drag") return false;
    if (this.send({ t: "gesture", name: mapped })) {
      this.hud(mapped);
    }
    return true;
  }

  _sendMoveAbs(clientX, clientY) {
    const box = this.getScreenBox?.();
    const coord = mapScreenCoords(clientX, clientY, box);
    if (!coord) return false;
    return this.send({
      t: "move_abs",
      nx: Number(coord.nx.toFixed(4)),
      ny: Number(coord.ny.toFixed(4)),
    });
  }

  onWheel(e) {
    if (this._isOffline()) {
      this._notifyOfflineThrottled();
      return;
    }
    e.preventDefault();
    const { naturalScroll } = this._resolveSettings();
    const sign = naturalScroll ? -1 : 1;
    const dx = Math.round((e.deltaX || 0) * sign);
    const dy = Math.round((e.deltaY || 0) * sign);
    if (dx !== 0 || dy !== 0) {
      this.send({ t: "scroll", dx, dy });
    }
  }

  _isInteractiveTarget(target) {
    return Boolean(target?.closest?.('button, a, input, select, textarea, [role="button"]'));
  }

  onTouchStart(e) {
    if (this._isInteractiveTarget(e.target)) return;
    this._touchActive = true;
    e.preventDefault();
    this.stopInertia();

    if (this._isOffline()) {
      this._notifyOfflineThrottled();
    }

    const touches = e.touches;
    const count = touches.length;
    const now = performance.now();

    if (this.dragGraceTimer && count === 3 && this.threeFingerDragging) {
      clearTimeout(this.dragGraceTimer);
      this.dragGraceTimer = null;
    }

    const changedCount = e.changedTouches?.length ?? count;
    const isFresh = count === changedCount && !this.threeFingerDragging;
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
      if (this.longPressTimer) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
      }
      this._cancelPendingSingleTap();
    }

    const pos = avgPoint(touches);
    this.startPos = pos;
    this.lastPos = pos;
    this.lastMoveTs = now;

    if (count === 1 && isFresh) {
      const withinDoubleTime = this.lastTapTime > 0 && now - this.lastTapTime <= DOUBLE_TAP_MS;
      const withinDoubleDist =
        this.lastTapPos &&
        Math.hypot(pos.x - this.lastTapPos.x, pos.y - this.lastTapPos.y) <= DOUBLE_TAP_DIST_PX;

      if (this._isDirectMode()) {
        this.doubleTapCandidate = Boolean(withinDoubleTime && withinDoubleDist);
        if (this.doubleTapCandidate) {
          this._cancelPendingSingleTap();
        }
        // Start long-press right-click timer for direct screen mode
        if (this.longPressTimer) clearTimeout(this.longPressTimer);
        this.longPressTimer = setTimeout(() => {
          this.longPressTimer = null;
          if (this.maxFingers !== 1 || this.movedDist > MOVE_SLOP_PX || this.directDragging) return;
          this.longPressFired = true;
          this._sendMoveAbs(this.startPos.x, this.startPos.y);
          if (this._sendClick("right", 1)) {
            try {
              if (typeof navigator !== "undefined") navigator.vibrate?.(15);
            } catch {
              // ignore vibrate failures
            }
            this.hud("right_click");
          }
        }, LONG_PRESS_MS);
      } else {
        // Trackpad mode: detect double-tap candidate for hold-and-drag & single double-click
        this.doubleTapCandidate = Boolean(this.lastTapTime > 0 && now - this.lastTapTime <= DOUBLE_TAP_HOLD_MS);
        if (this.doubleTapCandidate) {
          this._cancelPendingSingleTap();
        }
      }
    }

    if (count > 1) {
      this._cancelPendingSingleTap();
      if (this.longPressTimer) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
      }
      this.startSpread = avgSpread(touches, pos);
      this.lastSpread = this.startSpread;
      this.gestureFired = false;
      if (count === 2) {
        this.startFingers = [
          { x: touches[0].clientX, y: touches[0].clientY },
          { x: touches[1].clientX, y: touches[1].clientY },
        ];
        this._anchorPinch(touches, pos);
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
    if (!this._touchActive) return;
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
    const settings = this._resolveSettings();
    const profile = this._resolveProfile();
    const elapsed = now - this.startTime;

    this.movedDist += Math.hypot(rawDx, rawDy);
    this.lastPos = pos;
    this.lastMoveTs = now;

    // On the Mac screen surface, ALL 2-finger movement is dedicated to smooth zoom & pan
    // in both trackpad and direct modes (scrolling on Mac stays on the trackpad below).
    if (this.surface === "screen" && count === 2 && this.maxFingers === 2 && this.onZoomChange) {
      this.pinchZooming = true;
      const dist = Math.hypot(
        touches[1].clientX - touches[0].clientX,
        touches[1].clientY - touches[0].clientY
      );
      const rawScale = Math.max(
        0.4,
        Math.min(9, this.pinchStartScale * (dist / Math.max(10, this.pinchStartDist)))
      );
      this._schedulePinch({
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

    // Direct Screen surface
    if (this._isDirectMode()) {
      if (count === 1 && this.maxFingers === 1) {
        if (this.movedDist > MOVE_SLOP_PX && this.longPressTimer) {
          clearTimeout(this.longPressTimer);
          this.longPressTimer = null;
        }
        if (this.longPressFired) return;

        // Hold >= 220ms then move > 8px -> hold-and-drag with move_abs
        if (!this.directDragging && elapsed >= HOLD_DRAG_MS && this.movedDist > MOVE_SLOP_PX) {
          this.directDragging = true;
          this._sendMoveAbs(this.startPos.x, this.startPos.y);
          const mods = this._readMods();
          if (this.send(this._withMods({ t: "down", btn: "left" }, mods))) {
            this._setDragging(true);
            this._consumeOneShotMods();
            this.hud("drag_start");
          }
        }

        if (this.directDragging) {
          this._sendMoveAbs(pos.x, pos.y);
          return;
        }

        // If zoomed in (>1.02) and dragging immediately, pan viewport
        const zs = this.getZoomState?.();
        if (zs && zs.scale > 1.02 && this.onPanChange && this.movedDist > 4) {
          this.onPanChange({ dx: rawDx, dy: rawDy });
        }
        return;
      }

      if (count === 2 && this.maxFingers === 2) {
        return;
      }
      return;
    }

    // Trackpad mode (either Trackpad surface or Screen surface in trackpad touch mode)
    if (count === 1 && this.maxFingers === 1) {
      // Double-tap then hold-and-drag
      if (this.doubleTapCandidate && !this.doubleTapHoldActive && this.movedDist > 6) {
        this.doubleTapHoldActive = true;
        this.tapHoldDragging = true;
        this.flushPendingMoves({ reliable: true });
        const mods = this._readMods();
        if (this.send(this._withMods({ t: "down", btn: "left" }, mods))) {
          this._setDragging(true);
          this._consumeOneShotMods();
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
      const spread = avgSpread(touches, pos);
      const spreadDelta = spread - this.startSpread;
      this.twoFingerTravel += Math.hypot(rawDx, rawDy);

      // Lock into scrolling once parallel drag exceeds 16px so natural drift never zooms.
      if (!this.isScrolling && this.twoFingerTravel > 16 && Math.abs(spreadDelta) < 28) {
        this.isScrolling = true;
      }

      // Symmetric pinch/spread (>65px radius delta)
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
        if (this.surface === "screen" && this.onZoomChange) {
          const dist = Math.hypot(
            touches[1].clientX - touches[0].clientX,
            touches[1].clientY - touches[0].clientY
          );
          const nextScale = Math.max(
            1,
            Math.min(4, this.pinchStartScale * (dist / Math.max(10, this.pinchStartDist)))
          );
          this.onZoomChange({
            scale: nextScale,
            startMid: this.pinchStartMid,
            curMid: pos,
            startScale: this.pinchStartScale,
            startTx: this.pinchStartTx,
            startTy: this.pinchStartTy,
          });
        } else {
          const g = spreadDelta > 0 ? "zoom_in" : "zoom_out";
          if (this.send({ t: "gesture", name: g })) {
            this.hud(g);
          }
        }
        return;
      }

      // Natural scroll direction STRICTLY respected on BOTH trackpad and screen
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

    const swipePref = settings.gestureFingers || "auto";
    const useThreeFingerDrag =
      count === 3 && this.maxFingers === 3 && profile?.three_finger_drag && swipePref !== "3";

    if (useThreeFingerDrag) {
      if (!this.threeFingerDragging && this.movedDist > 2) {
        this.threeFingerDragging = true;
        this.flushPendingMoves({ reliable: true });
        const mods = this._readMods();
        if (this.send(this._withMods({ t: "down", btn: "left" }, mods))) {
          this._setDragging(true);
          this._consumeOneShotMods();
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

    if ((count === 3 || count === 4 || this.maxFingers >= 3) && !this.gestureFired) {
      const spread = avgSpread(touches, pos);
      const spreadDelta = spread - this.startSpread;
      const effectiveCount = Math.max(count, Math.min(4, this.maxFingers));
      const swipeThreshold = effectiveCount === 4 ? 38 : 44;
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
    if (!this._touchActive) return;
    e.preventDefault();
    this._touchActive = false;
    this.stopInertia();
    this._clearTimers();
    this._cancelPendingSingleTap();
    this.flushPendingMoves({ reliable: true });
    if (this.pinchZooming) {
      this._flushPinch();
      this.onZoomEnd?.();
    }
    if (this.threeFingerDragging || this.tapHoldDragging || this.directDragging) {
      this.threeFingerDragging = false;
      this.tapHoldDragging = false;
      this.directDragging = false;
      this._setDragging(false);
      this.send({ t: "up", btn: "left" });
      this.hud("drag_end");
    }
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
  }

  onTouchEnd(e) {
    if (!this._touchActive) return;
    e.preventDefault();
    const remaining = e.touches.length;
    const elapsed = performance.now() - this.startTime;
    const profile = this._resolveProfile();

    if (remaining > 0) {
      const pos = avgPoint(e.touches);
      this.lastPos = pos;
      if (this.maxFingers < 3) {
        this.startPos = pos;
      }
      if (this.surface === "screen" && remaining === 2 && this.onZoomChange) {
        this._anchorPinch(e.touches, pos);
      } else if (this.surface === "screen" && remaining < 2 && this.pinchZooming) {
        this._flushPinch();
        this.onZoomEnd?.();
      }
      return;
    }

    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }

    const isDirect = this._isDirectMode();

    if (this.directDragging) {
      this.directDragging = false;
      this._setDragging(false);
      this.send({ t: "up", btn: "left" });
      this.hud("drag_end");
      this._finishTouch();
      return;
    }

    if (this.tapHoldDragging) {
      this.flushPendingMoves({ reliable: true });
      this.tapHoldDragging = false;
      this.doubleTapHoldActive = false;
      this.doubleTapCandidate = false;
      this._setDragging(false);
      this.send({ t: "up", btn: "left" });
      this.hud("drag_end");
      this._finishTouch();
      return;
    }

    const isDragging = this.threeFingerDragging || this._isDragging();
    this.flushPendingMoves({ reliable: isDragging });

    if (this.threeFingerDragging) {
      this.dragGraceTimer = setTimeout(() => {
        this.threeFingerDragging = false;
        this.dragGraceTimer = null;
        this.flushPendingMoves({ reliable: true });
        this._setDragging(false);
        this.send({ t: "up", btn: "left" });
        this.hud("drag_end");
      }, 140);
      this._finishTouch();
      return;
    }

    if (this.surface === "screen" && (this.pinchZooming || this.maxFingers === 2)) {
      const now = performance.now();
      const isQuick2fTap =
        !this.pinchZooming && this.maxFingers === 2 && elapsed < 220 && this.movedDist < 12;
      this._flushPinch();
      if (isQuick2fTap && this.onZoomToggle) {
        if (this._last2fTapAt > 0 && now - this._last2fTapAt <= 320) {
          this._last2fTapAt = 0;
          this.onZoomToggle(this.pinchStartMid || this.startPos);
        } else {
          this._last2fTapAt = now;
        }
      } else {
        this.onZoomEnd?.();
      }
      this._finishTouch();
      return;
    }

    if (this.longPressFired) {
      this._finishTouch();
      return;
    }

    if (isDirect) {
      if (!this.pinchZooming && this.maxFingers === 1 && elapsed < 280 && this.movedDist < 12) {
        const tapPos = { x: this.startPos.x, y: this.startPos.y };
        if (this.doubleTapCandidate) {
          this._cancelPendingSingleTap();
          this.lastTapTime = 0;
          this.lastTapPos = null;
          this._sendMoveAbs(tapPos.x, tapPos.y);
          this._sendClick("left", 2);
        } else {
          const now = performance.now();
          this.lastTapTime = now;
          this.lastTapPos = tapPos;
          if (this.delaySingleTap) {
            this._cancelPendingSingleTap();
            this.pendingSingleTapTimer = setTimeout(() => {
              this.pendingSingleTapTimer = null;
              this.lastTapTime = 0;
              this.lastTapPos = null;
              this._sendMoveAbs(tapPos.x, tapPos.y);
              this._sendClick("left", 1);
            }, DOUBLE_TAP_MS);
          } else {
            this._sendMoveAbs(tapPos.x, tapPos.y);
            this._sendClick("left", 1);
          }
        }
      } else if (this.maxFingers === 2 && !this.pinchZooming && !this.gestureFired && this.isScrolling) {
        this.startInertia();
      }
      this._finishTouch();
      return;
    }

    // Trackpad mode tap handling
    if (!this.gestureFired && elapsed < 260 && this.movedDist < 12) {
      if (this.maxFingers === 1 && (profile?.tap_to_click ?? true)) {
        const now = performance.now();
        const isDouble = this.doubleTapCandidate || (this.lastTapTime > 0 && now - this.lastTapTime < 280);
        if (isDouble) {
          this._cancelPendingSingleTap();
          this.lastTapTime = 0;
          this.lastTapPos = null;
          this._sendClick("left", 2);
        } else {
          this.lastTapTime = now;
          this.lastTapPos = this.startPos ? { ...this.startPos } : null;
          if (this.delaySingleTap) {
            this._cancelPendingSingleTap();
            this.pendingSingleTapTimer = setTimeout(() => {
              this.pendingSingleTapTimer = null;
              this.lastTapTime = 0;
              this.lastTapPos = null;
              this._sendClick("left", 1);
            }, 260);
          } else {
            this._sendClick("left", 1);
          }
        }
      } else if (this.maxFingers === 2 && (profile?.two_finger_right_click ?? true)) {
        if (this._sendClick("right", 1)) {
          this.hud("right_click");
        }
      } else if (this.maxFingers === 3) {
        this.emitMappedGesture("3_tap");
      }
    } else if (this.maxFingers === 2 && !this.gestureFired) {
      this.startInertia();
    }

    this._finishTouch();
  }

  _finishTouch() {
    this.maxFingers = 0;
    this.lastPos = null;
    this.gestureFired = false;
    this.pinchZooming = false;
    this.longPressFired = false;
    this.doubleTapCandidate = false;
    this.doubleTapHoldActive = false;
    this._touchActive = false;
  }
}

/**
 * Backwards-compatible wrapper for TrackpadGestureEngine constructor signature:
 *   new TrackpadGestureEngine(element, options)
 */
export class TrackpadGestureEngine extends UnifiedGestureEngine {
  constructor(element, options = {}) {
    super({
      element,
      surface: "trackpad",
      delaySingleTap: false,
      ...options,
    });
  }
}

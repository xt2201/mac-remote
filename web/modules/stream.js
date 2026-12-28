/**
 * Live Screen client: WebRTC H.264/audio + unordered DataChannel primary with
 * automatic fallback to ACK-flow-controlled JPEG over WebSocket (/ws/screen),
 * local predicted cursor overlay, cursor-following pan when zoomed, Wake Lock,
 * auto-stream lifecycle memory, and background WebRTC upgrade after JPEG fallback.
 */

import { UnifiedGestureEngine } from "./gestures.js";

const JPEG_AUDIO_HINT = "Không hỗ trợ âm thanh ở chế độ JPEG";
const WEBRTC_RETRY_INTERVAL_MS = 20000;
const WEBRTC_RETRY_MAX_ATTEMPTS = 6;
const CURSOR_PAN_MARGIN = 0.15;

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 6;

export function computeFitScale(stageW, stageH, drawW, drawH, splitMode = "screen") {
  if (splitMode === "balanced" || stageW <= 0 || stageH <= 0 || drawW <= 0 || drawH <= 0) {
    return ZOOM_MIN;
  }
  // In landscape stage (already filled vertically by contain), keep 1x
  if (stageW > stageH) return ZOOM_MIN;
  const fillH = stageH / Math.max(1, drawH);
  if (fillH <= 1.04) return ZOOM_MIN;
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, fillH));
}

export function rubberBandScale(rawScale, min = ZOOM_MIN, max = ZOOM_MAX) {
  if (rawScale < min) {
    const overshoot = min - rawScale;
    return min - Math.min(0.18, overshoot * 0.35);
  }
  if (rawScale > max) {
    const overshoot = rawScale - max;
    return max + Math.min(0.8, overshoot * 0.25);
  }
  return rawScale;
}

export function computeContainedBox(boxW, boxH, natW, natH) {
  if (boxW <= 0 || boxH <= 0 || natW <= 0 || natH <= 0) return null;
  const imgAspect = natW / natH;
  const boxAspect = boxW / Math.max(1, boxH);
  if (imgAspect > boxAspect) {
    const drawW = boxW;
    const drawH = boxW / imgAspect;
    return { drawW, drawH, offX: 0, offY: (boxH - drawH) / 2 };
  }
  const drawH = boxH;
  const drawW = boxH * imgAspect;
  return { drawW, drawH, offX: (boxW - drawW) / 2, offY: 0 };
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

export function computeStreamTimeouts(path = "", moveRttMs = 0) {
  const isRelay = typeof path === "string" && path.toLowerCase().includes("relay");
  const isHighLatency = isRelay || Number(moveRttMs) >= 120;
  if (isHighLatency) {
    return {
      isHighLatency: true,
      connectTimeoutMs: 15000,
      disconnectGraceMs: 6000,
      stallKfInputMs: 3500,
      stallKfIdleMs: 5000,
      stallFallbackMs: 6000,
    };
  }
  return {
    isHighLatency: false,
    connectTimeoutMs: 8000,
    disconnectGraceMs: 2500,
    stallKfInputMs: 1500,
    stallKfIdleMs: 3000,
    stallFallbackMs: 3000,
  };
}

export function reconcileCursor(state, msg) {
  if (typeof msg.nx !== "number" || typeof msg.ny !== "number") {
    return false;
  }

  if (msg.src === "mac") {
    if (state.pendingMoves.length === 0) {
      state.cursorNx = clamp01(msg.nx);
      state.cursorNy = clamp01(msg.ny);
      return true;
    }
    return false;
  }

  if (typeof msg.seq === "number") {
    if (msg.seq < state.lastAckedSeq) {
      return false;
    }
    state.lastAckedSeq = msg.seq;
    state.pendingMoves = state.pendingMoves.filter((p) => p.seq > msg.seq);
    let nx = msg.nx;
    let ny = msg.ny;
    for (let i = 0; i < state.pendingMoves.length; i++) {
      nx += state.pendingMoves[i].dnx;
      ny += state.pendingMoves[i].dny;
    }
    state.cursorNx = clamp01(nx);
    state.cursorNy = clamp01(ny);
    return true;
  }

  if (state.pendingMoves.length === 0) {
    state.cursorNx = clamp01(msg.nx);
    state.cursorNy = clamp01(msg.ny);
    return true;
  }
  return false;
}

export class ScreenClient {
  constructor({
    stage,
    viewport,
    videoEl,
    jpegEl,
    cursorEl,
    statsEl,
    placeholderEl,
    placeholderTextEl,
    badgeEl,
    zoomResetBtn,
    store = null,
    getToken,
    getProtocol,
    sendControl,
    onStateChange,
    onProtocolMismatch,
    onCursorSync,
    onTapClick,
    onHud,
    onAudioAvailability,
  } = {}) {
    this.stage = stage;
    this.viewport = viewport;
    this.videoEl = videoEl;
    this.jpegEl = jpegEl;
    this.cursorEl = cursorEl;
    this.statsEl = statsEl;
    this.placeholderEl = placeholderEl;
    this.placeholderTextEl = placeholderTextEl;
    this.badgeEl = badgeEl;
    this.zoomResetBtn = zoomResetBtn;
    this.store = store;
    this.getToken = getToken || (() => this.store?.getState().token || "");
    this.getProtocol = getProtocol || (() => 1);
    this.sendControl = sendControl || (() => false);
    this.onStateChange = onStateChange;
    this.onProtocolMismatch = onProtocolMismatch;
    this.onCursorSync = onCursorSync;
    this.onTapClick = onTapClick;
    this.onHud = onHud;
    this.onAudioAvailability = onAudioAvailability;

    const init = this.store?.getState() || {};
    this.active = false;
    this.mode = "idle"; // "idle" | "webrtc" | "jpeg"
    this.transportPref = init.transport || "auto";
    this.displayId = Number(init.displayId) || 1;
    this.quality = init.quality || "auto";
    this.audio = Boolean(init.audioEnabled);
    this.showLocalCursor = init.cursorVisible !== false;
    this.showStats = Boolean(init.statsVisible);
    this.dragActive = Boolean(init.dragging);

    this._connectStartedAt = 0;
    this._lastDecodedForTrace = 0;
    this._pausedForLifecycle = false;

    this.pc = null;
    this.dc = null;
    this.ws = null;
    this.webrtcTimer = null;
    this.disconnectTimer = null;
    this.jpegReconnectTimer = null;
    this.jpegRetryCount = 0;
    this.webrtcUpgradeTimer = null;
    this.webrtcUpgradeAttempts = 0;
    this.upgradePc = null;
    this.statsTimer = null;
    this.jpegObjectUrl = null;
    this.framesReceived = 0;
    this._wakeLock = null;

    this.cursorNx = 0.5;
    this.cursorNy = 0.5;
    this.moveSeq = 0;
    this.lastAckedSeq = 0;
    this.pendingMoves = [];
    this.displayWidth = 1512;
    this.displayHeight = 982;
    this.cursorImgEl = this.cursorEl?.querySelector?.("#local-cursor-img") || null;
    this.cursorSvgEl = this.cursorEl?.querySelector?.("#local-cursor-svg") || null;
    this.cursorShapes = new Map();
    this.cursorShapeId = "";
    this.cursorHotX = 1;
    this.cursorHotY = 1;
    this.cursorPtW = 18;
    this.cursorPtH = 18;
    this.cursorIsIBeam = false;
    this._lastInteractionAt = 0;

    this.metrics = {
      path: "?",
      tailscalePath: "",
      iceType: "",
      iceState: "new",
      dcState: "closed",
      lastReason: "",
      fps: 0,
      kbps: 0,
      res: "?",
      capFps: 0,
      encMs: 0,
      jitterMs: 0,
      dropped: 0,
      moveRttMs: 0,
      cgMs: 0,
      frameLagMs: 0,
      baseLagMs: null,
      driftMs: 0,
    };
    this._prevBytes = 0;
    this._prevFrames = 0;
    this._prevStatsAt = 0;
    this._jpegBytesWindow = 0;
    this._jpegFramesWindow = 0;
    this._jpegWindowStart = 0;

    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this._zoomAnimTimer = null;
    this._kbSavedZoom = null;
    this._splitMode = init.splitMode || "screen";
    this.screenAsTrackpad = init.screenTouchMode !== "direct";
    this.fullscreen = false;
    this.gestureEngine = null;

    this._onVisibilityChange = () => this._handleVisibilityChange();
    this._onResize = () => {
      this._clampTransform();
      this._applyTransform();
      this._renderCursor();
    };
    this._unsubStore = null;

    this._bindStageGestures();
    this.videoEl?.addEventListener?.("loadedmetadata", () => this._applyTransform());
    this.videoEl?.addEventListener?.("resize", () => this._applyTransform());
    this.jpegEl?.addEventListener?.("load", () => {
      if (this.scale <= 1.01 && this.fitMinScale() > 1.04) this._applyTransform();
      else this._renderCursor();
    });
    if (typeof window !== "undefined" && window.addEventListener) {
      window.addEventListener("resize", this._onResize);
    }
    if (typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("visibilitychange", this._onVisibilityChange);
    }
    if (this.store?.subscribe) {
      this._unsubStore = this.store.subscribe((next, prev, changed) => {
        if (changed.includes("activeTab")) {
          this._handleTabChange(next.activeTab);
        }
        if (changed.includes("connState") && next.connState === "online") {
          this._maybeAutoResume();
        }
        if (changed.includes("screenTouchMode")) {
          this.screenAsTrackpad = next.screenTouchMode === "trackpad";
        }
        if (changed.includes("cursorVisible")) {
          this.setLocalCursorEnabled(next.cursorVisible);
        }
        if (changed.includes("statsVisible")) {
          this.setStatsVisible(next.statsVisible);
        }
        if (changed.includes("quality") && next.quality !== prev.quality) {
          this.setQuality(next.quality);
        }
        if (changed.includes("transport") && next.transport !== prev.transport) {
          this.setTransportPref(next.transport);
        }
      });
    }
  }

  _setStreamState(streamState) {
    this.store?.setState({ streamState });
    if (streamState === "jpeg") {
      this.store?.setState({ audioUnavailableReason: JPEG_AUDIO_HINT });
      this.onAudioAvailability?.(false, JPEG_AUDIO_HINT);
    } else if (streamState === "webrtc") {
      this.store?.setState({ audioUnavailableReason: "" });
      this.onAudioAvailability?.(true, "");
    } else if (streamState === "idle") {
      this.store?.setState({ audioUnavailableReason: "" });
      this.onAudioAvailability?.(false, "");
    }
  }

  _isHidden() {
    return typeof document !== "undefined" && Boolean(document.hidden);
  }

  _handleTabChange(activeTab) {
    if (activeTab !== "control") {
      if (this.active) {
        this._pausedForLifecycle = true;
        this.stop({ userInitiated: false });
      }
      return;
    }
    this._maybeAutoResume();
  }

  _handleVisibilityChange() {
    if (this._isHidden()) {
      this._releaseWakeLock();
      if (this.active) {
        this._pausedForLifecycle = true;
        this.stop({ userInitiated: false });
      }
      return;
    }
    this._maybeAutoResume();
  }

  _maybeAutoResume() {
    if (this.active || this._isHidden()) return;
    const st = this.store?.getState();
    if (!st) return;
    if (st.activeTab === "control" && st.autoStream && st.connState === "online") {
      this._pausedForLifecycle = false;
      this.start({ userInitiated: false });
    }
  }

  async _acquireWakeLock() {
    try {
      if (
        typeof navigator !== "undefined" &&
        navigator.wakeLock?.request &&
        !this._wakeLock &&
        !this._isHidden()
      ) {
        this._wakeLock = await navigator.wakeLock.request("screen");
        this._wakeLock?.addEventListener?.("release", () => {
          this._wakeLock = null;
        });
      }
    } catch {
      this._wakeLock = null;
    }
  }

  async _releaseWakeLock() {
    if (!this._wakeLock) return;
    try {
      await this._wakeLock.release();
    } catch {
      // ignore
    }
    this._wakeLock = null;
  }

  _bindStageGestures() {
    if (!this.stage?.addEventListener) return;
    this.gestureEngine = new UnifiedGestureEngine({
      element: this.stage,
      surface: "screen",
      store: this.store,
      send: (payload) => {
        if (!this.active) return false;
        if (payload?.t === "move" || payload?.t === "scroll") {
          return this.sendFastMove(
            { ...payload, c: Math.round(performance.now()) },
            { reliable: Boolean(payload._reliable) }
          );
        }
        if (payload?.t === "move_abs") {
          const seq = ++this.moveSeq;
          this.pendingMoves = [];
          this.lastAckedSeq = seq;
          this.cursorNx = clamp01(payload.nx);
          this.cursorNy = clamp01(payload.ny);
          this._renderCursor();
          return this.sendControl({
            ...payload,
            display_id: this.displayId,
            seq,
          });
        }
        if (payload?.t === "click" || payload?.t === "gesture" || payload?.t === "key") {
          this.noteInteraction();
        }
        return this.sendControl(payload);
      },
      onHud: (msg) => this.onHud?.(msg),
      onTapClick: (btn) => this.onTapClick?.(btn),
      getScreenBox: () => {
        const info = this._getMediaDimensions();
        if (!info || !this.viewport) return null;
        const vpRect = this.viewport.getBoundingClientRect();
        const box = computeContainedBox(vpRect.width, vpRect.height, info.natW, info.natH);
        if (!box) return null;
        return {
          ...box,
          imgLeft: vpRect.left + box.offX,
          imgTop: vpRect.top + box.offY,
        };
      },
      getZoomState: () => ({ scale: this.scale, tx: this.tx, ty: this.ty }),
      onZoomChange: ({ scale, startMid, curMid, startScale, startTx, startTy, live }) => {
        if (!this.stage) return;
        const minS = this.fitMinScale();
        const nextScale = live
          ? rubberBandScale(scale, minS, ZOOM_MAX)
          : Math.max(minS, Math.min(ZOOM_MAX, scale));
        const stageRect = this.stage.getBoundingClientRect();
        const startLocalX = startMid.x - stageRect.left;
        const startLocalY = startMid.y - stageRect.top;
        const curLocalX = curMid.x - stageRect.left;
        const curLocalY = curMid.y - stageRect.top;
        const contentX = (startLocalX - startTx) / Math.max(0.01, startScale);
        const contentY = (startLocalY - startTy) / Math.max(0.01, startScale);
        this.scale = nextScale;
        this.tx = curLocalX - contentX * nextScale;
        this.ty = curLocalY - contentY * nextScale;
        this._applyTransform({ rubberBand: Boolean(live), animate: false });
      },
      onZoomEnd: () => {
        const minS = this.fitMinScale();
        if (this.scale < minS || this.scale > ZOOM_MAX || this.scale <= minS + 0.02) {
          this._applyTransform({ rubberBand: false, animate: true });
        } else {
          this._applyTransform({ rubberBand: false, animate: false });
        }
      },
      onZoomToggle: (midPoint) => this.toggleQuickZoom(midPoint),
      onPanChange: ({ dx, dy }) => {
        this.tx += dx;
        this.ty += dy;
        this._applyTransform();
      },
      syncDrag: (active) => {
        this.dragActive = Boolean(active);
      },
    });
  }

  setDisplay(displayId, width = null, height = null) {
    this.displayId = Number(displayId) || 1;
    if (width) this.displayWidth = width;
    if (height) this.displayHeight = height;
    this.store?.setState({ displayId: this.displayId });
    if (this.active) this._pushOptions();
  }

  setQuality(quality) {
    this.quality = quality || "auto";
    if (this.active) this._pushOptions();
  }

  setTransportPref(pref) {
    const next = pref === "webrtc" || pref === "jpeg" ? pref : "auto";
    if (this.transportPref === next) return;
    this.transportPref = next;
    if (this.active) {
      this.start({ userInitiated: false });
    }
  }

  retryWebRTC() {
    if (this.transportPref === "jpeg") {
      this.transportPref = "auto";
      this.store?.setState({ transport: "auto" });
    }
    this.start({ userInitiated: true });
  }

  setAudio(enabled) {
    this.audio = Boolean(enabled);
    if (this.videoEl) this.videoEl.muted = !this.audio;
    this.store?.setState({ audioEnabled: this.audio });
    if (this.active && this.mode === "jpeg") {
      this.onAudioAvailability?.(false, JPEG_AUDIO_HINT);
      return;
    }
    if (this.active && (this.mode === "webrtc" || this.mode === "idle")) {
      this.start({ userInitiated: false });
    }
  }

  setLocalCursorEnabled(enabled) {
    this.showLocalCursor = Boolean(enabled);
    this.cursorEl?.classList?.toggle("hidden", !this.showLocalCursor || !this.active);
    if (this.active) this._pushOptions();
  }

  setStatsVisible(enabled) {
    this.showStats = Boolean(enabled);
    this.statsEl?.classList?.toggle("hidden", !this.showStats || !this.active);
    if (this.showStats && this.active) this._renderStats();
  }

  setFullscreen(enabled) {
    this.fullscreen = Boolean(enabled);
    if (typeof document !== "undefined") {
      document.body?.classList?.toggle("fullscreen-screen", this.fullscreen);
    }
    if (!this.fullscreen) {
      this.resetZoom();
      if (this.dragActive) this.setDragActive(false);
    }
    if (typeof requestAnimationFrame !== "undefined") {
      requestAnimationFrame(() => this._renderCursor());
    }
  }

  setScreenAsTrackpad(enabled) {
    this.screenAsTrackpad = Boolean(enabled);
    this.store?.setState({ screenTouchMode: this.screenAsTrackpad ? "trackpad" : "direct" });
  }

  setDragActive(enabled) {
    const next = Boolean(enabled);
    if (this.dragActive === next) return true;
    this.dragActive = next;
    this.store?.setState({ dragging: next });
    return this.sendControl({ t: next ? "down" : "up", btn: "left" });
  }

  fitMinScale() {
    if (!this.stage || !this.viewport || !this.active) return ZOOM_MIN;
    const info = this._getMediaDimensions();
    if (!info) return ZOOM_MIN;
    const rect = this.stage.getBoundingClientRect();
    const box = computeContainedBox(rect.width, rect.height, info.natW, info.natH);
    if (!box) return ZOOM_MIN;
    const mode = this.store?.getState()?.splitMode || this._splitMode || "screen";
    return computeFitScale(rect.width, rect.height, box.drawW, box.drawH, mode);
  }

  setSplitMode(mode) {
    this._splitMode = mode || "screen";
    const run = () => {
      const minS = this.fitMinScale();
      if (this.scale < minS || mode === "balanced") {
        this.scale = minS;
        this._centerOnCursor(minS);
      }
      this._applyTransform({ rubberBand: false, animate: true });
    };
    if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(run);
    else run();
  }

  _centerOnCursor(targetScale) {
    if (!this.stage) return;
    const rect = this.stage.getBoundingClientRect();
    const info = this._getMediaDimensions();
    if (!info || rect.width <= 0 || rect.height <= 0) {
      this.tx = 0;
      this.ty = 0;
      return;
    }
    const box = computeContainedBox(rect.width, rect.height, info.natW, info.natH);
    if (!box) return;
    const px = box.offX + this.cursorNx * box.drawW;
    const py = box.offY + this.cursorNy * box.drawH;
    this.tx = rect.width / 2 - px * targetScale;
    this.ty = rect.height / 2 - py * targetScale;
  }

  setZoomPreset(targetScale, focusPt = null) {
    const minS = this.fitMinScale();
    const next = Math.max(minS, Math.min(ZOOM_MAX, Number(targetScale) || minS));
    if (next <= minS + 0.02) {
      this.resetZoom();
      return;
    }
    if (focusPt && this.stage) {
      const rect = this.stage.getBoundingClientRect();
      const lx = focusPt.x - rect.left;
      const ly = focusPt.y - rect.top;
      const cx = (lx - this.tx) / Math.max(0.01, this.scale);
      const cy = (ly - this.ty) / Math.max(0.01, this.scale);
      this.scale = next;
      this.tx = lx - cx * next;
      this.ty = ly - cy * next;
    } else {
      this.scale = next;
      this._centerOnCursor(next);
    }
    this._applyTransform({ rubberBand: false, animate: true });
  }

  toggleQuickZoom(midPoint = null) {
    const minS = this.fitMinScale();
    if (this.scale > minS + 0.2) {
      this.resetZoom();
    } else {
      this.setZoomPreset(Math.max(2.5, minS * 1.4), midPoint);
    }
  }

  enterKeyboardZoom() {
    if (!this.active || this._kbSavedZoom) return;
    this._kbSavedZoom = { scale: this.scale, tx: this.tx, ty: this.ty };
    const run = () => {
      const target = Math.max(this.fitMinScale(), 2.0);
      this.scale = target;
      this._centerOnCursor(target);
      this._applyTransform({ rubberBand: false, animate: true });
    };
    if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(run);
    else run();
  }

  exitKeyboardZoom() {
    if (!this._kbSavedZoom) return;
    const saved = this._kbSavedZoom;
    this._kbSavedZoom = null;
    this.scale = saved.scale;
    this.tx = saved.tx;
    this.ty = saved.ty;
    this._applyTransform({ rubberBand: false, animate: true });
  }

  resetZoom() {
    const minS = this.fitMinScale();
    this.scale = minS;
    if (minS <= 1.01) {
      this.tx = 0;
      this.ty = 0;
    } else {
      this._centerOnCursor(minS);
    }
    this._applyTransform({ rubberBand: false, animate: true });
  }

  resetCursorSync() {
    this.pendingMoves = [];
    this.lastAckedSeq = this.moveSeq;
  }

  noteInteraction() {
    this._lastInteractionAt = performance.now();
  }

  requestKeyframe() {
    if (this.dc && this.dc.readyState === "open") {
      this.dc.send(JSON.stringify({ t: "keyframe" }));
      return true;
    }
    return this.sendControl({ t: "keyframe" });
  }

  applyCursorShape(msg) {
    if (!msg || typeof msg.id !== "string" || !this.cursorImgEl) return;
    let shape = this.cursorShapes.get(msg.id);
    if (!shape && typeof msg.png_b64 === "string" && msg.png_b64.length > 0) {
      if (this.cursorShapes.size > 48) {
        this.cursorShapes.clear();
      }
      shape = {
        url: `data:image/png;base64,${msg.png_b64}`,
        w: Number(msg.w) || 18,
        h: Number(msg.h) || 18,
        hotX: Number(msg.hot_x) || 0,
        hotY: Number(msg.hot_y) || 0,
      };
      this.cursorShapes.set(msg.id, shape);
    }
    if (!shape) return;
    this.cursorShapeId = msg.id;
    this.cursorPtW = shape.w;
    this.cursorPtH = shape.h;
    this.cursorHotX = shape.hotX;
    this.cursorHotY = shape.hotY;
    this.cursorIsIBeam = Boolean(msg.is_ibeam);
    this.cursorImgEl.src = shape.url;
    this.cursorImgEl.style.width = `${shape.w}px`;
    this.cursorImgEl.style.height = `${shape.h}px`;
    this.cursorImgEl.classList?.remove("hidden");
    this.cursorSvgEl?.classList?.add("hidden");
    this._renderCursor();
  }

  sendFastMove(payload, { reliable = false } = {}) {
    this._lastInteractionAt = performance.now();
    const seq = ++this.moveSeq;
    const msg = { ...payload, seq, display_id: this.displayId };
    delete msg._reliable;
    if (msg.t === "move") {
      const dnx = msg.dx / Math.max(1, this.displayWidth);
      const dny = msg.dy / Math.max(1, this.displayHeight);
      this.pendingMoves.push({ seq, dnx, dny });
      if (this.pendingMoves.length > 120) {
        this.pendingMoves.shift();
      }
      this.cursorNx = clamp01(this.cursorNx + dnx);
      this.cursorNy = clamp01(this.cursorNy + dny);
      this._followCursorWhenZoomed();
      if (this.showLocalCursor) {
        this._renderCursor();
      }
    }
    const dragging = this.dragActive || Boolean(this.store?.getState().dragging);
    if (!reliable && !dragging && this.dc && this.dc.readyState === "open") {
      this.dc.send(JSON.stringify(msg));
      return true;
    }
    return this.sendControl(msg);
  }

  applyCursorSync(msg) {
    if (typeof msg.w === "number" && msg.w > 0) this.displayWidth = msg.w;
    if (typeof msg.h === "number" && msg.h > 0) this.displayHeight = msg.h;
    if (reconcileCursor(this, msg)) {
      this._followCursorWhenZoomed();
      this._renderCursor();
    }
    if (typeof msg.cg_ms === "number") {
      this.metrics.cgMs = msg.cg_ms;
    }
    if (typeof msg.c === "number") {
      this.metrics.moveRttMs = Math.max(0, Math.round(performance.now() - msg.c));
    }
  }

  _followCursorWhenZoomed() {
    if (this.scale <= 1.02 || !this.stage || !this.viewport) return;
    const info = this._getMediaDimensions();
    if (!info) return;
    const rect = this.stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const box = computeContainedBox(
      this.viewport.clientWidth || rect.width,
      this.viewport.clientHeight || rect.height,
      info.natW,
      info.natH
    );
    if (!box) return;

    const px = box.offX + this.cursorNx * box.drawW;
    const py = box.offY + this.cursorNy * box.drawH;
    const sx = this.tx + px * this.scale;
    const sy = this.ty + py * this.scale;

    const marginX = rect.width * CURSOR_PAN_MARGIN;
    const marginY = rect.height * CURSOR_PAN_MARGIN;
    let nextTx = this.tx;
    let nextTy = this.ty;

    if (sx < marginX) nextTx += (marginX - sx) * 0.45;
    else if (sx > rect.width - marginX) nextTx -= (sx - (rect.width - marginX)) * 0.45;

    if (sy < marginY) nextTy += (marginY - sy) * 0.45;
    else if (sy > rect.height - marginY) nextTy -= (sy - (rect.height - marginY)) * 0.45;

    if (nextTx !== this.tx || nextTy !== this.ty) {
      this.tx = nextTx;
      this.ty = nextTy;
      this._applyTransform();
    }
  }

  _getMediaDimensions() {
    const media = this.mode === "webrtc" ? this.videoEl : this.jpegEl;
    if (!media || media.classList?.contains("hidden")) return null;
    const natW = media.videoWidth || media.naturalWidth || this.displayWidth;
    const natH = media.videoHeight || media.naturalHeight || this.displayHeight;
    return { media, natW, natH };
  }

  _renderCursor() {
    if (!this.cursorEl || !this.showLocalCursor || !this.active || !this.viewport) return;
    const info = this._getMediaDimensions();
    if (!info) return;
    const box = computeContainedBox(
      this.viewport.clientWidth,
      this.viewport.clientHeight,
      info.natW,
      info.natH
    );
    if (!box) return;
    const px = box.offX + this.cursorNx * box.drawW;
    const py = box.offY + this.cursorNy * box.drawH;
    const cursorRatio = Math.max(0.55, Math.min(1.0, box.drawW / Math.max(1, this.displayWidth)));
    const invScale = cursorRatio / Math.max(1, this.scale);
    const hotX = this.cursorHotX * invScale;
    const hotY = this.cursorHotY * invScale;
    this.cursorEl.style.transform = `translate3d(${(px - hotX).toFixed(1)}px, ${(py - hotY).toFixed(1)}px, 0) scale(${invScale.toFixed(3)})`;
  }

  _renderStats() {
    if (!this.statsEl || !this.showStats || !this.active) return;
    const m = this.metrics;
    const transport =
      this.mode === "webrtc"
        ? `WebRTC H.264 (dc:${m.dcState})`
        : this.mode === "jpeg"
          ? "JPEG WS (ack)"
          : `đang nối (ice:${m.iceState})`;
    const drift = m.baseLagMs != null ? `${m.driftMs >= 0 ? "+" : ""}${m.driftMs}ms` : "—";
    const lines = [
      `${transport} | ${m.path}`,
      `${m.res} ${m.fps}fps ${m.kbps}kbps rớt:${m.dropped}`,
      `enc:${m.encMs}ms jit:${m.jitterMs}ms lag:${m.frameLagMs}ms drift:${drift}`,
      `RTT:${m.moveRttMs}ms CG:${m.cgMs}ms`,
    ];
    if (m.lastReason) lines.push(`trace:${m.lastReason}`);
    this.statsEl.textContent = lines.join("\n");
  }

  _prefersReducedMotion() {
    return Boolean(
      typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
    );
  }

  _clampTransform({ rubberBand = false } = {}) {
    const minS = this.fitMinScale();
    if (!rubberBand) {
      if (this.scale <= minS + 0.01) {
        this.scale = minS;
        if (minS <= 1.01) {
          this.tx = 0;
          this.ty = 0;
          return;
        }
      }
      if (this.scale > ZOOM_MAX) {
        this.scale = ZOOM_MAX;
      }
    }
    if (!this.stage) return;
    const rect = this.stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (this.scale <= 1) {
      const maxPull = rect.width * 0.14;
      const centeredTx = (rect.width * (1 - this.scale)) / 2;
      const centeredTy = (rect.height * (1 - this.scale)) / 2;
      this.tx = Math.max(centeredTx - maxPull, Math.min(centeredTx + maxPull, this.tx));
      this.ty = Math.max(centeredTy - maxPull, Math.min(centeredTy + maxPull, this.ty));
      return;
    }
    const minTx = rect.width * (1 - this.scale);
    let minTy = rect.height * (1 - this.scale);
    let maxTy = 0;
    const info = this._getMediaDimensions();
    if (info && this.scale >= minS - 0.01) {
      const box = computeContainedBox(rect.width, rect.height, info.natW, info.natH);
      if (box && box.drawH * this.scale >= rect.height - 1) {
        // Keep the actual drawn image filling the stage vertically (zero black bars!)
        minTy = rect.height - (box.offY + box.drawH) * this.scale;
        maxTy = -box.offY * this.scale;
      }
    }
    this.tx = Math.max(minTx, Math.min(0, this.tx));
    this.ty = Math.max(minTy, Math.min(maxTy, this.ty));
  }

  _applyTransform({ rubberBand = false, animate = false } = {}) {
    this._clampTransform({ rubberBand });
    if (this.viewport?.style) {
      if (this._zoomAnimTimer) {
        clearTimeout(this._zoomAnimTimer);
        this._zoomAnimTimer = null;
      }
      if (animate && !this._prefersReducedMotion()) {
        this.viewport.style.transition = "transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)";
        this._zoomAnimTimer = setTimeout(() => {
          this._zoomAnimTimer = null;
          if (this.viewport?.style) this.viewport.style.transition = "";
        }, 240);
      } else {
        this.viewport.style.transition = "";
      }
      this.viewport.style.transform = `translate3d(${this.tx.toFixed(1)}px, ${this.ty.toFixed(1)}px, 0) scale(${this.scale.toFixed(4)})`;
    }
    const minS = this.fitMinScale();
    if (this.zoomResetBtn) {
      const zoomed = this.scale > minS + 0.05;
      this.zoomResetBtn.classList?.toggle("hidden", !zoomed);
      this.zoomResetBtn.textContent = zoomed ? `${this.scale.toFixed(1)}x` : "1x";
    }
    this._renderCursor();
  }

  _updateBadge(text) {
    const labelEl =
      (typeof document !== "undefined" && document.getElementById("stream-badge-text")) ||
      this.badgeEl;
    if (labelEl) labelEl.textContent = text;
  }

  _setPlaceholder(visible, text = "", showCta = false) {
    this.placeholderEl?.classList?.toggle("hidden", !visible);
    if (text && this.placeholderTextEl) this.placeholderTextEl.textContent = text;
    if (typeof document !== "undefined") {
      const cta = document.getElementById("btn-stream-cta");
      cta?.classList?.toggle("hidden", !showCta);
    }
  }

  async _pushOptions() {
    const token = this.getToken();
    if (!token) return;
    try {
      await fetch("/api/stream/options", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          display_id: this.displayId,
          quality: this.quality,
          show_cursor: !this.showLocalCursor,
        }),
      });
    } catch {
      // ignore transient errors
    }
  }

  _clearTimers() {
    if (this.webrtcTimer) {
      clearTimeout(this.webrtcTimer);
      this.webrtcTimer = null;
    }
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
    if (this.jpegReconnectTimer) {
      clearTimeout(this.jpegReconnectTimer);
      this.jpegReconnectTimer = null;
    }
    if (this.webrtcUpgradeTimer) {
      clearTimeout(this.webrtcUpgradeTimer);
      this.webrtcUpgradeTimer = null;
    }
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    if (this.upgradePc) {
      try {
        this.upgradePc.close();
      } catch {
        // ignore
      }
      this.upgradePc = null;
    }
  }

  _markStopped(badgeText = "Đang chờ", placeholderText = "Nhấn Bắt đầu để xem màn hình Mac trực tiếp") {
    this.stop({ userInitiated: false });
    this._updateBadge(badgeText);
    this._setPlaceholder(true, placeholderText, true);
    this._setStreamState("error");
  }

  _trace(event, reason = "") {
    this.metrics.lastReason = reason || event;
    this._renderStats();
    const token = this.getToken();
    if (!token) return;
    const elapsed = this._connectStartedAt > 0 ? Math.round(performance.now() - this._connectStartedAt) : 0;
    fetch("/api/stream/trace", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        event,
        reason,
        mode: this.mode,
        transport_pref: this.transportPref,
        ice_state: this.pc ? this.pc.iceConnectionState : this.metrics.iceState,
        conn_state: this.pc ? this.pc.connectionState : "",
        dc_state: this.metrics.dcState,
        path: this.metrics.path,
        rtt_ms: Math.round(this.metrics.moveRttMs || 0),
        frames_decoded: this._lastDecodedForTrace || 0,
        elapsed_ms: elapsed,
      }),
    }).catch(() => undefined);
  }

  async _refreshPathHint(token) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 600);
      const r = await fetch("/api/metrics", {
        headers: { Authorization: `Bearer ${token}` },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (r.ok) {
        const md = await r.json();
        if (md.tailscale_path) {
          this.metrics.tailscalePath = md.tailscale_path;
          this.metrics.path = md.tailscale_path;
        }
      }
    } catch {
      // ignore timeout
    }
  }

  async start({ userInitiated = true } = {}) {
    if (userInitiated) {
      this.store?.setState({ autoStream: true });
    }
    this.stop({ userInitiated: false });

    const token = this.getToken();
    if (!token) {
      this._setPlaceholder(true, "Chưa có token ghép nối.", true);
      return;
    }

    this.active = true;
    this.framesReceived = 0;
    this.jpegRetryCount = 0;
    this.webrtcUpgradeAttempts = 0;
    this._lastDecodedForTrace = 0;
    this._connectStartedAt = performance.now();
    this.metrics.baseLagMs = null;
    this.metrics.tailscalePath = "";
    this.metrics.iceType = "";
    this.metrics.iceState = "new";
    this.metrics.dcState = "closed";
    this.metrics.lastReason = "";
    this._jpegBytesWindow = 0;
    this._jpegFramesWindow = 0;
    this._jpegWindowStart = performance.now();
    this.statsEl?.classList?.toggle("hidden", !this.showStats);
    this.cursorEl?.classList?.toggle("hidden", !this.showLocalCursor);

    this._acquireWakeLock();

    if (this.transportPref === "jpeg") {
      this._trace("jpeg_selected", "manual_jpeg");
      this._startJpegFallback("Chế độ JPEG", "manual_jpeg");
      return;
    }

    this._updateBadge("Đang kết nối…");
    this._setPlaceholder(true, "Đang mở luồng WebRTC H.264…", false);
    this._setStreamState("connecting");
    this._renderStats();
    this.onStateChange?.(true, "connecting");

    await this._refreshPathHint(token);
    if (!this.active) return;

    const timeouts = computeStreamTimeouts(this.metrics.path, this.metrics.moveRttMs);
    this.webrtcTimer = setTimeout(() => {
      if (!this.active || this.mode === "webrtc") return;
      if (this.transportPref === "webrtc") {
        this._trace("webrtc_connect_slow", "locked_webrtc_waiting");
        this._updateBadge("Đang chờ WebRTC (chậm)…");
        this._setStreamState("reconnecting");
        this.onStateChange?.(true, "webrtc_error");
      } else {
        this._startJpegFallback("WebRTC quá hạn → JPEG", "webrtc_connect_timeout");
      }
    }, timeouts.connectTimeoutMs);

    try {
      await this._startWebRTC(token, timeouts);
    } catch (err) {
      if (err?.fatal) {
        this._markStopped("Cần cấp quyền", err.message);
        return;
      }
      if (!this.active || this.mode === "webrtc") return;
      if (this.transportPref === "webrtc") {
        this._trace("webrtc_offer_error", err?.message || "offer_failed");
        this._updateBadge("WebRTC lỗi");
        this._setPlaceholder(true, err?.message || "Không mở được WebRTC H.264.", true);
        this._setStreamState("error");
        this.onStateChange?.(true, "webrtc_error");
      } else {
        this._startJpegFallback("Chuyển sang JPEG", "webrtc_offer_error");
      }
    }
  }

  _scheduleWebRTCUpgrade() {
    if (this.transportPref !== "auto" || !this.active || this.mode !== "jpeg") return;
    if (this.webrtcUpgradeAttempts >= WEBRTC_RETRY_MAX_ATTEMPTS) return;
    if (this.webrtcUpgradeTimer) clearTimeout(this.webrtcUpgradeTimer);

    this.webrtcUpgradeTimer = setTimeout(() => {
      this.webrtcUpgradeTimer = null;
      this._attemptWebRTCUpgrade();
    }, WEBRTC_RETRY_INTERVAL_MS);
  }

  async _attemptWebRTCUpgrade() {
    if (!this.active || this.mode !== "jpeg" || this.transportPref !== "auto") return;
    const token = this.getToken();
    if (!token) return;
    this.webrtcUpgradeAttempts += 1;

    const pc = new RTCPeerConnection({ iceServers: [] });
    this.upgradePc = pc;
    const dc = pc.createDataChannel("control", { ordered: false, maxRetransmits: 0 });
    let pendingStream = null;
    let settled = false;

    const cleanupProbe = () => {
      if (this.upgradePc === pc) this.upgradePc = null;
      try {
        dc.close();
      } catch {
        // ignore
      }
      try {
        pc.close();
      } catch {
        // ignore
      }
    };

    const failTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupProbe();
      this._scheduleWebRTCUpgrade();
    }, 8000);

    pc.ontrack = (event) => {
      const [stream] = event.streams;
      pendingStream = stream || new MediaStream([event.track]);
      const recv = event.receiver;
      if (recv) {
        try {
          if ("playoutDelayHint" in recv) recv.playoutDelayHint = 0;
          if ("jitterBufferTarget" in recv) recv.jitterBufferTarget = 0;
        } catch {
          // ignore
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (settled || !this.active || this.mode !== "jpeg" || this.upgradePc !== pc) return;
      if (pc.connectionState === "connected") {
        settled = true;
        clearTimeout(failTimer);
        this.upgradePc = null;
        this._swapToWebRTC(pc, dc, pendingStream, token);
      } else if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        settled = true;
        clearTimeout(failTimer);
        cleanupProbe();
        this._scheduleWebRTCUpgrade();
      }
    };

    try {
      pc.addTransceiver("video", { direction: "recvonly" });
      if (this.audio) pc.addTransceiver("audio", { direction: "recvonly" });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const resp = await fetch("/api/webrtc/offer", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          sdp: pc.localDescription.sdp,
          type: pc.localDescription.type,
          display_id: this.displayId,
          quality: this.quality,
          audio: this.audio,
          show_cursor: !this.showLocalCursor,
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const answer = await resp.json();
      if (!this.active || this.upgradePc !== pc || settled) {
        cleanupProbe();
        return;
      }
      await pc.setRemoteDescription(new RTCSessionDescription({ type: answer.type, sdp: answer.sdp }));
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(failTimer);
        cleanupProbe();
        this._scheduleWebRTCUpgrade();
      }
    }
  }

  _swapToWebRTC(pc, dc, stream, token) {
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.jpegObjectUrl) {
      URL.revokeObjectURL(this.jpegObjectUrl);
      this.jpegObjectUrl = null;
    }
    this.pc = pc;
    this.dc = dc;
    this.webrtcUpgradeAttempts = 0;
    this._wireDataChannel(pc, dc);
    if (this.videoEl && stream) {
      this.videoEl.srcObject = stream;
      this.videoEl.muted = !this.audio;
      this.videoEl.play().catch(() => undefined);
    }
    this.mode = "webrtc";
    this.jpegEl?.classList?.add("hidden");
    this.videoEl?.classList?.remove("hidden");
    this._setPlaceholder(false);
    this._updateBadge(this.audio ? "WebRTC + Âm thanh" : "WebRTC H.264");
    this._setStreamState("webrtc");
    this._trace("webrtc_upgraded", "from_jpeg");
    const timeouts = computeStreamTimeouts(this.metrics.path, this.metrics.moveRttMs);
    this._startStatsPoller(pc, token, timeouts);
    this.onStateChange?.(true, "webrtc");
  }

  _wireDataChannel(pc, dc) {
    dc.onopen = () => {
      if (this.pc !== pc) return;
      this.metrics.dcState = "open";
      this._renderStats();
    };
    dc.onclose = () => {
      if (this.pc !== pc) return;
      this.metrics.dcState = "closed";
      this._renderStats();
    };
    dc.onmessage = (ev) => {
      if (this.pc !== pc) return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.t === "cursor") {
          this.applyCursorSync(msg);
          this.onCursorSync?.(msg);
        }
      } catch {
        // ignore
      }
    };
  }

  async _startWebRTC(token, timeouts) {
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;

    const dc = pc.createDataChannel("control", { ordered: false, maxRetransmits: 0 });
    this.dc = dc;
    this._wireDataChannel(pc, dc);

    pc.addTransceiver("video", { direction: "recvonly" });
    if (this.audio) {
      pc.addTransceiver("audio", { direction: "recvonly" });
    }

    pc.ontrack = (event) => {
      if (!this.active || this.pc !== pc) return;
      const recv = event.receiver;
      if (recv) {
        try {
          if ("playoutDelayHint" in recv) recv.playoutDelayHint = 0;
          if ("jitterBufferTarget" in recv) recv.jitterBufferTarget = 0;
        } catch {
          // unsupported
        }
      }
      const [stream] = event.streams;
      if (this.videoEl) {
        this.videoEl.srcObject = stream || new MediaStream([event.track]);
        this.videoEl.muted = !this.audio;
        this.videoEl.play().catch(() => undefined);
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.pc !== pc) return;
      this.metrics.iceState = pc.iceConnectionState;
      this._renderStats();
    };

    pc.onconnectionstatechange = () => {
      if (!this.active || this.pc !== pc) return;
      if (pc.connectionState === "connected") {
        if (this.webrtcTimer) {
          clearTimeout(this.webrtcTimer);
          this.webrtcTimer = null;
        }
        if (this.disconnectTimer) {
          clearTimeout(this.disconnectTimer);
          this.disconnectTimer = null;
        }
        this.mode = "webrtc";
        this.jpegEl?.classList?.add("hidden");
        this.videoEl?.classList?.remove("hidden");
        this._setPlaceholder(false);
        this._updateBadge(this.audio ? "WebRTC + Âm thanh" : "WebRTC H.264");
        this._setStreamState("webrtc");
        this._trace("webrtc_connected", "ok");
        this._startStatsPoller(pc, token, timeouts);
        this.onStateChange?.(true, "webrtc");
      } else if (pc.connectionState === "disconnected") {
        if (!this.disconnectTimer) {
          this._updateBadge("Đang phục hồi WebRTC…");
          this._setStreamState("reconnecting");
          this.disconnectTimer = setTimeout(() => {
            this.disconnectTimer = null;
            if (!this.active || this.pc !== pc || pc.connectionState === "connected") return;
            if (this.transportPref === "webrtc") {
              this._trace("webrtc_disconnected", "locked_webrtc_retry");
              this._updateBadge("WebRTC mất kết nối");
              this._setStreamState("error");
              this.onStateChange?.(true, "webrtc_error");
            } else {
              this._startJpegFallback("Mất WebRTC → JPEG", "webrtc_disconnected_timeout");
            }
          }, timeouts.disconnectGraceMs);
        }
      } else if (pc.connectionState === "failed") {
        if (this.disconnectTimer) {
          clearTimeout(this.disconnectTimer);
          this.disconnectTimer = null;
        }
        if (!this.active) return;
        if (this.transportPref === "webrtc") {
          this._trace("webrtc_failed", "ice_failed");
          this._updateBadge("WebRTC thất bại");
          this._setPlaceholder(true, "Kết nối WebRTC H.264 thất bại.", true);
          this._setStreamState("error");
          this.onStateChange?.(true, "webrtc_error");
        } else {
          this._startJpegFallback("WebRTC lỗi → JPEG", "webrtc_connection_failed");
        }
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    const resp = await fetch("/api/webrtc/offer", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        sdp: pc.localDescription.sdp,
        type: pc.localDescription.type,
        display_id: this.displayId,
        quality: this.quality,
        audio: this.audio,
        show_cursor: !this.showLocalCursor,
      }),
    });

    if (!resp.ok) {
      let detail = "";
      try {
        const body = await resp.json();
        detail = body.detail || "";
      } catch {
        // ignore
      }
      const err = new Error(detail || `Lỗi WebRTC: ${resp.status}`);
      if (resp.status === 403 || resp.status === 401) err.fatal = true;
      throw err;
    }

    const answer = await resp.json();
    if (!this.active || this.pc !== pc) return;
    await pc.setRemoteDescription(new RTCSessionDescription({ type: answer.type, sdp: answer.sdp }));
  }

  _startStatsPoller(pc, token, timeouts) {
    if (this.statsTimer) clearInterval(this.statsTimer);
    this._prevBytes = 0;
    this._prevFrames = 0;
    this._prevStatsAt = performance.now();
    let lastDecodedCount = -1;
    let lastDecodeAdvanceAt = performance.now();
    let stallKfSentAt = 0;
    let pollTick = 0;

    this.statsTimer = setInterval(async () => {
      if (!this.active || this.pc !== pc) return;
      pollTick += 1;
      try {
        const report = await pc.getStats();
        let selectedPair = null;
        const candidates = {};
        const now = performance.now();
        report.forEach((s) => {
          if (s.type === "local-candidate" || s.type === "remote-candidate") {
            candidates[s.id] = s;
          }
          if (s.type === "candidate-pair" && (s.selected || s.nominated) && s.state === "succeeded") {
            selectedPair = s;
          }
          if (s.type === "inbound-rtp" && s.kind === "video") {
            const decoded = s.framesDecoded || 0;
            this._lastDecodedForTrace = decoded;
            if (decoded > lastDecodedCount) {
              lastDecodedCount = decoded;
              lastDecodeAdvanceAt = now;
              stallKfSentAt = 0;
            }
            if (pollTick % 2 === 0 || this._prevBytes === 0) {
              const dt = Math.max(0.1, (now - this._prevStatsAt) / 1000);
              if (this._prevBytes > 0) {
                this.metrics.kbps = Math.round(((s.bytesReceived - this._prevBytes) * 8) / dt / 1000);
              }
              if (this._prevFrames > 0) {
                this.metrics.fps = Math.round((decoded - this._prevFrames) / dt);
              }
              this._prevBytes = s.bytesReceived || 0;
              this._prevFrames = decoded;
              this._prevStatsAt = now;
            }
            if (s.frameWidth && s.frameHeight) {
              this.metrics.res = `${s.frameWidth}x${s.frameHeight}`;
            }
            if (s.jitterBufferEmittedCount > 0) {
              const jitMs = Math.round((s.jitterBufferDelay / s.jitterBufferEmittedCount) * 1000);
              this.metrics.jitterMs = jitMs;
              this.metrics.frameLagMs = jitMs;
              if (this.metrics.baseLagMs == null) this.metrics.baseLagMs = jitMs;
              this.metrics.driftMs = jitMs - this.metrics.baseLagMs;
            }
            this.metrics.dropped = s.framesDropped || 0;
          }
        });

        const effectivePath = this.metrics.tailscalePath || this.metrics.path;
        const curTimeouts = computeStreamTimeouts(effectivePath, this.metrics.moveRttMs);
        const stalledMs = now - lastDecodeAdvanceAt;
        const recentInput = now - this._lastInteractionAt < 3500;
        const kfThreshold = recentInput ? curTimeouts.stallKfInputMs : curTimeouts.stallKfIdleMs;
        if (stallKfSentAt === 0 && stalledMs >= kfThreshold) {
          stallKfSentAt = now;
          this.requestKeyframe();
        } else if (stallKfSentAt > 0 && now - stallKfSentAt >= curTimeouts.stallFallbackMs) {
          if (lastDecodedCount > 0 && pc.connectionState === "connected") {
            if (now - stallKfSentAt >= Math.max(8000, curTimeouts.stallFallbackMs)) {
              stallKfSentAt = now;
              this.requestKeyframe();
              this._trace("webrtc_stall_idr", `decoded_${lastDecodedCount}`);
            }
          } else if (this.transportPref === "webrtc") {
            stallKfSentAt = now;
            this.requestKeyframe();
            this._trace("webrtc_stalled_locked", `decoded_${lastDecodedCount}`);
          } else {
            this._startJpegFallback("WebRTC đứng hình → JPEG", "stall_zero_decoded");
            return;
          }
        }

        if (selectedPair) {
          const l = candidates[selectedPair.localCandidateId];
          const r = candidates[selectedPair.remoteCandidateId];
          const ct = r?.candidateType || l?.candidateType || "?";
          this.metrics.iceType = ct === "relay" ? "webrtc-relay" : `webrtc-${ct}`;
          if (!this.metrics.tailscalePath) {
            this.metrics.path = this.metrics.iceType;
          }
        }
        if (pollTick % 2 === 0) {
          const mr = await fetch("/api/metrics", {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (mr.ok) {
            const md = await mr.json();
            if (md.helper?.h264_enc_ms != null) this.metrics.encMs = md.helper.h264_enc_ms;
            if (md.tailscale_path) {
              this.metrics.tailscalePath = md.tailscale_path;
              this.metrics.path = md.tailscale_path;
            }
          }
        }
        this._renderStats();
      } catch {
        // ignore transient stats error
      }
    }, 500);
    void timeouts;
  }

  _startJpegFallback(reasonLabel, reasonCode = "fallback") {
    if (!this.active) return;
    if (reasonCode !== "manual_jpeg") {
      this._trace("webrtc_fallback", reasonCode);
    }
    this._clearTimers();
    if (this.dc) {
      try {
        this.dc.close();
      } catch {
        // ignore
      }
      this.dc = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    this.mode = "jpeg";
    this.videoEl?.classList?.add("hidden");
    this.jpegEl?.classList?.remove("hidden");
    this._updateBadge(reasonLabel || "JPEG");
    this._setPlaceholder(true, "Đang chờ khung hình JPEG từ Mac…", false);
    this._jpegBytesWindow = 0;
    this._jpegFramesWindow = 0;
    this._jpegWindowStart = performance.now();
    this._setStreamState("jpeg");
    this.onStateChange?.(true, "jpeg");
    this._scheduleWebRTCUpgrade();

    const proto = typeof location !== "undefined" && location.protocol === "https:" ? "wss:" : "ws:";
    const host = typeof location !== "undefined" ? location.host : "127.0.0.1:8765";
    const ws = new WebSocket(`${proto}//${host}/ws/screen`);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    let lastErrorMsg = "";
    let fatalError = false;
    const noFrameTimer = setTimeout(() => {
      if (this.active && this.ws === ws && this.mode === "jpeg" && this.framesReceived === 0) {
        this._markStopped(
          "Không có hình",
          lastErrorMsg || "Không nhận được khung hình từ Mac. Kiểm tra quyền Screen Recording."
        );
      }
    }, 6000);

    ws.onopen = () => {
      if (this.ws !== ws) return;
      ws.send(
        JSON.stringify({
          t: "auth",
          token: this.getToken(),
          protocol: this.getProtocol(),
          display_id: this.displayId,
          quality: this.quality,
          show_cursor: !this.showLocalCursor,
          frame_hdr: true,
        })
      );
    };

    ws.onmessage = (event) => {
      if (!this.active || this.ws !== ws) return;
      if (typeof event.data === "string") {
        try {
          const msg = JSON.parse(event.data);
          if (msg.t === "error" && msg.code === "protocol_mismatch") {
            fatalError = true;
            this.onProtocolMismatch?.();
          } else if (msg.t === "error") {
            lastErrorMsg = msg.message || "Lỗi capture màn hình";
            if (msg.code === "no_screen_recording_permission") fatalError = true;
          } else if (msg.t === "stats") {
            if (msg.tailscale_path) {
              this.metrics.tailscalePath = msg.tailscale_path;
              this.metrics.path = msg.tailscale_path;
            }
            if (msg.jpeg_dropped != null) this.metrics.dropped = msg.jpeg_dropped;
            if (msg.helper) {
              this.metrics.capFps = msg.helper.cap_fps || 0;
              this.metrics.encMs = msg.helper.jpeg_enc_ms || 0;
              if (msg.helper.jpeg_width && msg.helper.jpeg_height) {
                this.metrics.res = `${msg.helper.jpeg_width}x${msg.helper.jpeg_height}`;
              }
            }
            this._renderStats();
          }
        } catch {
          // ignore
        }
        return;
      }

      clearTimeout(noFrameTimer);
      this.jpegRetryCount = 0;
      const buf = event.data;
      let seq = 0;
      let jpegSlice = buf;
      let serverMs = 0;
      if (buf.byteLength > 12) {
        const view = new DataView(buf);
        seq = view.getUint32(0, false);
        serverMs = view.getUint32(4, false);
        const encX10 = view.getUint16(8, false);
        this.metrics.encMs = Number((encX10 / 10).toFixed(1));
        jpegSlice = buf.slice(12);
      }

      const nowPerf = performance.now();
      this._jpegBytesWindow += buf.byteLength;
      this._jpegFramesWindow += 1;
      const winSec = (nowPerf - this._jpegWindowStart) / 1000;
      if (winSec >= 1.0) {
        this.metrics.fps = Math.round(this._jpegFramesWindow / winSec);
        this.metrics.kbps = Math.round((this._jpegBytesWindow * 8) / winSec / 1000);
        this._jpegBytesWindow = 0;
        this._jpegFramesWindow = 0;
        this._jpegWindowStart = nowPerf;
      }

      if (serverMs > 0) {
        const clientNow = Date.now() >>> 0;
        const rawDiff = (clientNow - serverMs) | 0;
        if (Math.abs(rawDiff) < 10000) {
          this.metrics.frameLagMs = Math.max(0, rawDiff);
          if (this.metrics.baseLagMs == null) this.metrics.baseLagMs = this.metrics.frameLagMs;
          this.metrics.driftMs = this.metrics.frameLagMs - this.metrics.baseLagMs;
        }
      }

      const blob = new Blob([jpegSlice], { type: "image/jpeg" });
      const nextUrl = URL.createObjectURL(blob);
      const prevUrl = this.jpegObjectUrl;
      this.jpegObjectUrl = nextUrl;

      const sendAck = () => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ t: "ack", seq }));
        }
      };

      if (this.jpegEl) {
        this.jpegEl.onload = () => {
          if (prevUrl) URL.revokeObjectURL(prevUrl);
          this._renderCursor();
          sendAck();
        };
        this.jpegEl.onerror = () => {
          if (prevUrl) URL.revokeObjectURL(prevUrl);
          sendAck();
        };
        this.jpegEl.src = nextUrl;
      }

      this.framesReceived += 1;
      if (this.framesReceived === 1) {
        this._setPlaceholder(false);
        this._updateBadge("Chế độ tương thích");
      }
      this._renderStats();
    };

    ws.onclose = (ev) => {
      clearTimeout(noFrameTimer);
      if (this.ws !== ws || !this.active) return;
      const isAuthFatal =
        fatalError ||
        (ev.code === 1008 &&
          (ev.reason === "invalid_token" || ev.reason === "no_permission" || ev.reason === "protocol_mismatch"));
      if (!isAuthFatal && this.jpegRetryCount < 5) {
        this.jpegRetryCount += 1;
        const waitMs = Math.min(4000, 800 * Math.pow(1.6, this.jpegRetryCount - 1));
        this._updateBadge(`Đang nối lại (${this.jpegRetryCount})…`);
        this._setStreamState("reconnecting");
        this.jpegReconnectTimer = setTimeout(() => {
          if (this.active) this._startJpegFallback("Đang nối lại JPEG…");
        }, waitMs);
        return;
      }
      this._markStopped(
        lastErrorMsg ? "Lỗi" : "Đã ngắt luồng",
        lastErrorMsg || "Luồng màn hình đã đóng. Nhấn Bắt đầu để thử lại."
      );
    };
  }

  stop({ userInitiated = true } = {}) {
    if (userInitiated) {
      this._pausedForLifecycle = false;
      this.store?.setState({ autoStream: false });
    }
    this.active = false;
    this.mode = "idle";
    this._clearTimers();
    this._releaseWakeLock();

    if (this.dragActive || this.store?.getState().dragging) {
      this.dragActive = false;
      this.store?.setState({ dragging: false });
      this.gestureEngine?.syncDrag(false);
      this.sendControl({ t: "up", btn: "left" });
    }
    if (this.dc) {
      try {
        this.dc.close();
      } catch {
        // ignore
      }
      this.dc = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.jpegObjectUrl) {
      URL.revokeObjectURL(this.jpegObjectUrl);
      this.jpegObjectUrl = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
      this.videoEl.classList?.add("hidden");
    }
    this.jpegEl?.classList?.add("hidden");
    this.cursorEl?.classList?.add("hidden");
    this.statsEl?.classList?.add("hidden");
    this._setPlaceholder(true, "Nhấn Bắt đầu để xem màn hình Mac trực tiếp", true);
    this._updateBadge("Đang chờ");
    // NOTE: Deliberately preserve store.privacyDim across stream stop/restart!
    this._setStreamState("idle");
    this.onStateChange?.(false, "idle");
  }

  destroy() {
    if (this._zoomAnimTimer) {
      clearTimeout(this._zoomAnimTimer);
      this._zoomAnimTimer = null;
    }
    this.stop({ userInitiated: false });
    this.gestureEngine?.destroy();
    this._unsubStore?.();
    if (typeof window !== "undefined" && window.removeEventListener) {
      window.removeEventListener("resize", this._onResize);
    }
    if (typeof document !== "undefined" && document.removeEventListener) {
      document.removeEventListener("visibilitychange", this._onVisibilityChange);
    }
  }
}

/**
 * Live Screen client: WebRTC H.264/audio + unordered DataChannel primary with
 * automatic fallback to ACK-flow-controlled JPEG over WebSocket (/ws/screen),
 * local predicted cursor overlay, jitter-buffer tuning, and live telemetry HUD.
 */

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

/**
 * Adaptive WebRTC timeout thresholds based on Tailscale path & control RTT.
 * Avoids falsely abandoning WebRTC H.264 over high-latency DERP relays.
 */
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

/**
 * Sequence-numbered client-side cursor reconciliation.
 * Prevents stale 1-RTT-old server replies from yanking/resetting the local cursor
 * backward during rapid multi-swipes, while still converging to the exact Mac pixel
 * once in-flight deltas are acknowledged.
 */
export function reconcileCursor(state, msg) {
  if (typeof msg.nx !== "number" || typeof msg.ny !== "number") {
    return false;
  }

  // Authoritative idle update from Mac (initial connect or physical MacBook trackpad)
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
      return false; // Drop stale out-of-order reply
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

  // Legacy reply without seq: only apply when no local moves are in flight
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
    getToken,
    getProtocol,
    sendControl,
    onStateChange,
    onProtocolMismatch,
    onCursorSync,
    onTapClick,
  }) {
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
    this.getToken = getToken;
    this.getProtocol = getProtocol;
    this.sendControl = sendControl;
    this.onStateChange = onStateChange;
    this.onProtocolMismatch = onProtocolMismatch;
    this.onCursorSync = onCursorSync;
    this.onTapClick = onTapClick;

    this.active = false;
    this.mode = "idle"; // "idle" | "webrtc" | "jpeg"
    this.transportPref = "auto"; // "auto" | "webrtc" | "jpeg"
    this.displayId = 1;
    this.quality = "auto";
    this.audio = false;
    this.showLocalCursor = true;
    this.showStats = false; // Default OFF per UX audit
    this.dragActive = false;
    this._connectStartedAt = 0;
    this._lastDecodedForTrace = 0;

    this.pc = null;
    this.dc = null;
    this.ws = null;
    this.webrtcTimer = null;
    this.disconnectTimer = null;
    this.jpegReconnectTimer = null;
    this.jpegRetryCount = 0;
    this.statsTimer = null;
    this.jpegObjectUrl = null;
    this.framesReceived = 0;

    // Predicted cursor normalized coords [0..1] + sequence reconciliation + OS shape cache
    this.cursorNx = 0.5;
    this.cursorNy = 0.5;
    this.moveSeq = 0;
    this.lastAckedSeq = 0;
    this.pendingMoves = [];
    this.displayWidth = 1512;
    this.displayHeight = 982;
    this.cursorImgEl = this.cursorEl?.querySelector("#local-cursor-img") || null;
    this.cursorSvgEl = this.cursorEl?.querySelector("#local-cursor-svg") || null;
    this.cursorShapes = new Map();
    this.cursorShapeId = "";
    this.cursorHotX = 1;
    this.cursorHotY = 1;
    this.cursorPtW = 18;
    this.cursorPtH = 18;
    this.cursorIsIBeam = false;
    this._lastInteractionAt = 0;
    this._lastStageTapAt = 0;

    // Telemetry state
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

    // Zoom & pan state
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.screenAsTrackpad = true;
    this.fullscreen = false;
    this.touchState = null;

    this._bindStageTouch();
    this.videoEl?.addEventListener("loadedmetadata", () => this._renderCursor());
    this.videoEl?.addEventListener("resize", () => this._renderCursor());
    window.addEventListener("resize", () => {
      this._clampTransform();
      this._applyTransform();
      this._renderCursor();
    });
  }

  setDisplay(displayId, width = null, height = null) {
    this.displayId = Number(displayId) || 1;
    if (width) this.displayWidth = width;
    if (height) this.displayHeight = height;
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
      this.start();
    }
  }

  retryWebRTC() {
    if (this.transportPref === "jpeg") {
      this.transportPref = "auto";
    }
    this.start();
  }

  setAudio(enabled) {
    this.audio = Boolean(enabled);
    this.videoEl.muted = !this.audio;
    if (this.active && (this.mode === "webrtc" || this.mode === "idle")) {
      this.start();
    }
  }

  setLocalCursorEnabled(enabled) {
    this.showLocalCursor = Boolean(enabled);
    this.cursorEl?.classList.toggle("hidden", !this.showLocalCursor || !this.active);
    if (this.active) this._pushOptions();
  }

  setStatsVisible(enabled) {
    this.showStats = Boolean(enabled);
    this.statsEl?.classList.toggle("hidden", !this.showStats || !this.active);
    if (this.showStats && this.active) this._renderStats();
  }

  setFullscreen(enabled) {
    this.fullscreen = Boolean(enabled);
    document.body.classList.toggle("fullscreen-screen", this.fullscreen);
    if (!this.fullscreen) {
      this.resetZoom();
      if (this.dragActive) this.setDragActive(false);
    }
    requestAnimationFrame(() => this._renderCursor());
  }

  setScreenAsTrackpad(enabled) {
    this.screenAsTrackpad = Boolean(enabled);
  }

  setDragActive(enabled) {
    const next = Boolean(enabled);
    if (this.dragActive === next) return true;
    this.dragActive = next;
    return this.sendControl({ t: next ? "down" : "up", btn: "left" });
  }

  resetZoom() {
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this._applyTransform();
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
    this.cursorImgEl.classList.remove("hidden");
    this.cursorSvgEl?.classList.add("hidden");
    this._renderCursor();
  }

  // Send move over unordered WebRTC DataChannel when open and not dragging; else reliable WS.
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
      if (this.showLocalCursor) {
        this.cursorNx = clamp01(this.cursorNx + dnx);
        this.cursorNy = clamp01(this.cursorNy + dny);
        this._renderCursor();
      }
    }
    if (!reliable && !this.dragActive && this.dc && this.dc.readyState === "open") {
      this.dc.send(JSON.stringify(msg));
      return true;
    }
    return this.sendControl(msg);
  }

  applyCursorSync(msg) {
    if (typeof msg.w === "number" && msg.w > 0) this.displayWidth = msg.w;
    if (typeof msg.h === "number" && msg.h > 0) this.displayHeight = msg.h;
    if (reconcileCursor(this, msg)) {
      this._renderCursor();
    }
    if (typeof msg.cg_ms === "number") {
      this.metrics.cgMs = msg.cg_ms;
    }
    if (typeof msg.c === "number") {
      this.metrics.moveRttMs = Math.max(0, Math.round(performance.now() - msg.c));
    }
  }

  _getMediaDimensions() {
    const media = this.mode === "webrtc" ? this.videoEl : this.jpegEl;
    if (!media || media.classList.contains("hidden")) return null;
    const natW = media.videoWidth || media.naturalWidth || this.displayWidth;
    const natH = media.videoHeight || media.naturalHeight || this.displayHeight;
    return { media, natW, natH };
  }

  _renderCursor() {
    if (!this.cursorEl || !this.showLocalCursor || !this.active) return;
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
    // Scale cursor hotspot cleanly relative to displayed video size vs Mac logical size.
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

  _clampTransform() {
    if (this.scale <= 1.01) {
      this.scale = 1;
      this.tx = 0;
      this.ty = 0;
      return;
    }
    const rect = this.stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const minTx = rect.width * (1 - this.scale);
    const minTy = rect.height * (1 - this.scale);
    this.tx = Math.max(minTx, Math.min(0, this.tx));
    this.ty = Math.max(minTy, Math.min(0, this.ty));
  }

  _applyTransform() {
    this._clampTransform();
    this.viewport.style.transform = `translate3d(${this.tx.toFixed(1)}px, ${this.ty.toFixed(1)}px, 0) scale(${this.scale.toFixed(4)})`;
    this.zoomResetBtn.classList.toggle("hidden", this.scale <= 1.02);
    this._renderCursor();
  }

  _updateBadge(text) {
    this.badgeEl.textContent = text;
  }

  _setPlaceholder(visible, text = "", showCta = false) {
    this.placeholderEl.classList.toggle("hidden", !visible);
    if (text) this.placeholderTextEl.textContent = text;
    const cta = document.getElementById("btn-stream-cta");
    if (cta) cta.classList.toggle("hidden", !showCta);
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
      // ignore transient network errors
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
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  _markStopped(badgeText = "Đang chờ", placeholderText = "Nhấn Bắt đầu để xem màn hình Mac trực tiếp") {
    this.stop();
    this._updateBadge(badgeText);
    this._setPlaceholder(true, placeholderText, true);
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
      // ignore timeout; fallback to existing metrics
    }
  }

  async start() {
    this.stop();
    const token = this.getToken();
    if (!token) {
      this._setPlaceholder(true, "Chưa có token ghép nối.", true);
      return;
    }

    this.active = true;
    this.framesReceived = 0;
    this.jpegRetryCount = 0;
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
    this.statsEl?.classList.toggle("hidden", !this.showStats);
    this.cursorEl?.classList.toggle("hidden", !this.showLocalCursor);

    if (this.transportPref === "jpeg") {
      this._trace("jpeg_selected", "manual_jpeg");
      this._startJpegFallback("Chế độ JPEG", "manual_jpeg");
      return;
    }

    this._updateBadge("Đang kết nối…");
    this._setPlaceholder(true, "Đang mở luồng WebRTC H.264…", false);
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
        this.onStateChange?.(true, "webrtc_error");
      } else {
        this._startJpegFallback("WebRTC quá hạn → JPEG", "webrtc_connect_timeout");
      }
    }, timeouts.connectTimeoutMs);

    try {
      await this._startWebRTC(token, timeouts);
    } catch (err) {
      if (err && err.fatal) {
        this._markStopped("Cần cấp quyền", err.message);
        return;
      }
      if (!this.active || this.mode === "webrtc") return;
      if (this.transportPref === "webrtc") {
        this._trace("webrtc_offer_error", err?.message || "offer_failed");
        this._updateBadge("WebRTC lỗi");
        this._setPlaceholder(true, err?.message || "Không mở được WebRTC H.264.", true);
        this.onStateChange?.(true, "webrtc_error");
      } else {
        this._startJpegFallback("Chuyển sang JPEG", "webrtc_offer_error");
      }
    }
  }

  async _startWebRTC(token, timeouts) {
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;

    const dc = pc.createDataChannel("control", { ordered: false, maxRetransmits: 0 });
    this.dc = dc;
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
          // unsupported in this browser version
        }
      }
      const [stream] = event.streams;
      this.videoEl.srcObject = stream || new MediaStream([event.track]);
      this.videoEl.muted = !this.audio;
      this.videoEl.play().catch(() => undefined);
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
        this.jpegEl.classList.add("hidden");
        this.videoEl.classList.remove("hidden");
        this._setPlaceholder(false);
        this._updateBadge(this.audio ? "WebRTC + Âm thanh" : "WebRTC H.264");
        this._trace("webrtc_connected", "ok");
        this._startStatsPoller(pc, token, timeouts);
        this.onStateChange?.(true, "webrtc");
      } else if (pc.connectionState === "disconnected") {
        if (!this.disconnectTimer) {
          this._updateBadge("Đang phục hồi WebRTC…");
          this.disconnectTimer = setTimeout(() => {
            this.disconnectTimer = null;
            if (!this.active || this.pc !== pc || pc.connectionState === "connected") return;
            if (this.transportPref === "webrtc") {
              this._trace("webrtc_disconnected", "locked_webrtc_retry");
              this._updateBadge("WebRTC mất kết nối");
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

        // Freeze / stall detector with adaptive RTT-aware thresholds.
        // Never dump an already-working WebRTC stream onto high-bandwidth JPEG
        // just because a static screen or DERP relay pauses framesDecoded briefly.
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
            // Locked WebRTC mode: re-request IDR without falling back to JPEG.
            stallKfSentAt = now;
            this.requestKeyframe();
            this._trace("webrtc_stalled_locked", `decoded_${lastDecodedCount}`);
          } else {
            this._startJpegFallback(
              "WebRTC đứng hình → JPEG",
              "stall_zero_decoded"
            );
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
    this.videoEl.classList.add("hidden");
    this.jpegEl.classList.remove("hidden");
    this._updateBadge(reasonLabel || "JPEG");
    this._setPlaceholder(true, "Đang chờ khung hình JPEG từ Mac…", false);
    this._jpegBytesWindow = 0;
    this._jpegFramesWindow = 0;
    this._jpegWindowStart = performance.now();
    this.onStateChange?.(true, "jpeg");

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/ws/screen`);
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

      this.framesReceived += 1;
      if (this.framesReceived === 1) {
        this._setPlaceholder(false);
        this._updateBadge("JPEG Trực tiếp");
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

  stop() {
    this.active = false;
    this.mode = "idle";
    this._lastStageTapAt = 0;
    this._clearTimers();
    if (this.dragActive) {
      this.dragActive = false;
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
    this.videoEl.srcObject = null;
    this.videoEl.classList.add("hidden");
    this.jpegEl.classList.add("hidden");
    this.cursorEl?.classList.add("hidden");
    this.statsEl?.classList.add("hidden");
    this._setPlaceholder(true, "Nhấn Bắt đầu để xem màn hình Mac trực tiếp", true);
    this._updateBadge("Đang chờ");
    this.onStateChange?.(false, "idle");
  }

  _normalizedCoord(clientX, clientY) {
    const info = this._getMediaDimensions();
    if (!info) return null;
    const vpRect = this.viewport.getBoundingClientRect();
    const box = computeContainedBox(vpRect.width, vpRect.height, info.natW, info.natH);
    if (!box || box.drawW <= 0 || box.drawH <= 0) return null;
    const imgLeft = vpRect.left + box.offX;
    const imgTop = vpRect.top + box.offY;
    return {
      nx: Math.max(0, Math.min(1, (clientX - imgLeft) / box.drawW)),
      ny: Math.max(0, Math.min(1, (clientY - imgTop) / box.drawH)),
    };
  }

  _bindStageTouch() {
    window.addEventListener("blur", () => {
      this.touchState = null;
      this._lastStageTapAt = 0;
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") {
        this.touchState = null;
        this._lastStageTapAt = 0;
      }
    });
    this.stage.addEventListener(
      "touchstart",
      (e) => {
        if (!this.active || e.target.closest("button")) return;
        e.preventDefault();
        if (e.touches.length === 1) {
          const t = e.touches[0];
          this.touchState = {
            kind: "single",
            startX: t.clientX,
            startY: t.clientY,
            lastX: t.clientX,
            lastY: t.clientY,
            startTime: performance.now(),
            moved: 0,
          };
        } else if (e.touches.length === 2) {
          const [a, b] = e.touches;
          this.touchState = {
            kind: "two",
            startDist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
            startScale: this.scale,
            startMidX: (a.clientX + b.clientX) / 2,
            startMidY: (a.clientY + b.clientY) / 2,
            lastMidX: (a.clientX + b.clientX) / 2,
            lastMidY: (a.clientY + b.clientY) / 2,
            startTx: this.tx,
            startTy: this.ty,
            startTime: performance.now(),
            moved: 0,
            pinched: false,
            scrolled: false,
          };
        }
      },
      { passive: false }
    );

    this.stage.addEventListener(
      "touchmove",
      (e) => {
        if (!this.touchState) return;
        e.preventDefault();
        if (this.touchState.kind === "two" && e.touches.length === 2) {
          const [a, b] = e.touches;
          const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
          const midX = (a.clientX + b.clientX) / 2;
          const midY = (a.clientY + b.clientY) / 2;
          const dMidX = midX - this.touchState.lastMidX;
          const dMidY = midY - this.touchState.lastMidY;
          this.touchState.lastMidX = midX;
          this.touchState.lastMidY = midY;
          this.touchState.moved += Math.hypot(dMidX, dMidY);

          const spreadDelta = Math.abs(dist - this.touchState.startDist);
          if (spreadDelta > 28) this.touchState.pinched = true;

          // In fullscreen Trackpad mode at 1x, parallel 2-finger drag scrolls the Mac.
          if (
            this.fullscreen &&
            this.screenAsTrackpad &&
            this.scale <= 1.02 &&
            !this.touchState.pinched
          ) {
            if (this.touchState.moved > 6) this.touchState.scrolled = true;
            if (this.touchState.scrolled) {
              this.sendControl({
                t: "scroll",
                dx: Math.round(dMidX * 1.4),
                dy: Math.round(dMidY * 1.4),
              });
            }
            return;
          }

          // Focal-point pinch zoom & pan around current finger midpoint
          const stageRect = this.stage.getBoundingClientRect();
          const newScale = Math.max(
            1,
            Math.min(4, this.touchState.startScale * (dist / Math.max(10, this.touchState.startDist)))
          );
          const startLocalX = this.touchState.startMidX - stageRect.left;
          const startLocalY = this.touchState.startMidY - stageRect.top;
          const curLocalX = midX - stageRect.left;
          const curLocalY = midY - stageRect.top;
          const contentX = (startLocalX - this.touchState.startTx) / this.touchState.startScale;
          const contentY = (startLocalY - this.touchState.startTy) / this.touchState.startScale;

          this.scale = newScale;
          this.tx = curLocalX - contentX * newScale;
          this.ty = curLocalY - contentY * newScale;
          this._applyTransform();
        } else if (this.touchState.kind === "single" && e.touches.length === 1) {
          const t = e.touches[0];
          const dx = t.clientX - this.touchState.lastX;
          const dy = t.clientY - this.touchState.lastY;
          this.touchState.lastX = t.clientX;
          this.touchState.lastY = t.clientY;
          this.touchState.moved += Math.hypot(dx, dy);

          if (this.fullscreen && this.screenAsTrackpad) {
            this.sendFastMove(
              {
                t: "move",
                dx: Number((dx * 1.4).toFixed(2)),
                dy: Number((dy * 1.4).toFixed(2)),
                c: Math.round(performance.now()),
              },
              { reliable: this.dragActive }
            );
          } else if (this.scale > 1.02) {
            this.tx += dx;
            this.ty += dy;
            this._applyTransform();
          }
        }
      },
      { passive: false }
    );

    this.stage.addEventListener(
      "touchcancel",
      () => {
        this.touchState = null;
      },
      { passive: false }
    );

    this.stage.addEventListener(
      "touchend",
      (e) => {
        if (!this.touchState) return;
        const st = this.touchState;
        if (e.touches.length === 0) {
          this.touchState = null;
          const elapsed = performance.now() - st.startTime;
          if (
            st.kind === "two" &&
            this.fullscreen &&
            this.screenAsTrackpad &&
            !st.pinched &&
            !st.scrolled &&
            st.moved < 12 &&
            elapsed < 260
          ) {
            this.sendControl({ t: "click", btn: "right", count: 1 });
            return;
          }
          if (st.kind === "single" && st.moved < 10 && elapsed < 280) {
            this.noteInteraction();
            if (this.fullscreen && this.screenAsTrackpad) {
              const now = performance.now();
              const isDouble = this._lastStageTapAt > 0 && now - this._lastStageTapAt < 300;
              this._lastStageTapAt = isDouble ? 0 : now;
              this.sendControl({ t: "click", btn: "left", count: isDouble ? 2 : 1 });
              this.onTapClick?.("left");
            } else {
              const coord = this._normalizedCoord(st.startX, st.startY);
              if (coord) {
                const seq = ++this.moveSeq;
                this.pendingMoves = [];
                this.lastAckedSeq = seq;
                this.cursorNx = coord.nx;
                this.cursorNy = coord.ny;
                this._renderCursor();
                this.sendControl({
                  t: "move_abs",
                  nx: Number(coord.nx.toFixed(4)),
                  ny: Number(coord.ny.toFixed(4)),
                  display_id: this.displayId,
                  seq,
                });
                this.sendControl({ t: "click", btn: "left", count: 1 });
                this.onTapClick?.("left");
              }
            }
          }
        }
      },
      { passive: false }
    );
  }
}

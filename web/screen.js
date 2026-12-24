/**
 * Live Screen client: WebRTC H.264/audio + unordered DataChannel primary with
 * automatic fallback to ACK-flow-controlled JPEG over WebSocket (/ws/screen),
 * local predicted cursor overlay, jitter-buffer tuning, and live telemetry HUD.
 */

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

    this.active = false;
    this.mode = "idle"; // "idle" | "webrtc" | "jpeg"
    this.displayId = 1;
    this.quality = "auto";
    this.audio = false;
    this.showLocalCursor = true;
    this.showStats = true;

    this.pc = null;
    this.dc = null;
    this.ws = null;
    this.webrtcTimer = null;
    this.statsTimer = null;
    this.jpegObjectUrl = null;
    this.framesReceived = 0;

    // Predicted cursor normalized coords [0..1]
    this.cursorNx = 0.5;
    this.cursorNy = 0.5;
    this.displayWidth = 1512;
    this.displayHeight = 982;

    // Telemetry state
    this.metrics = {
      path: "?",
      iceState: "new",
      dcState: "closed",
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
    this._decoding = false;

    // Zoom & pan state
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.screenAsTrackpad = true;
    this.fullscreen = false;
    this.touchState = null;

    this._bindStageTouch();
    window.addEventListener("resize", () => this._renderCursor());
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

  setAudio(enabled) {
    this.audio = Boolean(enabled);
    this.videoEl.muted = !this.audio;
    if (this.active && this.mode === "webrtc") {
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
  }

  setFullscreen(enabled) {
    this.fullscreen = Boolean(enabled);
    document.body.classList.toggle("fullscreen-screen", this.fullscreen);
    if (!this.fullscreen) this.resetZoom();
    requestAnimationFrame(() => this._renderCursor());
  }

  setScreenAsTrackpad(enabled) {
    this.screenAsTrackpad = Boolean(enabled);
  }

  resetZoom() {
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this._applyTransform();
  }

  // Send move over unordered WebRTC DataChannel when open, else WS fallback.
  sendFastMove(payload) {
    if (this.showLocalCursor && payload.t === "move") {
      this.cursorNx = Math.max(0, Math.min(1, this.cursorNx + payload.dx / Math.max(1, this.displayWidth)));
      this.cursorNy = Math.max(0, Math.min(1, this.cursorNy + payload.dy / Math.max(1, this.displayHeight)));
      this._renderCursor();
    }
    if (this.dc && this.dc.readyState === "open") {
      this.dc.send(JSON.stringify(payload));
      return true;
    }
    return this.sendControl(payload);
  }

  applyCursorSync(msg) {
    if (typeof msg.nx === "number" && typeof msg.ny === "number") {
      this.cursorNx = msg.nx;
      this.cursorNy = msg.ny;
      this._renderCursor();
    }
    if (typeof msg.cg_ms === "number") {
      this.metrics.cgMs = msg.cg_ms;
    }
    if (typeof msg.c === "number") {
      this.metrics.moveRttMs = Math.max(0, Math.round(performance.now() - msg.c));
    }
  }

  _renderCursor() {
    if (!this.cursorEl || !this.showLocalCursor || !this.active) return;
    const media = this.mode === "webrtc" ? this.videoEl : this.jpegEl;
    if (media.classList.contains("hidden")) return;
    const vpRect = this.viewport.getBoundingClientRect();
    const natW = media.videoWidth || media.naturalWidth || this.displayWidth;
    const natH = media.videoHeight || media.naturalHeight || this.displayHeight;
    if (vpRect.width <= 0 || vpRect.height <= 0 || natW <= 0 || natH <= 0) return;

    // Account for `object-fit: contain` letterboxing inside viewport.
    const boxW = this.viewport.clientWidth;
    const boxH = this.viewport.clientHeight;
    const imgAspect = natW / natH;
    const boxAspect = boxW / Math.max(1, boxH);
    let drawW, drawH, offX, offY;
    if (imgAspect > boxAspect) {
      drawW = boxW;
      drawH = boxW / imgAspect;
      offX = 0;
      offY = (boxH - drawH) / 2;
    } else {
      drawH = boxH;
      drawW = boxH * imgAspect;
      offX = (boxW - drawW) / 2;
      offY = 0;
    }
    const px = offX + this.cursorNx * drawW;
    const py = offY + this.cursorNy * drawH;
    this.cursorEl.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
  }

  _renderStats() {
    if (!this.statsEl || !this.showStats || !this.active) return;
    const m = this.metrics;
    const transport =
      this.mode === "webrtc"
        ? `WebRTC H.264 (dc:${m.dcState})`
        : this.mode === "jpeg"
          ? "JPEG WS (ack)"
          : `connecting (ice:${m.iceState})`;
    const drift = m.baseLagMs != null ? `${m.driftMs >= 0 ? "+" : ""}${m.driftMs}ms` : "—";
    this.statsEl.textContent = [
      `${transport} | ${m.path}`,
      `${m.res} ${m.fps}fps ${m.kbps}kbps drop:${m.dropped}`,
      `enc:${m.encMs}ms jit:${m.jitterMs}ms lag:${m.frameLagMs}ms drift:${drift}`,
      `move RTT:${m.moveRttMs}ms CG:${m.cgMs}ms`,
    ].join("\n");
  }

  _applyTransform() {
    this.viewport.style.transform = `translate3d(${this.tx}px, ${this.ty}px, 0) scale(${this.scale})`;
    this.zoomResetBtn.classList.toggle("hidden", this.scale <= 1.02);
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

  async start() {
    this.stop();
    const token = this.getToken();
    if (!token) {
      this._setPlaceholder(true, "Chưa có token ghép nối.", true);
      return;
    }

    this.active = true;
    this.framesReceived = 0;
    this.metrics.baseLagMs = null;
    this.metrics.iceState = "new";
    this.metrics.dcState = "closed";
    this._jpegBytesWindow = 0;
    this._jpegFramesWindow = 0;
    this._jpegWindowStart = performance.now();
    this._updateBadge("Connecting…");
    this._setPlaceholder(true, "Đang mở luồng WebRTC H.264…", false);
    this.statsEl?.classList.toggle("hidden", !this.showStats);
    this.cursorEl?.classList.toggle("hidden", !this.showLocalCursor);
    this._renderStats();
    this.onStateChange?.(true, "connecting");

    // 8s timeout lets ICE negotiate even over DERP relay before falling back to JPEG.
    this.webrtcTimer = setTimeout(() => {
      if (this.active && this.mode !== "webrtc") {
        this._startJpegFallback("WebRTC timeout → JPEG");
      }
    }, 8000);

    try {
      await this._startWebRTC(token);
    } catch (err) {
      if (err && err.fatal) {
        this.stop();
        this._updateBadge("Permission required");
        this._setPlaceholder(true, err.message, true);
        return;
      }
      if (this.active && this.mode !== "webrtc") {
        this._startJpegFallback("Fallback JPEG");
      }
    }
  }

  async _startWebRTC(token) {
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;

    // Unordered, unreliable DataChannel for lowest-latency mouse moves.
    const dc = pc.createDataChannel("control", { ordered: false, maxRetransmits: 0 });
    this.dc = dc;
    dc.onopen = () => {
      this.metrics.dcState = "open";
      this._renderStats();
    };
    dc.onclose = () => {
      this.metrics.dcState = "closed";
      this._renderStats();
    };
    dc.onmessage = (ev) => {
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
      if (!this.active) return;
      // Minimize jitter buffer on Safari / WebKit where supported.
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
      this.metrics.iceState = pc.iceConnectionState;
      this._renderStats();
    };

    pc.onconnectionstatechange = () => {
      if (!this.active) return;
      if (pc.connectionState === "connected") {
        if (this.webrtcTimer) {
          clearTimeout(this.webrtcTimer);
          this.webrtcTimer = null;
        }
        this.mode = "webrtc";
        this.jpegEl.classList.add("hidden");
        this.videoEl.classList.remove("hidden");
        this._setPlaceholder(false);
        this._updateBadge(this.audio ? "WebRTC + Audio" : "WebRTC H.264");
        this._startStatsPoller(pc, token);
        this.onStateChange?.(true, "webrtc");
      } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        if (this.active) this._startJpegFallback("WebRTC lost → JPEG");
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
      const err = new Error(detail || `webrtc offer failed: ${resp.status}`);
      if (resp.status === 403 || resp.status === 401) err.fatal = true;
      throw err;
    }

    const answer = await resp.json();
    if (!this.active || this.pc !== pc) return;
    await pc.setRemoteDescription(new RTCSessionDescription({ type: answer.type, sdp: answer.sdp }));
  }

  _startStatsPoller(pc, token) {
    if (this.statsTimer) clearInterval(this.statsTimer);
    this._prevBytes = 0;
    this._prevFrames = 0;
    this._prevStatsAt = performance.now();

    this.statsTimer = setInterval(async () => {
      if (!this.active || this.pc !== pc) return;
      try {
        const report = await pc.getStats();
        let selectedPair = null;
        const candidates = {};
        report.forEach((s) => {
          if (s.type === "local-candidate" || s.type === "remote-candidate") {
            candidates[s.id] = s;
          }
          if (s.type === "candidate-pair" && (s.selected || s.nominated) && s.state === "succeeded") {
            selectedPair = s;
          }
          if (s.type === "inbound-rtp" && s.kind === "video") {
            const now = performance.now();
            const dt = Math.max(0.1, (now - this._prevStatsAt) / 1000);
            if (this._prevBytes > 0) {
              this.metrics.kbps = Math.round(((s.bytesReceived - this._prevBytes) * 8) / dt / 1000);
            }
            if (this._prevFrames > 0) {
              this.metrics.fps = Math.round((s.framesDecoded - this._prevFrames) / dt);
            }
            this._prevBytes = s.bytesReceived || 0;
            this._prevFrames = s.framesDecoded || 0;
            this._prevStatsAt = now;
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
        if (selectedPair) {
          const l = candidates[selectedPair.localCandidateId];
          const r = candidates[selectedPair.remoteCandidateId];
          const ct = r?.candidateType || l?.candidateType || "?";
          this.metrics.path = ct === "relay" ? "webrtc-relay" : `webrtc-${ct}`;
        }
        // Pull Mac-side capture/encode stats once per second.
        const mr = await fetch("/api/metrics", {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (mr.ok) {
          const md = await mr.json();
          if (md.helper?.h264_enc_ms != null) this.metrics.encMs = md.helper.h264_enc_ms;
          if (md.tailscale_path) this.metrics.path = md.tailscale_path;
        }
        this._renderStats();
      } catch {
        // ignore transient stats error
      }
    }, 1000);
  }

  _startJpegFallback(reasonLabel) {
    if (!this.active) return;
    if (this.webrtcTimer) {
      clearTimeout(this.webrtcTimer);
      this.webrtcTimer = null;
    }
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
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
      this.pc.close();
      this.pc = null;
    }
    if (this.ws) {
      this.ws.close();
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
    const noFrameTimer = setTimeout(() => {
      if (this.active && this.mode === "jpeg" && this.framesReceived === 0) {
        this._updateBadge("No frames");
        this._setPlaceholder(
          true,
          lastErrorMsg || "Không nhận được khung hình từ Mac. Kiểm tra quyền Screen Recording.",
          true
        );
      }
    }, 6000);

    ws.onopen = () => {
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
      if (!this.active) return;
      if (typeof event.data === "string") {
        try {
          const msg = JSON.parse(event.data);
          if (msg.t === "error" && msg.code === "protocol_mismatch") {
            this.onProtocolMismatch?.();
          } else if (msg.t === "error") {
            lastErrorMsg = msg.message || "Lỗi capture màn hình";
            this._updateBadge("Error");
            this._setPlaceholder(true, lastErrorMsg, true);
          } else if (msg.t === "stats") {
            if (msg.tailscale_path) this.metrics.path = msg.tailscale_path;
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

      // Compute rolling fps & kbps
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
        // Only display one-way diff if clocks look reasonably aligned (<10s).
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
        this._updateBadge("JPEG Live");
      }
      this._renderStats();
    };

    ws.onclose = () => {
      clearTimeout(noFrameTimer);
      if (this.active && this.mode === "jpeg") {
        this._updateBadge(lastErrorMsg ? "Error" : "Stream closed");
        this._setPlaceholder(
          true,
          lastErrorMsg || "Luồng màn hình đã đóng. Nhấn Stream để thử lại.",
          true
        );
      }
    };
  }

  stop() {
    this.active = false;
    this.mode = "idle";
    if (this.webrtcTimer) {
      clearTimeout(this.webrtcTimer);
      this.webrtcTimer = null;
    }
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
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
    this._setPlaceholder(true, "Nhấn Stream để xem màn hình Mac trực tiếp", true);
    this._updateBadge("Idle");
    this.onStateChange?.(false, "idle");
  }

  _normalizedCoord(clientX, clientY) {
    const media = this.mode === "webrtc" ? this.videoEl : this.jpegEl;
    const rect = media.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      nx: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      ny: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  }

  _bindStageTouch() {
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
            kind: "pinch",
            startDist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
            startScale: this.scale,
            startMidX: (a.clientX + b.clientX) / 2,
            startMidY: (a.clientY + b.clientY) / 2,
            startTx: this.tx,
            startTy: this.ty,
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
        if (this.touchState.kind === "pinch" && e.touches.length === 2) {
          const [a, b] = e.touches;
          const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
          const midX = (a.clientX + b.clientX) / 2;
          const midY = (a.clientY + b.clientY) / 2;
          this.scale = Math.max(
            1,
            Math.min(4, this.touchState.startScale * (dist / Math.max(10, this.touchState.startDist)))
          );
          this.tx = this.touchState.startTx + (midX - this.touchState.startMidX);
          this.ty = this.touchState.startTy + (midY - this.touchState.startMidY);
          if (this.scale <= 1.01) {
            this.tx = 0;
            this.ty = 0;
          }
          this._applyTransform();
        } else if (this.touchState.kind === "single" && e.touches.length === 1) {
          const t = e.touches[0];
          const dx = t.clientX - this.touchState.lastX;
          const dy = t.clientY - this.touchState.lastY;
          this.touchState.lastX = t.clientX;
          this.touchState.lastY = t.clientY;
          this.touchState.moved += Math.hypot(dx, dy);

          if (this.fullscreen && this.screenAsTrackpad) {
            this.sendFastMove({
              t: "move",
              dx: Number((dx * 1.4).toFixed(2)),
              dy: Number((dy * 1.4).toFixed(2)),
              c: Math.round(performance.now()),
            });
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
      "touchend",
      (e) => {
        if (!this.touchState) return;
        const st = this.touchState;
        if (e.touches.length === 0) {
          this.touchState = null;
          if (st.kind === "single" && st.moved < 10 && performance.now() - st.startTime < 280) {
            if (this.fullscreen && this.screenAsTrackpad) {
              this.sendControl({ t: "click", btn: "left", count: 1 });
            } else {
              const coord = this._normalizedCoord(st.startX, st.startY);
              if (coord) {
                this.cursorNx = coord.nx;
                this.cursorNy = coord.ny;
                this._renderCursor();
                this.sendControl({
                  t: "move_abs",
                  nx: Number(coord.nx.toFixed(4)),
                  ny: Number(coord.ny.toFixed(4)),
                  display_id: this.displayId,
                });
                this.sendControl({ t: "click", btn: "left", count: 1 });
              }
            }
          }
        }
      },
      { passive: false }
    );
  }
}

/**
 * Live Screen client: WebRTC H.264/audio primary with automatic 4s fallback to
 * binary JPEG over WebSocket (/ws/screen), plus pinch-to-zoom/pan, tap-to-click,
 * and Full-screen "Screen as Trackpad" mode.
 */

export class ScreenClient {
  constructor({
    stage,
    viewport,
    videoEl,
    jpegEl,
    placeholderEl,
    placeholderTextEl,
    badgeEl,
    zoomResetBtn,
    getToken,
    getProtocol,
    sendControl,
    onStateChange,
    onProtocolMismatch,
  }) {
    this.stage = stage;
    this.viewport = viewport;
    this.videoEl = videoEl;
    this.jpegEl = jpegEl;
    this.placeholderEl = placeholderEl;
    this.placeholderTextEl = placeholderTextEl;
    this.badgeEl = badgeEl;
    this.zoomResetBtn = zoomResetBtn;
    this.getToken = getToken;
    this.getProtocol = getProtocol;
    this.sendControl = sendControl;
    this.onStateChange = onStateChange;
    this.onProtocolMismatch = onProtocolMismatch;

    this.active = false;
    this.mode = "idle"; // "idle" | "webrtc" | "jpeg"
    this.displayId = 1;
    this.quality = "auto";
    this.audio = false;
    this.pc = null;
    this.ws = null;
    this.webrtcTimer = null;
    this.jpegObjectUrl = null;
    this.framesReceived = 0;

    // Zoom & pan state
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.screenAsTrackpad = true;
    this.fullscreen = false;
    this.touchState = null;

    this._bindStageTouch();
  }

  setDisplay(displayId) {
    this.displayId = Number(displayId) || 1;
    if (this.active) {
      this._pushOptions();
    }
  }

  setQuality(quality) {
    this.quality = quality || "auto";
    if (this.active) {
      this._pushOptions();
    }
  }

  setAudio(enabled) {
    this.audio = Boolean(enabled);
    this.videoEl.muted = !this.audio;
    if (this.active && this.mode === "webrtc") {
      this.start();
    }
  }

  setFullscreen(enabled) {
    this.fullscreen = Boolean(enabled);
    document.body.classList.toggle("fullscreen-screen", this.fullscreen);
    if (!this.fullscreen) {
      this.resetZoom();
    }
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
        }),
      });
    } catch {
      // Ignore transient network errors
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
    this._updateBadge("Connecting…");
    this._setPlaceholder(true, "Đang mở luồng WebRTC…", false);
    this.onStateChange?.(true, "connecting");

    // 4-second adaptive fallback timer to JPEG WS.
    this.webrtcTimer = setTimeout(() => {
      if (this.active && this.mode !== "webrtc") {
        this._startJpegFallback("WebRTC timeout → JPEG");
      }
    }, 4000);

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

    pc.addTransceiver("video", { direction: "recvonly" });
    if (this.audio) {
      pc.addTransceiver("audio", { direction: "recvonly" });
    }

    pc.ontrack = (event) => {
      if (!this.active) return;
      const [stream] = event.streams;
      if (stream) {
        this.videoEl.srcObject = stream;
      } else {
        const ms = new MediaStream([event.track]);
        this.videoEl.srcObject = ms;
      }
      this.videoEl.muted = !this.audio;
      this.videoEl.play().catch(() => undefined);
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
        this._updateBadge(this.audio ? "WebRTC + Audio" : "WebRTC");
        this.onStateChange?.(true, "webrtc");
      } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        if (this.active) {
          this._startJpegFallback("WebRTC lost → JPEG");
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
      if (resp.status === 403 || resp.status === 401) {
        err.fatal = true;
      }
      throw err;
    }

    const answer = await resp.json();
    if (!this.active || this.pc !== pc) return;
    await pc.setRemoteDescription(new RTCSessionDescription({ type: answer.type, sdp: answer.sdp }));
  }

  _startJpegFallback(reasonLabel) {
    if (!this.active) return;
    if (this.webrtcTimer) {
      clearTimeout(this.webrtcTimer);
      this.webrtcTimer = null;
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
    this.onStateChange?.(true, "jpeg");

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/ws/screen`);
    ws.binaryType = "blob";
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
          }
        } catch {
          // ignore
        }
        return;
      }

      clearTimeout(noFrameTimer);
      const nextUrl = URL.createObjectURL(event.data);
      const prevUrl = this.jpegObjectUrl;
      this.jpegObjectUrl = nextUrl;
      this.jpegEl.src = nextUrl;
      if (prevUrl) URL.revokeObjectURL(prevUrl);
      this.framesReceived += 1;
      if (this.framesReceived === 1) {
        this._setPlaceholder(false);
        this._updateBadge("JPEG Live");
      }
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
    this._setPlaceholder(true, "Nhấn Stream để xem màn hình Mac trực tiếp", true);
    this._updateBadge("Idle");
    this.onStateChange?.(false, "idle");
  }

  _normalizedCoord(clientX, clientY) {
    const media = this.mode === "webrtc" ? this.videoEl : this.jpegEl;
    const rect = media.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    return {
      nx: Math.max(0, Math.min(1, nx)),
      ny: Math.max(0, Math.min(1, ny)),
    };
  }

  _bindStageTouch() {
    this.stage.addEventListener(
      "touchstart",
      (e) => {
        if (!this.active) return;
        if (e.target.closest("button")) return;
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
          const nextScale = Math.max(1, Math.min(4, this.touchState.startScale * (dist / Math.max(10, this.touchState.startDist))));
          this.scale = nextScale;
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
            this.sendControl({ t: "move", dx: Number((dx * 1.4).toFixed(2)), dy: Number((dy * 1.4).toFixed(2)) });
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

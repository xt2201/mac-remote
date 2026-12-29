/**
 * StreamController coordinates WebRtcTransport <-> JpegWsTransport fallback,
 * WakeLock, zoom/pan transforms, local cursor prediction/reconciliation, and metrics.
 */

import { reconcileCursor, type PendingMove } from "../core/cursor";
import { ZOOM_MAX, clamp01, computeContainedBox, computeFitScale, rubberBandScale } from "../core/math";
import { PROTOCOL_VERSION, type ControlMessage, type ServerMessage, type SplitMode } from "../core/protocol";
import type { AppAction, AppState } from "../state/types";
import { JpegWsTransport } from "./JpegWsTransport";
import { WebRtcTransport } from "./WebRtcTransport";

const JPEG_AUDIO_HINT = "Không hỗ trợ âm thanh ở chế độ tương thích";
const CURSOR_PAN_MARGIN = 0.15;

export interface StreamMetrics {
  path: string;
  tailscalePath: string;
  iceType: string;
  iceState: string;
  dcState: string;
  lastReason: string;
  fps: number;
  kbps: number;
  res: string;
  capFps: number;
  encMs: number;
  jitterMs: number;
  dropped: number;
  moveRttMs: number;
  cgMs: number;
  frameLagMs: number;
  baseLagMs: number | null;
  driftMs: number;
}

export interface StreamDomRefs {
  stage: HTMLElement | null;
  viewport: HTMLElement | null;
  video: HTMLVideoElement | null;
  jpeg: HTMLImageElement | null;
  cursor: HTMLElement | null;
  cursorImg: HTMLImageElement | null;
  cursorSvg: SVGElement | null;
  zoomBtn: HTMLButtonElement | null;
}

export interface StreamControllerOptions {
  getState: () => AppState;
  dispatch: (action: AppAction) => void;
  sendControl: (payload: ControlMessage) => boolean;
  onMetricsChange?: (metrics: StreamMetrics) => void;
  onPlaceholderChange?: (visible: boolean, text: string, showCta: boolean) => void;
  onStatusBadge?: (text: string) => void;
  onReleaseDrag?: () => void;
}

interface CursorShape {
  url: string;
  w: number;
  h: number;
  hotX: number;
  hotY: number;
}

export class StreamController {
  private readonly getState: () => AppState;
  private readonly dispatch: (action: AppAction) => void;
  private readonly sendControl: (payload: ControlMessage) => boolean;
  private readonly opts: StreamControllerOptions;

  private readonly webrtc: WebRtcTransport;
  private readonly jpeg: JpegWsTransport;

  private dom: StreamDomRefs = {
    stage: null,
    viewport: null,
    video: null,
    jpeg: null,
    cursor: null,
    cursorImg: null,
    cursorSvg: null,
    zoomBtn: null,
  };

  active = false;
  mode: "idle" | "webrtc" | "jpeg" = "idle";
  cursorNx = 0.5;
  cursorNy = 0.5;
  cursorIsIBeam = false;

  private displayWidth = 1512;
  private displayHeight = 982;
  private moveSeq = 0;
  private lastAckedSeq = 0;
  private pendingMoves: PendingMove[] = [];
  private cursorShapes = new Map<string, CursorShape>();
  private cursorHotX = 1;
  private cursorHotY = 1;
  private cursorHeight = 18;
  private cursorIsBitmap = false;

  private scale = 1;
  private tx = 0;
  private ty = 0;
  private kbSavedZoom: { scale: number; tx: number; ty: number } | null = null;
  private zoomAnimTimer: ReturnType<typeof setTimeout> | null = null;

  private wakeLock: WakeLockSentinel | null = null;
  private connectStartedAt = 0;
  private lastInteractionAt = 0;
  private metrics: StreamMetrics = this.createEmptyMetrics();

  private readonly handleResize = () => {
    this.applyTransform();
    this.renderCursor();
  };
  private readonly handleVisibility = () => {
    if (typeof document !== "undefined" && document.hidden) {
      void this.releaseWakeLock();
      if (this.active) this.stop({ userInitiated: false });
    } else {
      const st = this.getState();
      if (!this.active && st.autoStream && st.connState === "online") {
        void this.start({ userInitiated: false });
      }
    }
  };

  constructor(options: StreamControllerOptions) {
    this.opts = options;
    this.getState = options.getState;
    this.dispatch = options.dispatch;
    this.sendControl = options.sendControl;

    this.webrtc = new WebRtcTransport({
      onMediaStream: (stream) => {
        if (this.dom.video) {
          this.dom.video.srcObject = stream;
          this.dom.video.muted = !this.getState().audioEnabled;
          void this.dom.video.play().catch(() => undefined);
        }
      },
      onConnected: () => {
        this.mode = "webrtc";
        this.jpeg.close();
        this.dom.jpeg?.classList.add("hidden");
        this.dom.video?.classList.remove("hidden");
        this.opts.onPlaceholderChange?.(false, "", false);
        this.opts.onStatusBadge?.(this.getState().audioEnabled ? "WebRTC + Âm thanh" : "WebRTC H.264");
        this.dispatch({
          type: "PATCH",
          patch: { streamState: "webrtc", audioUnavailableReason: "" },
        });
      },
      onDisconnectedGrace: () => {
        this.opts.onStatusBadge?.("Đang phục hồi WebRTC…");
        this.dispatch({ type: "PATCH", patch: { streamState: "reconnecting" } });
      },
      onFallbackRequested: (label, reasonCode) => this.startJpegFallback(label, reasonCode),
      onErrorState: (label, placeholder) => {
        this.opts.onStatusBadge?.(label);
        this.opts.onPlaceholderChange?.(true, placeholder, true);
        this.dispatch({ type: "PATCH", patch: { streamState: "error" } });
      },
      onCursorSync: (msg) => this.applyCursorSync(msg),
      onMetricsUpdate: (patch) => this.updateMetrics(patch),
      onTrace: (event, reason, decoded, iceState, connState) =>
        this.sendTrace(event, reason, decoded, iceState, connState),
      getLastInteractionAt: () => this.lastInteractionAt,
      getEffectivePath: () => this.metrics.tailscalePath || this.metrics.path,
      getMoveRttMs: () => this.metrics.moveRttMs,
      isLockedWebRtc: () => this.getState().transport === "webrtc",
    });

    this.jpeg = new JpegWsTransport({
      getImageElement: () => this.dom.jpeg,
      onFirstFrame: () => {
        this.opts.onPlaceholderChange?.(false, "", false);
        this.opts.onStatusBadge?.("Chế độ tương thích");
      },
      onCursorRender: () => {
        if (this.scale <= 1.01 && this.fitMinScale() > 1.04) this.applyTransform();
        else this.renderCursor();
      },
      onProtocolMismatch: () => {
        this.dispatch({ type: "PATCH", patch: { protocolMismatchBanner: true } });
      },
      onReconnecting: (attempt) => {
        this.opts.onStatusBadge?.(`Đang nối lại (${attempt})…`);
        this.dispatch({ type: "PATCH", patch: { streamState: "reconnecting" } });
      },
      onStopped: (badge, placeholder) => {
        this.stop({ userInitiated: false });
        this.opts.onStatusBadge?.(badge);
        this.opts.onPlaceholderChange?.(true, placeholder, true);
        this.dispatch({ type: "PATCH", patch: { streamState: "error" } });
      },
      onMetricsUpdate: (patch) => this.updateMetrics(patch),
    });

    if (typeof window !== "undefined") window.addEventListener("resize", this.handleResize);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.handleVisibility);
  }

  private createEmptyMetrics(): StreamMetrics {
    return {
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
  }

  bindDom(refs: Partial<StreamDomRefs>): void {
    this.dom = { ...this.dom, ...refs };
    if (this.dom.video) {
      this.dom.video.onloadedmetadata = () => this.applyTransform();
      this.dom.video.onresize = () => this.applyTransform();
    }
  }

  getMetrics(): StreamMetrics {
    return { ...this.metrics };
  }

  private updateMetrics(patch: Partial<StreamMetrics>): void {
    this.metrics = { ...this.metrics, ...patch };
    this.opts.onMetricsChange?.(this.getMetrics());
  }

  getZoomState(): { scale: number; tx: number; ty: number } {
    return { scale: this.scale, tx: this.tx, ty: this.ty };
  }

  getScreenBox() {
    const info = this.getMediaDimensions();
    if (!info || !this.dom.viewport) return null;
    const vpRect = this.dom.viewport.getBoundingClientRect();
    const box = computeContainedBox(vpRect.width, vpRect.height, info.natW, info.natH);
    if (!box) return null;
    return { ...box, imgLeft: vpRect.left + box.offX, imgTop: vpRect.top + box.offY };
  }

  noteInteraction(): void {
    this.lastInteractionAt = performance.now();
  }

  resetCursorSync(): void {
    this.pendingMoves = [];
    this.lastAckedSeq = this.moveSeq;
  }

  setDisplayDimensions(w: number, h: number): void {
    if (w > 0) this.displayWidth = w;
    if (h > 0) this.displayHeight = h;
  }

  setFullscreen(_on: boolean): void {
    requestAnimationFrame(() => {
      const minS = this.fitMinScale();
      if (this.scale < minS) {
        this.scale = minS;
        this.centerOnCursor(minS);
      }
      this.applyTransform({ rubberBand: false, animate: true });
    });
  }

  setAudio(enabled: boolean): void {
    if (this.mode === "jpeg") {
      this.dispatch({
        type: "PATCH",
        patch: { audioEnabled: false, audioUnavailableReason: JPEG_AUDIO_HINT },
      });
      return;
    }
    this.dispatch({
      type: "PATCH",
      patch: { audioEnabled: enabled, audioUnavailableReason: "" },
    });
    if (this.dom.video) {
      this.dom.video.muted = !enabled;
    }
    if (this.active && this.mode === "webrtc") {
      void this.start({ userInitiated: false });
    }
  }

  async pushOptions(extra?: { privacy_dim?: boolean; mute_mac?: boolean }): Promise<void> {
    const st = this.getState();
    if (!st.token) return;
    try {
      await fetch("/api/stream/options", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${st.token}` },
        body: JSON.stringify({
          display_id: st.displayId ?? 1,
          quality: st.quality,
          show_cursor: !st.cursorVisible,
          ...extra,
        }),
      });
    } catch (err) {
      console.warn("[stream] pushOptions failed:", (err as Error)?.name ?? "unknown");
    }
  }

  async start({ userInitiated = true } = {}): Promise<void> {
    if (userInitiated) this.dispatch({ type: "PATCH", patch: { autoStream: true } });
    this.stop({ userInitiated: false });

    const st = this.getState();
    if (!st.token) {
      this.opts.onPlaceholderChange?.(true, "Chưa có token ghép nối.", true);
      return;
    }

    this.active = true;
    this.connectStartedAt = performance.now();
    this.metrics = this.createEmptyMetrics();
    this.webrtc.resetUpgradeAttempts();
    void this.acquireWakeLock();

    if (st.transport === "jpeg") {
      this.startJpegFallback("Chế độ tương thích", "manual_jpeg");
      return;
    }

    this.opts.onStatusBadge?.("Đang kết nối…");
    this.opts.onPlaceholderChange?.(true, "Đang mở luồng WebRTC H.264…", false);
    this.dispatch({ type: "PATCH", patch: { streamState: "connecting", audioUnavailableReason: "" } });

    await this.refreshPathHint(st.token);
    if (!this.active) return;

    try {
      await this.webrtc.connect({
        token: st.token,
        displayId: st.displayId ?? 1,
        quality: st.quality,
        audio: st.audioEnabled,
        showLocalCursor: st.cursorVisible,
        pathHint: this.metrics.path,
        moveRttMs: this.metrics.moveRttMs,
      });
    } catch (err) {
      const e = err as Error & { fatal?: boolean };
      if (e.fatal) {
        this.stop({ userInitiated: false });
        this.opts.onStatusBadge?.("Cần cấp quyền");
        this.opts.onPlaceholderChange?.(true, e.message, true);
        this.dispatch({ type: "PATCH", patch: { streamState: "error" } });
        return;
      }
      if (!this.active || this.mode === "webrtc") return;
      if (this.getState().transport === "webrtc") {
        this.opts.onStatusBadge?.("WebRTC lỗi");
        this.opts.onPlaceholderChange?.(true, e.message || "Không mở được WebRTC H.264.", true);
        this.dispatch({ type: "PATCH", patch: { streamState: "error" } });
      } else {
        this.startJpegFallback("Chuyển sang JPEG", "webrtc_offer_error");
      }
    }
  }

  private startJpegFallback(label: string, reasonCode: string): void {
    if (!this.active) return;
    if (reasonCode !== "manual_jpeg") {
      this.sendTrace("webrtc_fallback", reasonCode, this.webrtc.lastDecodedFrames, this.metrics.iceState, "");
    }
    this.webrtc.close();
    this.mode = "jpeg";
    this.dom.video?.classList.add("hidden");
    this.dom.jpeg?.classList.remove("hidden");
    this.opts.onStatusBadge?.(label);
    this.opts.onPlaceholderChange?.(true, "Đang chờ khung hình JPEG từ Mac…", false);
    this.dispatch({
      type: "PATCH",
      patch: { streamState: "jpeg", audioUnavailableReason: JPEG_AUDIO_HINT },
    });

    const st = this.getState();
    this.jpeg.connect({
      token: st.token,
      protocol: PROTOCOL_VERSION,
      displayId: st.displayId ?? 1,
      quality: st.quality,
      showLocalCursor: st.cursorVisible,
    });

    if (st.transport === "auto") {
      this.webrtc.scheduleUpgradeProbe(
        {
          token: st.token,
          displayId: st.displayId ?? 1,
          quality: st.quality,
          audio: st.audioEnabled,
          showLocalCursor: st.cursorVisible,
        },
        () => {
          this.jpeg.close();
          this.sendTrace("webrtc_upgraded", "from_jpeg", this.webrtc.lastDecodedFrames, this.metrics.iceState, "connected");
        },
      );
    }
  }

  retryWebRTC(): void {
    if (this.getState().transport === "jpeg") {
      this.dispatch({ type: "PATCH", patch: { transport: "auto" } });
    }
    void this.start({ userInitiated: true });
  }

  sendFastMove(payload: ControlMessage, { reliable = false } = {}): boolean {
    this.lastInteractionAt = performance.now();
    const seq = ++this.moveSeq;
    const displayId = this.getState().displayId ?? 1;
    const clean: ControlMessage = { ...payload, seq, display_id: displayId } as ControlMessage;
    if ("_reliable" in clean) delete clean._reliable;

    if (clean.t === "move") {
      const dnx = clean.dx / Math.max(1, this.displayWidth);
      const dny = clean.dy / Math.max(1, this.displayHeight);
      this.pendingMoves.push({ seq, dnx, dny });
      if (this.pendingMoves.length > 120) this.pendingMoves.shift();
      this.cursorNx = clamp01(this.cursorNx + dnx);
      this.cursorNy = clamp01(this.cursorNy + dny);
      this.followCursorWhenZoomed();
      if (this.getState().cursorVisible) this.renderCursor();
    }

    if (clean.t === "move_abs") {
      this.pendingMoves = [];
      this.lastAckedSeq = seq;
      this.cursorNx = clamp01(clean.nx);
      this.cursorNy = clamp01(clean.ny);
      this.renderCursor();
      return this.sendControl(clean);
    }

    const dragging = this.getState().dragging;
    if (!reliable && !dragging && this.webrtc.sendFast(clean)) return true;
    return this.sendControl(clean);
  }

  applyCursorSync(msg: ServerMessage): void {
    if (typeof msg.w === "number" && msg.w > 0) this.displayWidth = msg.w;
    if (typeof msg.h === "number" && msg.h > 0) this.displayHeight = msg.h;
    const recState = {
      cursorNx: this.cursorNx,
      cursorNy: this.cursorNy,
      lastAckedSeq: this.lastAckedSeq,
      pendingMoves: this.pendingMoves,
    };
    if (reconcileCursor(recState, msg)) {
      this.cursorNx = recState.cursorNx;
      this.cursorNy = recState.cursorNy;
      this.lastAckedSeq = recState.lastAckedSeq;
      this.pendingMoves = recState.pendingMoves;
      this.followCursorWhenZoomed();
      this.renderCursor();
    }
    const patch: Partial<StreamMetrics> = {};
    if (typeof msg.cg_ms === "number") patch.cgMs = msg.cg_ms;
    if (typeof msg.c === "number") patch.moveRttMs = Math.max(0, Math.round(performance.now() - msg.c));
    if (Object.keys(patch).length > 0) this.updateMetrics(patch);
  }

  applyCursorShape(msg: ServerMessage): void {
    const img = this.dom.cursorImg;
    if (typeof msg.id !== "string" || !img) return;
    let shape = this.cursorShapes.get(msg.id);
    if (!shape && typeof msg.png_b64 === "string" && msg.png_b64.length > 0) {
      if (this.cursorShapes.size > 48) this.cursorShapes.clear();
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
    this.cursorHotX = shape.hotX;
    this.cursorHotY = shape.hotY;
    this.cursorHeight = Math.max(1, shape.h);
    this.cursorIsBitmap = true;
    this.cursorIsIBeam = Boolean(msg.is_ibeam);
    img.src = shape.url;
    img.style.width = `${shape.w}px`;
    img.style.height = `${shape.h}px`;
    img.classList.remove("hidden");
    this.dom.cursorSvg?.classList.add("hidden");
    this.renderCursor();
  }

  fitMinScale(splitOverride?: SplitMode): number {
    if (!this.dom.stage || !this.active) return 1;
    const info = this.getMediaDimensions();
    if (!info) return 1;
    const rect = this.dom.stage.getBoundingClientRect();
    const box = computeContainedBox(rect.width, rect.height, info.natW, info.natH);
    if (!box) return 1;
    return computeFitScale(rect.width, rect.height, box.drawW, box.drawH, splitOverride ?? this.getState().splitMode);
  }

  applyPinch(p: { scale: number; startMid: { x: number; y: number }; curMid: { x: number; y: number }; startScale: number; startTx: number; startTy: number; live?: boolean }): void {
    if (!this.dom.stage) return;
    const minS = this.fitMinScale();
    const nextScale = p.live
      ? rubberBandScale(p.scale, minS, ZOOM_MAX)
      : Math.max(minS, Math.min(ZOOM_MAX, p.scale));
    const rect = this.dom.stage.getBoundingClientRect();
    const slx = p.startMid.x - rect.left;
    const sly = p.startMid.y - rect.top;
    const clx = p.curMid.x - rect.left;
    const cly = p.curMid.y - rect.top;
    const cx = (slx - p.startTx) / Math.max(0.01, p.startScale);
    const cy = (sly - p.startTy) / Math.max(0.01, p.startScale);
    this.scale = nextScale;
    this.tx = clx - cx * nextScale;
    this.ty = cly - cy * nextScale;
    this.applyTransform({ rubberBand: Boolean(p.live), animate: false });
  }

  endPinch(): void {
    const minS = this.fitMinScale();
    const animate = this.scale < minS || this.scale > ZOOM_MAX || this.scale <= minS + 0.02;
    this.applyTransform({ rubberBand: false, animate });
  }

  panBy(dx: number, dy: number): void {
    this.tx += dx;
    this.ty += dy;
    this.applyTransform();
  }

  setSplitMode(mode: SplitMode): void {
    requestAnimationFrame(() => {
      const minS = this.fitMinScale(mode);
      if (this.scale < minS || mode === "balanced") {
        this.scale = minS;
        this.centerOnCursor(minS);
      }
      this.applyTransform({ rubberBand: false, animate: true });
    });
  }

  setZoomPreset(targetScale: number, focusPt: { x: number; y: number } | null = null): void {
    const minS = this.fitMinScale();
    const next = Math.max(minS, Math.min(ZOOM_MAX, targetScale || minS));
    if (next <= minS + 0.02) {
      this.resetZoom();
      return;
    }
    if (focusPt && this.dom.stage) {
      const rect = this.dom.stage.getBoundingClientRect();
      const lx = focusPt.x - rect.left;
      const ly = focusPt.y - rect.top;
      const cx = (lx - this.tx) / Math.max(0.01, this.scale);
      const cy = (ly - this.ty) / Math.max(0.01, this.scale);
      this.scale = next;
      this.tx = lx - cx * next;
      this.ty = ly - cy * next;
    } else {
      this.scale = next;
      this.centerOnCursor(next);
    }
    this.applyTransform({ rubberBand: false, animate: true });
  }

  toggleQuickZoom(midPoint: { x: number; y: number } | null = null): void {
    const minS = this.fitMinScale();
    if (this.scale > minS + 0.2) this.resetZoom();
    else this.setZoomPreset(Math.max(2.5, minS * 1.4), midPoint);
  }

  enterKeyboardZoom(): void {
    if (!this.active || this.kbSavedZoom) return;
    this.kbSavedZoom = { scale: this.scale, tx: this.tx, ty: this.ty };
    requestAnimationFrame(() => {
      const target = Math.min(ZOOM_MAX, Math.max(this.fitMinScale() * 1.35, 2.0));
      this.scale = target;
      this.centerOnCursor(target);
      this.applyTransform({ rubberBand: false, animate: true });
    });
  }

  exitKeyboardZoom(): void {
    if (!this.kbSavedZoom) return;
    const saved = this.kbSavedZoom;
    this.kbSavedZoom = null;
    this.scale = saved.scale;
    this.tx = saved.tx;
    this.ty = saved.ty;
    this.applyTransform({ rubberBand: false, animate: true });
  }

  recenterIfZoomed(): void {
    if (!this.active) return;
    requestAnimationFrame(() => {
      if (!this.active) return;
      if (this.scale > this.fitMinScale() + 0.05) {
        this.centerOnCursor(this.scale);
      }
      this.applyTransform({ rubberBand: false, animate: false });
    });
  }

  resetZoom(): void {
    const minS = this.fitMinScale();
    this.scale = minS;
    if (minS <= 1.01) {
      this.tx = 0;
      this.ty = 0;
    } else {
      this.centerOnCursor(minS);
    }
    this.applyTransform({ rubberBand: false, animate: true });
  }

  stop({ userInitiated = true } = {}): void {
    if (userInitiated) this.dispatch({ type: "PATCH", patch: { autoStream: false } });
    this.active = false;
    this.mode = "idle";
    this.webrtc.close();
    this.jpeg.close();
    void this.releaseWakeLock();

    if (this.getState().dragging) {
      this.opts.onReleaseDrag?.();
    }
    if (this.dom.video) {
      this.dom.video.srcObject = null;
      this.dom.video.classList.add("hidden");
    }
    this.dom.jpeg?.classList.add("hidden");
    this.opts.onPlaceholderChange?.(true, "Nhấn Bắt đầu để xem màn hình Mac trực tiếp", true);
    this.opts.onStatusBadge?.("Đang chờ");
    this.dispatch({ type: "PATCH", patch: { streamState: "idle", audioUnavailableReason: "" } });
  }

  destroy(): void {
    if (this.zoomAnimTimer !== null) clearTimeout(this.zoomAnimTimer);
    this.stop({ userInitiated: false });
    if (typeof window !== "undefined") window.removeEventListener("resize", this.handleResize);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.handleVisibility);
  }

  private getMediaDimensions(): { natW: number; natH: number } | null {
    const el = this.mode === "webrtc" ? this.dom.video : this.dom.jpeg;
    if (!el || el.classList.contains("hidden")) return null;
    const natW = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth;
    const natH = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
    return { natW: natW || this.displayWidth, natH: natH || this.displayHeight };
  }

  private centerOnCursor(targetScale: number): void {
    if (!this.dom.stage) return;
    const rect = this.dom.stage.getBoundingClientRect();
    const info = this.getMediaDimensions();
    if (!info || rect.width <= 0 || rect.height <= 0) {
      this.tx = 0;
      this.ty = 0;
      return;
    }
    const box = computeContainedBox(rect.width, rect.height, info.natW, info.natH);
    if (!box) return;
    this.tx = rect.width / 2 - (box.offX + this.cursorNx * box.drawW) * targetScale;
    this.ty = rect.height / 2 - (box.offY + this.cursorNy * box.drawH) * targetScale;
  }

  private followCursorWhenZoomed(): void {
    if (this.scale <= 1.02 || !this.dom.stage || !this.dom.viewport) return;
    const info = this.getMediaDimensions();
    if (!info) return;
    const rect = this.dom.stage.getBoundingClientRect();
    const box = computeContainedBox(
      this.dom.viewport.clientWidth || rect.width,
      this.dom.viewport.clientHeight || rect.height,
      info.natW,
      info.natH,
    );
    if (!box) return;
    const sx = this.tx + (box.offX + this.cursorNx * box.drawW) * this.scale;
    const sy = this.ty + (box.offY + this.cursorNy * box.drawH) * this.scale;
    const mx = rect.width * CURSOR_PAN_MARGIN;
    const my = rect.height * CURSOR_PAN_MARGIN;
    let nextTx = this.tx;
    let nextTy = this.ty;
    if (sx < mx) nextTx += (mx - sx) * 0.45;
    else if (sx > rect.width - mx) nextTx -= (sx - (rect.width - mx)) * 0.45;
    if (sy < my) nextTy += (my - sy) * 0.45;
    else if (sy > rect.height - my) nextTy -= (sy - (rect.height - my)) * 0.45;
    if (nextTx !== this.tx || nextTy !== this.ty) {
      this.tx = nextTx;
      this.ty = nextTy;
      this.applyTransform();
    }
  }

  renderCursor(): void {
    if (!this.dom.cursor || !this.getState().cursorVisible || !this.active || !this.dom.viewport) return;
    const info = this.getMediaDimensions();
    if (!info) return;
    const box = computeContainedBox(
      this.dom.viewport.clientWidth,
      this.dom.viewport.clientHeight,
      info.natW,
      info.natH,
    );
    if (!box) return;
    const px = box.offX + this.cursorNx * box.drawW;
    const py = box.offY + this.cursorNy * box.drawH;
    const ratio = Math.max(0.55, Math.min(1.0, box.drawW / Math.max(1, this.displayWidth)));
    // Keep cursor optically legible (>= 20px on screen) even when zoomed in on iPhone.
    const minScreenPx = this.cursorIsBitmap ? 22 : 20;
    const targetScreenScale = Math.min(1.4, Math.max(ratio, minScreenPx / Math.max(1, this.cursorHeight)));
    const invScale = targetScreenScale / Math.max(1, this.scale);
    this.dom.cursor.style.transform = `translate3d(${(px - this.cursorHotX * invScale).toFixed(1)}px, ${(py - this.cursorHotY * invScale).toFixed(1)}px, 0) scale(${invScale.toFixed(3)})`;
  }

  private applyTransform({ rubberBand = false, animate = false } = {}): void {
    const minS = this.fitMinScale();
    if (!rubberBand) {
      if (this.scale <= minS + 0.01) {
        this.scale = minS;
        if (minS <= 1.01) {
          this.tx = 0;
          this.ty = 0;
        }
      }
      if (this.scale > ZOOM_MAX) this.scale = ZOOM_MAX;
    }
    if (this.dom.stage) {
      const rect = this.dom.stage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        if (this.scale <= 1) {
          const maxPull = rect.width * 0.14;
          const cx = (rect.width * (1 - this.scale)) / 2;
          const cy = (rect.height * (1 - this.scale)) / 2;
          this.tx = Math.max(cx - maxPull, Math.min(cx + maxPull, this.tx));
          this.ty = Math.max(cy - maxPull, Math.min(cy + maxPull, this.ty));
        } else {
          const minTx = rect.width * (1 - this.scale);
          let minTy = rect.height * (1 - this.scale);
          let maxTy = 0;
          const info = this.getMediaDimensions();
          if (info && this.scale >= minS - 0.01) {
            const box = computeContainedBox(rect.width, rect.height, info.natW, info.natH);
            if (box && box.drawH * this.scale >= rect.height - 1) {
              minTy = rect.height - (box.offY + box.drawH) * this.scale;
              maxTy = -box.offY * this.scale;
            }
          }
          this.tx = Math.max(minTx, Math.min(0, this.tx));
          this.ty = Math.max(minTy, Math.min(maxTy, this.ty));
        }
      }
    }

    if (this.dom.viewport) {
      if (this.zoomAnimTimer !== null) {
        clearTimeout(this.zoomAnimTimer);
        this.zoomAnimTimer = null;
      }
      const reduceMotion =
        typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
      if (animate && !reduceMotion) {
        this.dom.viewport.style.transition = "transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)";
        this.zoomAnimTimer = setTimeout(() => {
          this.zoomAnimTimer = null;
          if (this.dom.viewport) this.dom.viewport.style.transition = "";
        }, 240);
      } else {
        this.dom.viewport.style.transition = "";
      }
      this.dom.viewport.style.transform = `translate3d(${this.tx.toFixed(1)}px, ${this.ty.toFixed(1)}px, 0) scale(${this.scale.toFixed(4)})`;
    }

    if (this.dom.zoomBtn) {
      const zoomed = this.scale > minS + 0.05;
      this.dom.zoomBtn.classList.toggle("hidden", !zoomed);
      const labelEl = this.dom.zoomBtn.querySelector("[data-zoom-label]");
      const labelText = zoomed ? `${this.scale.toFixed(1)}x` : "1x";
      if (labelEl) labelEl.textContent = labelText;
      else this.dom.zoomBtn.textContent = labelText;
    }
    this.renderCursor();
  }

  private async refreshPathHint(token: string): Promise<void> {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 600);
      const r = await fetch("/api/metrics", { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal });
      clearTimeout(t);
      if (r.ok) {
        const md = (await r.json()) as { tailscale_path?: string };
        if (md.tailscale_path) this.updateMetrics({ tailscalePath: md.tailscale_path, path: md.tailscale_path });
      }
    } catch (err) {
      console.warn("[stream] Path hint unavailable:", (err as Error)?.name ?? "unknown");
    }
  }

  private sendTrace(event: string, reason: string, decoded: number, iceState: string, connState: string): void {
    this.updateMetrics({ lastReason: reason || event });
    const token = this.getState().token;
    if (!token) return;
    const elapsed = this.connectStartedAt > 0 ? Math.round(performance.now() - this.connectStartedAt) : 0;
    void fetch("/api/stream/trace", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        event,
        reason,
        mode: this.mode,
        transport_pref: this.getState().transport,
        ice_state: iceState,
        conn_state: connState,
        dc_state: this.metrics.dcState,
        path: this.metrics.path,
        rtt_ms: Math.round(this.metrics.moveRttMs || 0),
        frames_decoded: decoded,
        elapsed_ms: elapsed,
      }),
    }).catch((err) => console.warn("[stream] Trace failed:", (err as Error)?.name ?? "unknown"));
  }

  private async acquireWakeLock(): Promise<void> {
    try {
      if (typeof navigator !== "undefined" && navigator.wakeLock?.request && !this.wakeLock && !document.hidden) {
        this.wakeLock = await navigator.wakeLock.request("screen");
        this.wakeLock.addEventListener("release", () => {
          this.wakeLock = null;
        });
      }
    } catch (err) {
      console.warn("[stream] WakeLock unavailable:", (err as Error)?.name ?? "unknown");
      this.wakeLock = null;
    }
  }

  private async releaseWakeLock(): Promise<void> {
    if (!this.wakeLock) return;
    try {
      await this.wakeLock.release();
    } catch (err) {
      console.warn("[stream] WakeLock release error:", (err as Error)?.name ?? "unknown");
    }
    this.wakeLock = null;
  }
}

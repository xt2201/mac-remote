/** ACK-flow-controlled binary JPEG transport over WebSocket (/ws/screen). */

import type { ServerMessage } from "../core/protocol";

export interface JpegMetricsPatch {
  tailscalePath?: string;
  path?: string;
  dropped?: number;
  capFps?: number;
  encMs?: number;
  fps?: number;
  kbps?: number;
  res?: string;
  frameLagMs?: number;
  baseLagMs?: number | null;
  driftMs?: number;
}

export interface JpegConnectParams {
  token: string;
  protocol: number;
  displayId: number;
  quality: string;
  showLocalCursor: boolean;
}

export interface JpegTransportCallbacks {
  getImageElement: () => HTMLImageElement | null;
  onFirstFrame: () => void;
  onCursorRender: () => void;
  onProtocolMismatch: () => void;
  onReconnecting: (attempt: number) => void;
  onStopped: (badgeText: string, placeholderText: string) => void;
  onMetricsUpdate: (patch: JpegMetricsPatch) => void;
}

export class JpegWsTransport {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private noFrameTimer: ReturnType<typeof setTimeout> | null = null;
  private objectUrl: string | null = null;
  private retryCount = 0;
  private framesReceived = 0;
  private bytesWindow = 0;
  private framesWindow = 0;
  private windowStart = 0;
  private baseLagMs: number | null = null;
  private closedByCaller = false;

  private readonly callbacks: JpegTransportCallbacks;

  constructor(callbacks: JpegTransportCallbacks) {
    this.callbacks = callbacks;
  }

  connect(params: JpegConnectParams): void {
    this.close();
    this.closedByCaller = false;
    this.framesReceived = 0;
    this.bytesWindow = 0;
    this.framesWindow = 0;
    this.windowStart = performance.now();
    this.baseLagMs = null;

    const proto = typeof location !== "undefined" && location.protocol === "https:" ? "wss:" : "ws:";
    const host = typeof location !== "undefined" ? location.host : "127.0.0.1:8765";
    const ws = new WebSocket(`${proto}//${host}/ws/screen`);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    let lastErrorMsg = "";
    let fatalError = false;

    this.noFrameTimer = setTimeout(() => {
      if (!this.closedByCaller && this.ws === ws && this.framesReceived === 0) {
        this.callbacks.onStopped(
          "Không có hình",
          lastErrorMsg || "Không nhận được khung hình từ Mac. Kiểm tra quyền Screen Recording.",
        );
      }
    }, 6000);

    ws.onopen = () => {
      if (this.ws !== ws) return;
      ws.send(
        JSON.stringify({
          t: "auth",
          token: params.token,
          protocol: params.protocol,
          display_id: params.displayId,
          quality: params.quality,
          show_cursor: !params.showLocalCursor,
          frame_hdr: true,
        }),
      );
    };

    ws.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
      if (this.closedByCaller || this.ws !== ws) return;
      if (typeof event.data === "string") {
        try {
          const msg = JSON.parse(event.data) as ServerMessage;
          if (msg.t === "error" && msg.code === "protocol_mismatch") {
            fatalError = true;
            this.callbacks.onProtocolMismatch();
          } else if (msg.t === "error") {
            lastErrorMsg = msg.message ?? "Lỗi capture màn hình";
            if (msg.code === "no_screen_recording_permission") fatalError = true;
          } else if (msg.t === "stats") {
            const patch: JpegMetricsPatch = {};
            if (msg.tailscale_path) {
              patch.tailscalePath = msg.tailscale_path;
              patch.path = msg.tailscale_path;
            }
            if (msg.jpeg_dropped !== undefined) patch.dropped = msg.jpeg_dropped;
            if (msg.helper) {
              patch.capFps = msg.helper.cap_fps ?? 0;
              patch.encMs = msg.helper.jpeg_enc_ms ?? 0;
              if (msg.helper.jpeg_width && msg.helper.jpeg_height) {
                patch.res = `${msg.helper.jpeg_width}x${msg.helper.jpeg_height}`;
              }
            }
            this.callbacks.onMetricsUpdate(patch);
          }
        } catch (err) {
          console.warn("[jpeg-ws] Malformed stats message:", (err as Error)?.name ?? "unknown");
        }
        return;
      }

      if (this.noFrameTimer !== null) {
        clearTimeout(this.noFrameTimer);
        this.noFrameTimer = null;
      }
      this.retryCount = 0;

      const buf = event.data;
      let seq = 0;
      let serverMs = 0;
      let jpegSlice = buf;
      const patch: JpegMetricsPatch = {};

      if (buf.byteLength > 12) {
        const view = new DataView(buf);
        seq = view.getUint32(0, false);
        serverMs = view.getUint32(4, false);
        const encX10 = view.getUint16(8, false);
        patch.encMs = Number((encX10 / 10).toFixed(1));
        jpegSlice = buf.slice(12);
      }

      const nowPerf = performance.now();
      this.bytesWindow += buf.byteLength;
      this.framesWindow += 1;
      const winSec = (nowPerf - this.windowStart) / 1000;
      if (winSec >= 1.0) {
        patch.fps = Math.round(this.framesWindow / winSec);
        patch.kbps = Math.round((this.bytesWindow * 8) / winSec / 1000);
        this.bytesWindow = 0;
        this.framesWindow = 0;
        this.windowStart = nowPerf;
      }

      if (serverMs > 0) {
        const rawDiff = ((Date.now() >>> 0) - serverMs) | 0;
        if (Math.abs(rawDiff) < 10_000) {
          const lag = Math.max(0, rawDiff);
          if (this.baseLagMs === null) this.baseLagMs = lag;
          patch.frameLagMs = lag;
          patch.baseLagMs = this.baseLagMs;
          patch.driftMs = lag - this.baseLagMs;
        }
      }

      if (Object.keys(patch).length > 0) this.callbacks.onMetricsUpdate(patch);

      const blob = new Blob([jpegSlice], { type: "image/jpeg" });
      const nextUrl = URL.createObjectURL(blob);
      const prevUrl = this.objectUrl;
      this.objectUrl = nextUrl;

      const sendAck = () => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ t: "ack", seq }));
        }
      };

      const img = this.callbacks.getImageElement();
      if (img) {
        img.onload = () => {
          if (prevUrl) URL.revokeObjectURL(prevUrl);
          this.callbacks.onCursorRender();
          sendAck();
        };
        img.onerror = () => {
          if (prevUrl) URL.revokeObjectURL(prevUrl);
          sendAck();
        };
        img.src = nextUrl;
      } else {
        if (prevUrl) URL.revokeObjectURL(prevUrl);
        sendAck();
      }

      this.framesReceived += 1;
      if (this.framesReceived === 1) {
        this.callbacks.onFirstFrame();
      }
    };

    ws.onclose = (ev: CloseEvent) => {
      if (this.noFrameTimer !== null) {
        clearTimeout(this.noFrameTimer);
        this.noFrameTimer = null;
      }
      if (this.ws !== ws || this.closedByCaller) return;
      const isFatal =
        fatalError ||
        (ev.code === 1008 &&
          (ev.reason === "invalid_token" || ev.reason === "no_permission" || ev.reason === "protocol_mismatch"));
      if (!isFatal && this.retryCount < 5) {
        this.retryCount += 1;
        const waitMs = Math.min(4000, 800 * Math.pow(1.6, this.retryCount - 1));
        this.callbacks.onReconnecting(this.retryCount);
        this.reconnectTimer = setTimeout(() => {
          if (!this.closedByCaller) this.connect(params);
        }, waitMs);
        return;
      }
      this.callbacks.onStopped(
        lastErrorMsg ? "Lỗi" : "Đã ngắt luồng",
        lastErrorMsg || "Luồng màn hình đã đóng. Nhấn Bắt đầu để thử lại.",
      );
    };
  }

  close(): void {
    this.closedByCaller = true;
    if (this.noFrameTimer !== null) {
      clearTimeout(this.noFrameTimer);
      this.noFrameTimer = null;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch (err) {
        console.warn("[jpeg-ws] Socket close error:", (err as Error)?.name ?? "unknown");
      }
      this.ws = null;
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }
}

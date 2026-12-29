/** WebRTC H.264/audio + unordered DataChannel transport (tailnet-direct, no external STUN). */

import { computeStreamTimeouts, type StreamTimeouts } from "../core/cursor";
import type { ServerMessage } from "../core/protocol";

export interface WebRtcMetricsPatch {
  iceState?: string;
  dcState?: string;
  iceType?: string;
  tailscalePath?: string;
  path?: string;
  fps?: number;
  kbps?: number;
  res?: string;
  encMs?: number;
  jitterMs?: number;
  frameLagMs?: number;
  baseLagMs?: number | null;
  driftMs?: number;
  dropped?: number;
}

export interface WebRtcConnectParams {
  token: string;
  displayId: number;
  quality: string;
  audio: boolean;
  showLocalCursor: boolean;
  pathHint: string;
  moveRttMs: number;
}

export interface WebRtcTransportCallbacks {
  onMediaStream: (stream: MediaStream) => void;
  onConnected: () => void;
  onDisconnectedGrace: () => void;
  onFallbackRequested: (label: string, reasonCode: string) => void;
  onErrorState: (label: string, placeholder: string) => void;
  onCursorSync: (msg: ServerMessage) => void;
  onMetricsUpdate: (patch: WebRtcMetricsPatch) => void;
  onTrace: (event: string, reason: string, decoded: number, iceState: string, connState: string) => void;
  getLastInteractionAt: () => number;
  getEffectivePath: () => string;
  getMoveRttMs: () => number;
  isLockedWebRtc: () => boolean;
}

interface LowLatencyReceiver extends RTCRtpReceiver {
  playoutDelayHint?: number;
}

export class WebRtcTransport {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private upgradeTimer: ReturnType<typeof setTimeout> | null = null;
  private upgradePc: RTCPeerConnection | null = null;
  private upgradeAttempts = 0;

  private prevBytes = 0;
  private prevFrames = 0;
  private prevStatsAt = 0;
  private lastDecoded = 0;
  private baseLagMs: number | null = null;

  private readonly callbacks: WebRtcTransportCallbacks;

  constructor(callbacks: WebRtcTransportCallbacks) {
    this.callbacks = callbacks;
  }

  get lastDecodedFrames(): number {
    return this.lastDecoded;
  }

  sendFast(payload: object): boolean {
    if (this.dc && this.dc.readyState === "open") {
      this.dc.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  async connect(params: WebRtcConnectParams): Promise<void> {
    this.close();
    this.baseLagMs = null;
    this.lastDecoded = 0;
    const timeouts = computeStreamTimeouts(params.pathHint, params.moveRttMs);

    this.connectTimer = setTimeout(() => {
      if (!this.pc || this.pc.connectionState === "connected") return;
      if (this.callbacks.isLockedWebRtc()) {
        this.callbacks.onTrace("webrtc_connect_slow", "locked_webrtc_waiting", this.lastDecoded, this.pc.iceConnectionState, this.pc.connectionState);
        this.callbacks.onDisconnectedGrace();
      } else {
        this.callbacks.onFallbackRequested("WebRTC quá hạn → JPEG", "webrtc_connect_timeout");
      }
    }, timeouts.connectTimeoutMs);

    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    const dc = pc.createDataChannel("control", { ordered: false, maxRetransmits: 0 });
    this.dc = dc;
    this.wireDataChannel(pc, dc);

    pc.addTransceiver("video", { direction: "recvonly" });
    if (params.audio) pc.addTransceiver("audio", { direction: "recvonly" });

    pc.ontrack = (event) => {
      if (this.pc !== pc) return;
      const recv = event.receiver as LowLatencyReceiver;
      if (recv) {
        try {
          if ("playoutDelayHint" in recv) recv.playoutDelayHint = 0;
          if ("jitterBufferTarget" in recv) recv.jitterBufferTarget = 0;
        } catch (err) {
          console.warn("[webrtc] Low-latency hints unsupported:", (err as Error)?.name ?? "unknown");
        }
      }
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      this.callbacks.onMediaStream(stream);
    };

    pc.oniceconnectionstatechange = () => {
      if (this.pc !== pc) return;
      this.callbacks.onMetricsUpdate({ iceState: pc.iceConnectionState });
    };

    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.connectionState === "connected") {
        this.clearTimers();
        this.callbacks.onConnected();
        this.callbacks.onTrace("webrtc_connected", "ok", this.lastDecoded, pc.iceConnectionState, pc.connectionState);
        this.startStatsPoller(pc, params.token, timeouts);
      } else if (pc.connectionState === "disconnected") {
        if (this.disconnectTimer === null) {
          this.callbacks.onDisconnectedGrace();
          this.disconnectTimer = setTimeout(() => {
            this.disconnectTimer = null;
            if (this.pc !== pc || pc.connectionState === "connected") return;
            if (this.callbacks.isLockedWebRtc()) {
              this.callbacks.onTrace("webrtc_disconnected", "locked_webrtc_retry", this.lastDecoded, pc.iceConnectionState, pc.connectionState);
              this.callbacks.onErrorState("WebRTC mất kết nối", "Kết nối WebRTC tạm gián đoạn.");
            } else {
              this.callbacks.onFallbackRequested("Mất WebRTC → JPEG", "webrtc_disconnected_timeout");
            }
          }, timeouts.disconnectGraceMs);
        }
      } else if (pc.connectionState === "failed") {
        this.clearTimers();
        if (this.callbacks.isLockedWebRtc()) {
          this.callbacks.onTrace("webrtc_failed", "ice_failed", this.lastDecoded, pc.iceConnectionState, pc.connectionState);
          this.callbacks.onErrorState("WebRTC thất bại", "Kết nối WebRTC H.264 thất bại.");
        } else {
          this.callbacks.onFallbackRequested("WebRTC lỗi → JPEG", "webrtc_connection_failed");
        }
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (!pc.localDescription) throw new Error("Missing local SDP offer");

    const resp = await fetch("/api/webrtc/offer", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.token}`,
      },
      body: JSON.stringify({
        sdp: pc.localDescription.sdp,
        type: pc.localDescription.type,
        display_id: params.displayId,
        quality: params.quality,
        audio: params.audio,
        show_cursor: !params.showLocalCursor,
      }),
    });

    if (!resp.ok) {
      let detail = "";
      try {
        const body = (await resp.json()) as { detail?: string };
        detail = body.detail ?? "";
      } catch {
        detail = "";
      }
      const err = new Error(detail || `Lỗi WebRTC: ${resp.status}`) as Error & { fatal?: boolean };
      if (resp.status === 401 || resp.status === 403) err.fatal = true;
      throw err;
    }

    const answer = (await resp.json()) as RTCSessionDescriptionInit;
    if (this.pc !== pc) return;
    await pc.setRemoteDescription(new RTCSessionDescription({ type: answer.type, sdp: answer.sdp }));
  }

  scheduleUpgradeProbe(params: Omit<WebRtcConnectParams, "pathHint" | "moveRttMs">, onUpgraded: () => void): void {
    if (this.upgradeAttempts >= 6) return;
    if (this.upgradeTimer !== null) clearTimeout(this.upgradeTimer);
    this.upgradeTimer = setTimeout(() => {
      this.upgradeTimer = null;
      void this.attemptUpgradeProbe(params, onUpgraded);
    }, 20_000);
  }

  private async attemptUpgradeProbe(
    params: Omit<WebRtcConnectParams, "pathHint" | "moveRttMs">,
    onUpgraded: () => void,
  ): Promise<void> {
    if (!params.token) return;
    this.upgradeAttempts += 1;
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.upgradePc = pc;
    const dc = pc.createDataChannel("control", { ordered: false, maxRetransmits: 0 });
    let pendingStream: MediaStream | null = null;
    let settled = false;

    const cleanupProbe = () => {
      if (this.upgradePc === pc) this.upgradePc = null;
      try {
        dc.close();
        pc.close();
      } catch (err) {
        console.warn("[webrtc] Probe close error:", (err as Error)?.name ?? "unknown");
      }
    };

    const failTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupProbe();
      this.scheduleUpgradeProbe(params, onUpgraded);
    }, 8000);

    pc.ontrack = (event) => {
      pendingStream = event.streams[0] ?? new MediaStream([event.track]);
      const recv = event.receiver as LowLatencyReceiver;
      if (recv) {
        try {
          if ("playoutDelayHint" in recv) recv.playoutDelayHint = 0;
          if ("jitterBufferTarget" in recv) recv.jitterBufferTarget = 0;
        } catch (err) {
          console.warn("[webrtc] Probe hint unsupported:", (err as Error)?.name ?? "unknown");
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (settled || this.upgradePc !== pc) return;
      if (pc.connectionState === "connected") {
        settled = true;
        clearTimeout(failTimer);
        this.upgradePc = null;
        this.upgradeAttempts = 0;
        this.pc = pc;
        this.dc = dc;
        this.wireDataChannel(pc, dc);
        onUpgraded();
        if (pendingStream) this.callbacks.onMediaStream(pendingStream);
        this.callbacks.onConnected();
        const timeouts = computeStreamTimeouts(this.callbacks.getEffectivePath(), this.callbacks.getMoveRttMs());
        this.startStatsPoller(pc, params.token, timeouts);
      } else if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        settled = true;
        clearTimeout(failTimer);
        cleanupProbe();
        this.scheduleUpgradeProbe(params, onUpgraded);
      }
    };

    try {
      pc.addTransceiver("video", { direction: "recvonly" });
      if (params.audio) pc.addTransceiver("audio", { direction: "recvonly" });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (!pc.localDescription) throw new Error("Missing probe SDP");
      const resp = await fetch("/api/webrtc/offer", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${params.token}`,
        },
        body: JSON.stringify({
          sdp: pc.localDescription.sdp,
          type: pc.localDescription.type,
          display_id: params.displayId,
          quality: params.quality,
          audio: params.audio,
          show_cursor: !params.showLocalCursor,
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const answer = (await resp.json()) as RTCSessionDescriptionInit;
      if (this.upgradePc !== pc || settled) {
        cleanupProbe();
        return;
      }
      await pc.setRemoteDescription(new RTCSessionDescription({ type: answer.type, sdp: answer.sdp }));
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(failTimer);
        cleanupProbe();
        this.scheduleUpgradeProbe(params, onUpgraded);
      }
    }
  }

  private wireDataChannel(pc: RTCPeerConnection, dc: RTCDataChannel): void {
    dc.onopen = () => {
      if (this.pc === pc) this.callbacks.onMetricsUpdate({ dcState: "open" });
    };
    dc.onclose = () => {
      if (this.pc === pc) this.callbacks.onMetricsUpdate({ dcState: "closed" });
    };
    dc.onmessage = (ev: MessageEvent<string>) => {
      if (this.pc !== pc) return;
      try {
        const msg = JSON.parse(ev.data) as ServerMessage;
        if (msg.t === "cursor") this.callbacks.onCursorSync(msg);
      } catch (err) {
        console.warn("[webrtc] Bad DataChannel msg:", (err as Error)?.name ?? "unknown");
      }
    };
  }

  private startStatsPoller(pc: RTCPeerConnection, token: string, _timeouts: StreamTimeouts): void {
    if (this.statsTimer !== null) clearInterval(this.statsTimer);
    this.prevBytes = 0;
    this.prevFrames = 0;
    this.prevStatsAt = performance.now();
    let lastDecodedCount = -1;
    let lastDecodeAdvanceAt = performance.now();
    let stallKfSentAt = 0;
    let pollTick = 0;

    this.statsTimer = setInterval(async () => {
      if (this.pc !== pc) return;
      pollTick += 1;
      try {
        const report = await pc.getStats();
        let selectedPair: Record<string, unknown> | null = null;
        const candidates: Record<string, Record<string, unknown>> = {};
        const now = performance.now();
        const patch: WebRtcMetricsPatch = {};

        report.forEach((raw) => {
          const s = raw as unknown as Record<string, unknown>;
          const type = s["type"];
          if (type === "local-candidate" || type === "remote-candidate") {
            if (typeof s["id"] === "string") candidates[s["id"]] = s;
          } else if (type === "candidate-pair" && (s["selected"] || s["nominated"]) && s["state"] === "succeeded") {
            selectedPair = s;
          } else if (type === "inbound-rtp" && s["kind"] === "video") {
            const decoded = Number(s["framesDecoded"] ?? 0);
            this.lastDecoded = decoded;
            if (decoded > lastDecodedCount) {
              lastDecodedCount = decoded;
              lastDecodeAdvanceAt = now;
              stallKfSentAt = 0;
            }
            if (pollTick % 2 === 0 || this.prevBytes === 0) {
              const dt = Math.max(0.1, (now - this.prevStatsAt) / 1000);
              const bytes = Number(s["bytesReceived"] ?? 0);
              if (this.prevBytes > 0) patch.kbps = Math.round(((bytes - this.prevBytes) * 8) / dt / 1000);
              if (this.prevFrames > 0) patch.fps = Math.round((decoded - this.prevFrames) / dt);
              this.prevBytes = bytes;
              this.prevFrames = decoded;
              this.prevStatsAt = now;
            }
            if (s["frameWidth"] && s["frameHeight"]) {
              patch.res = `${String(s["frameWidth"])}x${String(s["frameHeight"])}`;
            }
            const emitted = Number(s["jitterBufferEmittedCount"] ?? 0);
            if (emitted > 0) {
              const jitMs = Math.round((Number(s["jitterBufferDelay"] ?? 0) / emitted) * 1000);
              patch.jitterMs = jitMs;
              patch.frameLagMs = jitMs;
              if (this.baseLagMs === null) this.baseLagMs = jitMs;
              patch.baseLagMs = this.baseLagMs;
              patch.driftMs = jitMs - this.baseLagMs;
            }
            patch.dropped = Number(s["framesDropped"] ?? 0);
          }
        });

        const curTimeouts = computeStreamTimeouts(this.callbacks.getEffectivePath(), this.callbacks.getMoveRttMs());
        const stalledMs = now - lastDecodeAdvanceAt;
        const recentInput = now - this.callbacks.getLastInteractionAt() < 3500;
        const kfThreshold = recentInput ? curTimeouts.stallKfInputMs : curTimeouts.stallKfIdleMs;
        if (stallKfSentAt === 0 && stalledMs >= kfThreshold) {
          stallKfSentAt = now;
          this.sendFast({ t: "keyframe" });
        } else if (stallKfSentAt > 0 && now - stallKfSentAt >= curTimeouts.stallFallbackMs) {
          if (lastDecodedCount > 0 && pc.connectionState === "connected") {
            if (now - stallKfSentAt >= Math.max(8000, curTimeouts.stallFallbackMs)) {
              stallKfSentAt = now;
              this.sendFast({ t: "keyframe" });
              this.callbacks.onTrace("webrtc_stall_idr", `decoded_${lastDecodedCount}`, lastDecodedCount, pc.iceConnectionState, pc.connectionState);
            }
          } else if (this.callbacks.isLockedWebRtc()) {
            stallKfSentAt = now;
            this.sendFast({ t: "keyframe" });
            this.callbacks.onTrace("webrtc_stalled_locked", `decoded_${lastDecodedCount}`, lastDecodedCount, pc.iceConnectionState, pc.connectionState);
          } else {
            this.callbacks.onFallbackRequested("WebRTC đứng hình → JPEG", "stall_zero_decoded");
            return;
          }
        }

        if (selectedPair) {
          const sp = selectedPair as Record<string, unknown>;
          const remote = typeof sp["remoteCandidateId"] === "string" ? candidates[sp["remoteCandidateId"]] : undefined;
          const local = typeof sp["localCandidateId"] === "string" ? candidates[sp["localCandidateId"]] : undefined;
          const ct = String(remote?.["candidateType"] ?? local?.["candidateType"] ?? "?");
          patch.iceType = ct === "relay" ? "webrtc-relay" : `webrtc-${ct}`;
          if (!this.callbacks.getEffectivePath().includes("relay") && !this.callbacks.getEffectivePath().includes("direct")) {
            patch.path = patch.iceType;
          }
        }

        if (pollTick % 2 === 0) {
          const mr = await fetch("/api/metrics", { headers: { Authorization: `Bearer ${token}` } });
          if (mr.ok) {
            const md = (await mr.json()) as { helper?: { h264_enc_ms?: number }; tailscale_path?: string };
            if (md.helper?.h264_enc_ms !== undefined) patch.encMs = md.helper.h264_enc_ms;
            if (md.tailscale_path) {
              patch.tailscalePath = md.tailscale_path;
              patch.path = md.tailscale_path;
            }
          }
        }
        this.callbacks.onMetricsUpdate(patch);
      } catch (err) {
        console.warn("[webrtc] Stats poll error:", (err as Error)?.name ?? "unknown");
      }
    }, 500);
  }

  private clearTimers(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.disconnectTimer !== null) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    if (this.upgradeTimer !== null) {
      clearTimeout(this.upgradeTimer);
      this.upgradeTimer = null;
    }
  }

  resetUpgradeAttempts(): void {
    this.upgradeAttempts = 0;
  }

  close(): void {
    this.clearTimers();
    if (this.upgradePc) {
      try {
        this.upgradePc.close();
      } catch (err) {
        console.warn("[webrtc] Upgrade PC close error:", (err as Error)?.name ?? "unknown");
      }
      this.upgradePc = null;
    }
    if (this.dc) {
      try {
        this.dc.close();
      } catch (err) {
        console.warn("[webrtc] DC close error:", (err as Error)?.name ?? "unknown");
      }
      this.dc = null;
    }
    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      this.pc.ontrack = null;
      try {
        this.pc.close();
      } catch (err) {
        console.warn("[webrtc] PC close error:", (err as Error)?.name ?? "unknown");
      }
      this.pc = null;
    }
  }
}

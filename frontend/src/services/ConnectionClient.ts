/** Typed WebSocket + REST connection manager with exponential backoff and visibility polling. */

import {
  PROTOCOL_VERSION,
  translateServerError,
  type ControlMessage,
  type ServerMessage,
  type StatusResponse,
} from "../core/protocol";
import { clearTokenFromStorage } from "../core/storage";
import type { AppAction, AppState } from "../state/types";

const BACKOFF_INITIAL_MS = 1000;
const BACKOFF_MAX_MS = 8000;
const RATE_LIMIT_RETRY_MS = 5000;
const STATUS_POLL_INTERVAL_MS = 15000;

export interface ConnectionClientOptions {
  getState: () => AppState;
  dispatch: (action: AppAction) => void;
  onMessage?: (msg: ServerMessage) => void;
  onReleaseAll?: () => void;
  pollIntervalMs?: number;
}

export class ConnectionClient {
  private readonly getState: () => AppState;
  private readonly dispatch: (action: AppAction) => void;
  private readonly onMessage?: (msg: ServerMessage) => void;
  private readonly onReleaseAll?: () => void;
  private readonly pollIntervalMs: number;

  private ws: WebSocket | null = null;
  private wsAuthed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = BACKOFF_INITIAL_MS;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private lastErrorCode = "";

  private readonly handleVisibilityChange = () => this.onVisibilityChange();
  private readonly handleOnline = () => this.onOnline();
  private readonly handleOffline = () => this.onOffline();

  constructor(options: ConnectionClientOptions) {
    this.getState = options.getState;
    this.dispatch = options.dispatch;
    this.onMessage = options.onMessage;
    this.onReleaseAll = options.onReleaseAll;
    this.pollIntervalMs = options.pollIntervalMs ?? STATUS_POLL_INTERVAL_MS;

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.handleOnline);
      window.addEventListener("offline", this.handleOffline);
    }
  }

  private getToken(): string {
    return this.getState().token;
  }

  private isHidden(): boolean {
    return typeof document !== "undefined" && Boolean(document.hidden);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocketRaw(): void {
    if (!this.ws) return;
    const prev = this.ws;
    this.ws = null;
    this.wsAuthed = false;
    prev.onopen = null;
    prev.onmessage = null;
    prev.onclose = null;
    prev.onerror = null;
    try {
      prev.close();
    } catch (err) {
      console.warn("[conn] Socket close error:", (err as Error)?.name ?? "unknown");
    }
  }

  async apiFetch<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
    const token = this.getToken();
    const headers = new Headers(options.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (options.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const resp = await fetch(path, { ...options, headers });
    if (resp.status === 401) {
      this.clearTokenAndStop();
      throw new Error(translateServerError("Invalid token"));
    }
    if (!resp.ok) {
      let detail = "";
      const errText = await resp.text().catch(() => "");
      try {
        const parsed = JSON.parse(errText) as { detail?: string; message?: string };
        detail = parsed.detail ?? parsed.message ?? "";
      } catch {
        detail = errText;
      }
      throw new Error(translateServerError(detail || `Lỗi HTTP ${resp.status}`));
    }
    return (await resp.json()) as T;
  }

  connectWS(): void {
    const token = this.getToken();
    if (!token) {
      this.stopped = true;
      this.clearReconnectTimer();
      this.stopStatusPolling();
      this.closeSocketRaw();
      this.dispatch({ type: "PATCH", patch: { connState: "auth_required" } });
      this.dispatch({ type: "OPEN_MODAL", modal: "pair" });
      return;
    }

    this.stopped = false;
    this.clearReconnectTimer();
    this.closeSocketRaw();
    this.lastErrorCode = "";
    this.dispatch({ type: "PATCH", patch: { connState: "connecting" } });

    const proto = typeof location !== "undefined" && location.protocol === "https:" ? "wss:" : "ws:";
    const host = typeof location !== "undefined" ? location.host : "127.0.0.1:8765";
    const ws = new WebSocket(`${proto}//${host}/ws`);
    this.ws = ws;
    this.wsAuthed = false;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      ws.send(JSON.stringify({ t: "auth", token, protocol: PROTOCOL_VERSION }));
    };

    ws.onmessage = (event: MessageEvent<string>) => {
      if (this.ws !== ws) return;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(event.data) as ServerMessage;
      } catch (err) {
        console.warn("[conn] Malformed WS payload:", (err as Error)?.name ?? "unknown");
        return;
      }

      if (msg.t === "auth_ok") {
        this.wsAuthed = true;
        this.reconnectDelay = BACKOFF_INITIAL_MS;
        if (msg.protocol && msg.protocol !== PROTOCOL_VERSION) {
          this.dispatch({
            type: "PATCH",
            patch: { connState: "protocol_mismatch", protocolMismatchBanner: true },
          });
          return;
        }
        this.dispatch({
          type: "PATCH",
          patch: { connState: "online", loggedOut: false },
        });
        this.startStatusPolling();
        this.onMessage?.(msg);
        return;
      }

      if (msg.t === "error") {
        this.lastErrorCode = msg.code ?? "";
        if (msg.code === "protocol_mismatch") {
          this.dispatch({
            type: "PATCH",
            patch: { connState: "protocol_mismatch", protocolMismatchBanner: true },
          });
        } else {
          this.dispatch({
            type: "SHOW_HUD",
            text: translateServerError(msg.message ?? msg.code ?? "Lỗi kết nối"),
            isError: true,
          });
        }
        this.onMessage?.(msg);
        return;
      }

      this.onMessage?.(msg);
    };

    ws.onclose = (ev: CloseEvent) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.wsAuthed = false;
      this.stopStatusPolling();
      this.onReleaseAll?.();
      if (this.stopped) return;

      const reason = ev.reason || this.lastErrorCode;
      if (ev.code === 1008) {
        if (reason === "protocol_mismatch") {
          this.stopped = true;
          this.dispatch({
            type: "PATCH",
            patch: { connState: "protocol_mismatch", protocolMismatchBanner: true },
          });
          return;
        }
        if (reason === "invalid_token") {
          this.clearTokenAndStop();
          return;
        }
        if (reason === "rate_limited") {
          this.dispatch({ type: "PATCH", patch: { connState: "reconnecting" } });
          this.dispatch({
            type: "SHOW_HUD",
            text: translateServerError("Rate limited"),
            isError: true,
          });
          this.clearReconnectTimer();
          this.reconnectTimer = setTimeout(() => {
            if (!this.stopped) this.connectWS();
          }, RATE_LIMIT_RETRY_MS);
          return;
        }
      }

      this.dispatch({ type: "PATCH", patch: { connState: "reconnecting" } });
      const delay = this.reconnectDelay;
      this.reconnectDelay = Math.min(BACKOFF_MAX_MS, Math.round(this.reconnectDelay * 1.6));
      this.clearReconnectTimer();
      this.reconnectTimer = setTimeout(() => {
        if (!this.stopped) this.connectWS();
      }, delay);
    };

    ws.onerror = () => {
      // onclose handles state transitions and reconnect backoff.
    };
  }

  send(payload: ControlMessage): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.wsAuthed) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  clearTokenAndStop(): void {
    this.stopped = true;
    this.clearReconnectTimer();
    this.stopStatusPolling();
    this.closeSocketRaw();
    clearTokenFromStorage();
    this.onReleaseAll?.();
    this.dispatch({ type: "LOGOUT" });
  }

  async pollStatusOnce(): Promise<StatusResponse | null> {
    if (this.isHidden() || this.getState().connState !== "online") return null;
    try {
      const status = await this.apiFetch<StatusResponse>("/api/status");
      if (status && typeof status === "object") {
        this.dispatch({
          type: "PATCH",
          patch: {
            statusData: status,
            battery: status.battery ?? null,
            keepAwake: Boolean(status.keep_awake),
            screenLocked: Boolean(status.screen_locked),
            unlockEnabled: Boolean(status.features?.unlock),
            privacyDim: Boolean(status.privacy_dim_active),
            muteMac: Boolean(status.mute_mac_active),
            ...(status.hostname ? { hostName: status.hostname } : {}),
            ...(status.protocol && status.protocol !== PROTOCOL_VERSION
              ? { protocolMismatchBanner: true }
              : {}),
          },
        });
      }
      return status;
    } catch (err) {
      console.warn("[conn] Status poll failed:", (err as Error)?.name ?? "unknown");
      return null;
    }
  }

  startStatusPolling(): void {
    this.stopStatusPolling();
    if (this.isHidden() || this.getState().connState !== "online") return;
    this.statusTimer = setInterval(() => {
      if (this.isHidden() || this.getState().connState !== "online") return;
      void this.pollStatusOnce();
    }, this.pollIntervalMs);
  }

  stopStatusPolling(): void {
    if (this.statusTimer !== null) {
      clearInterval(this.statusTimer);
      this.statusTimer = null;
    }
  }

  disconnect(): void {
    this.stopped = true;
    this.clearReconnectTimer();
    this.stopStatusPolling();
    this.closeSocketRaw();
    this.onReleaseAll?.();
    this.dispatch({ type: "PATCH", patch: { connState: "disconnected" } });
  }

  private onVisibilityChange(): void {
    if (this.isHidden()) {
      this.onReleaseAll?.();
      this.stopStatusPolling();
      return;
    }
    if (this.getState().connState === "online") {
      this.startStatusPolling();
      void this.pollStatusOnce();
    } else if (!this.stopped && this.getToken() && !this.wsAuthed) {
      this.reconnectDelay = 500;
      this.connectWS();
    }
  }

  private onOnline(): void {
    if (!this.stopped && this.getToken() && !this.wsAuthed) {
      this.reconnectDelay = 500;
      this.connectWS();
    }
  }

  private onOffline(): void {
    this.stopStatusPolling();
    if (!this.stopped && this.getState().connState === "online") {
      this.dispatch({ type: "PATCH", patch: { connState: "reconnecting" } });
    }
  }

  destroy(): void {
    this.disconnect();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.handleOnline);
      window.removeEventListener("offline", this.handleOffline);
    }
  }
}

/**
 * WebSocket + REST connection manager with Vietnamese error translation,
 * exponential backoff, visibility-aware status polling, and clean logout.
 */

export const PROTOCOL_VERSION = 1;

const ERROR_TRANSLATIONS = [
  [/screen is not verified locked/i, "Màn hình Mac chưa được xác nhận đang khóa"],
  [/invalid token|unauthorized/i, "Mã ghép nối không hợp lệ"],
  [/rate limited|too many failed auth attempts/i, "Quá nhiều lần thử, vui lòng đợi một lát"],
  [/too many unlock attempts/i, "Quá nhiều lần thử mở khóa, vui lòng đợi một lát"],
  [/unlock (is disabled|feature disabled)/i, "Tính năng mở khóa đang tắt trên Mac"],
  [/display not found/i, "Không tìm thấy màn hình"],
  [/shortcut not in whitelist/i, "Phím tắt không nằm trong danh sách cho phép"],
  [/unsupported power action/i, "Thao tác nguồn không được hỗ trợ"],
  [/webrtc unavailable/i, "WebRTC hiện không khả dụng trên Mac"],
  [/no screen recording permission/i, "Mac chưa cấp quyền Ghi màn hình (Screen Recording)"],
  [/invalid gesture/i, "Cử chỉ không hợp lệ"],
  [/auth timeout/i, "Hết thời gian xác thực — đang thử lại"],
  [/protocol mismatch/i, "Phiên bản ứng dụng không khớp — hãy tải lại trang"],
];

export function translateServerError(msg) {
  const raw = String(msg ?? "").trim();
  if (!raw) return "Đã xảy ra lỗi không xác định";
  for (const [pattern, vi] of ERROR_TRANSLATIONS) {
    if (pattern.test(raw)) return vi;
  }
  return raw;
}

const BACKOFF_INITIAL_MS = 1000;
const BACKOFF_MAX_MS = 8000;
const RATE_LIMIT_RETRY_MS = 5000;
const STATUS_POLL_INTERVAL_MS = 15000;
const TOKEN_CACHE_NAME = "macremote-auth-v1";

function removeBackupTokenCache() {
  try {
    if (typeof window !== "undefined" && "caches" in window && window.caches) {
      window.caches.delete(TOKEN_CACHE_NAME).catch(() => undefined);
    }
  } catch {
    // ignore cache errors
  }
}

export class ConnectionManager {
  constructor({
    store,
    onMessage,
    onAuthRequired,
    onProtocolMismatch,
    onReleaseAll,
    onStatusUpdate,
    onHud,
    pollIntervalMs = STATUS_POLL_INTERVAL_MS,
  } = {}) {
    this.store = store;
    this.onMessage = onMessage;
    this.onAuthRequired = onAuthRequired;
    this.onProtocolMismatch = onProtocolMismatch;
    this.onReleaseAll = onReleaseAll;
    this.onStatusUpdate = onStatusUpdate;
    this.onHud = onHud;
    this.pollIntervalMs = pollIntervalMs;

    this.ws = null;
    this.wsAuthed = false;
    this.reconnectTimer = null;
    this.reconnectDelay = BACKOFF_INITIAL_MS;
    this.statusTimer = null;
    this._stopped = false;
    this._lastErrorCode = "";

    this._onVisibilityChange = () => this._handleVisibilityChange();
    this._onOnline = () => this._handleOnline();
    this._onOffline = () => this._handleOffline();

    if (typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("visibilitychange", this._onVisibilityChange);
    }
    if (typeof window !== "undefined" && window.addEventListener) {
      window.addEventListener("online", this._onOnline);
      window.addEventListener("offline", this._onOffline);
    }
  }

  _getToken() {
    return this.store?.getState().token || "";
  }

  _isHidden() {
    return typeof document !== "undefined" && Boolean(document.hidden);
  }

  _clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _closeSocketRaw() {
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
    } catch {
      // ignore close errors
    }
  }

  async apiFetch(path, options = {}) {
    const token = this._getToken();
    const headers = new Headers(options.headers || {});
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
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
        const parsed = JSON.parse(errText);
        detail = parsed.detail || parsed.message || "";
      } catch {
        detail = errText;
      }
      throw new Error(translateServerError(detail || `Lỗi HTTP ${resp.status}`));
    }
    return resp.json();
  }

  connectWS() {
    const token = this._getToken();
    if (!token) {
      this._stopped = true;
      this._clearReconnectTimer();
      this.stopStatusPolling();
      this._closeSocketRaw();
      this.store?.setState({ connState: "auth_required" });
      this.onAuthRequired?.();
      return;
    }

    this._stopped = false;
    this._clearReconnectTimer();
    this._closeSocketRaw();
    this._lastErrorCode = "";

    this.store?.setState({ connState: "connecting" });

    const proto = typeof location !== "undefined" && location.protocol === "https:" ? "wss:" : "ws:";
    const host = typeof location !== "undefined" ? location.host : "127.0.0.1:8765";
    const ws = new WebSocket(`${proto}//${host}/ws`);
    this.ws = ws;
    this.wsAuthed = false;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      ws.send(JSON.stringify({ t: "auth", token, protocol: PROTOCOL_VERSION }));
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.t === "auth_ok") {
        this.wsAuthed = true;
        this.reconnectDelay = BACKOFF_INITIAL_MS;
        if (msg.protocol && msg.protocol !== PROTOCOL_VERSION) {
          this.store?.setState({ connState: "protocol_mismatch" });
          this.onProtocolMismatch?.(msg);
          return;
        }
        this.store?.setState({ connState: "online" });
        this.startStatusPolling();
        this.onMessage?.(msg);
        return;
      }

      if (msg.t === "error") {
        this._lastErrorCode = msg.code || "";
        if (msg.code === "protocol_mismatch") {
          this.store?.setState({ connState: "protocol_mismatch" });
          this.onProtocolMismatch?.(msg);
        } else {
          const text = translateServerError(msg.message || msg.code || "Lỗi kết nối");
          this.onHud?.(text, { isError: true });
        }
        this.onMessage?.(msg);
        return;
      }

      this.onMessage?.(msg);
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.wsAuthed = false;
      this.stopStatusPolling();
      this.onReleaseAll?.();

      if (this._stopped) return;

      const reason = ev?.reason || this._lastErrorCode || "";
      if (ev?.code === 1008) {
        if (reason === "protocol_mismatch") {
          this._stopped = true;
          this.store?.setState({ connState: "protocol_mismatch" });
          this.onProtocolMismatch?.();
          return;
        }
        if (reason === "invalid_token") {
          this.clearTokenAndStop();
          return;
        }
        if (reason === "rate_limited") {
          this.store?.setState({ connState: "reconnecting" });
          this.onHud?.(translateServerError("Rate limited"), { isError: true });
          this._clearReconnectTimer();
          this.reconnectTimer = setTimeout(() => {
            if (!this._stopped) this.connectWS();
          }, RATE_LIMIT_RETRY_MS);
          return;
        }
      }

      this.store?.setState({ connState: "reconnecting" });
      const delay = this.reconnectDelay;
      this.reconnectDelay = Math.min(BACKOFF_MAX_MS, Math.round(this.reconnectDelay * 1.6));
      this._clearReconnectTimer();
      this.reconnectTimer = setTimeout(() => {
        if (!this._stopped) this.connectWS();
      }, delay);
    };

    ws.onerror = () => {
      // onclose handles backoff & state transitions
    };
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.wsAuthed) {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  clearTokenAndStop() {
    this._stopped = true;
    this._clearReconnectTimer();
    this.stopStatusPolling();
    this._closeSocketRaw();

    if (this.store) {
      this.store.setState({ token: "", connState: "auth_required" });
    }
    try {
      if (typeof localStorage !== "undefined" && localStorage) {
        localStorage.removeItem("macremote_token");
      }
    } catch {
      // ignore storage errors
    }
    removeBackupTokenCache();

    this.onReleaseAll?.();
    this.onAuthRequired?.();
  }

  async pollStatusOnce() {
    if (this._isHidden() || this.store?.getState().connState !== "online") return null;
    try {
      const status = await this.apiFetch("/api/status");
      if (this.store && status && typeof status === "object") {
        const patch = {
          statusData: status,
          battery: status.battery ?? null,
          screenLocked: Boolean(status.screen_locked),
          unlockEnabled: Boolean(status.features?.unlock),
          privacyDim: Boolean(status.privacy_dim_active),
          muteMac: Boolean(status.mute_mac_active),
        };
        if (status.hostname) patch.hostName = status.hostname;
        this.store.setState(patch);
      }
      this.onStatusUpdate?.(status);
      return status;
    } catch {
      return null;
    }
  }

  startStatusPolling() {
    this.stopStatusPolling();
    if (this._isHidden() || this.store?.getState().connState !== "online") return;
    this.statusTimer = setInterval(() => {
      if (this._isHidden() || this.store?.getState().connState !== "online") return;
      this.pollStatusOnce();
    }, this.pollIntervalMs);
  }

  stopStatusPolling() {
    if (this.statusTimer) {
      clearInterval(this.statusTimer);
      this.statusTimer = null;
    }
  }

  disconnect() {
    this._stopped = true;
    this._clearReconnectTimer();
    this.stopStatusPolling();
    this._closeSocketRaw();
    this.onReleaseAll?.();
    this.store?.setState({ connState: "disconnected" });
  }

  _handleVisibilityChange() {
    if (this._isHidden()) {
      this.onReleaseAll?.();
      this.stopStatusPolling();
      return;
    }
    if (this.store?.getState().connState === "online") {
      this.startStatusPolling();
      this.pollStatusOnce();
    } else if (!this._stopped && this._getToken() && !this.wsAuthed) {
      this.reconnectDelay = 500;
      this.connectWS();
    }
  }

  _handleOnline() {
    if (!this._stopped && this._getToken() && !this.wsAuthed) {
      this.reconnectDelay = 500;
      this.connectWS();
    }
  }

  _handleOffline() {
    this.stopStatusPolling();
    if (!this._stopped && this.store?.getState().connState === "online") {
      this.store.setState({ connState: "reconnecting" });
    }
  }

  destroy() {
    this.disconnect();
    if (typeof document !== "undefined" && document.removeEventListener) {
      document.removeEventListener("visibilitychange", this._onVisibilityChange);
    }
    if (typeof window !== "undefined" && window.removeEventListener) {
      window.removeEventListener("online", this._onOnline);
      window.removeEventListener("offline", this._onOffline);
    }
  }
}

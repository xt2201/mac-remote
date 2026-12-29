import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Lock,
  LockOpen,
  MonitorOff,
  Moon,
  Palette,
  Sun,
  Touchpad,
  Workflow,
} from "lucide-react";
import type { GestureFingerPref, ThemePref, TrackpadProfile } from "../../core/protocol";
import {
  buildSparklinePath,
  computeBatteryNeedlePct,
  computeLatencyNeedlePct,
} from "../../core/telemetry";
import { useI18n, type LocalePref } from "../../i18n";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState, useAvailability } from "../../state/AppContext";
import { cn } from "../ui/cn";
import { Sheet } from "../ui/Sheet";
import { SwitchRow } from "../ui/Switch";
import { SensitivityRuler, StatVernierRuler } from "../ui/TickRuler";

const LOCALE_LABELS: Record<LocalePref, string> = {
  auto: "Hệ thống",
  vi: "Tiếng Việt",
  en: "English",
};

function formatHostName(raw: string): string {
  return raw.trim().replace(/\.local$/i, "") || "MacRemote";
}

export function MacSheet() {
  const state = useAppState();
  const avail = useAvailability();
  const dispatch = useAppDispatch();
  const { conn, metrics, submitPowerAction } = useServices();
  const { t } = useI18n();

  const themeLabels: Record<ThemePref, string> = {
    system: t("system"),
    dark: t("dark"),
    light: t("light"),
  };

  const online = state.connState === "online";
  const connecting = state.connState === "connecting" || state.connState === "reconnecting";
  const cleanHost = formatHostName(state.hostName);
  const rtt = state.rttMs ?? metrics.moveRttMs;
  const effectiveRtt = rtt > 0 ? rtt : null;

  const spark = buildSparklinePath(state.rttHistory, 320, 42);
  const pathLabel =
    state.streamState === "webrtc"
      ? "Độ ổn định WebRTC"
      : state.streamState === "jpeg"
        ? "Độ ổn định tương thích"
        : "Độ ổn định kết nối";

  const statusPill =
    !online
      ? "Chờ kết nối"
      : effectiveRtt === null
        ? "Đang đo…"
        : effectiveRtt < 60
          ? "Rất mượt"
          : effectiveRtt < 150
            ? "Ổn định"
            : "Trễ cao";

  const battPct =
    state.battery?.percent !== null && state.battery?.percent !== undefined
      ? `${state.battery.percent}%`
      : "—";
  const battSub =
    state.battery?.percent === null || state.battery?.percent === undefined
      ? "Chưa có dữ liệu"
      : state.battery.charging
        ? "Đang sạc"
        : "Đang dùng pin";

  const latencySub =
    state.streamState === "webrtc"
      ? "WebRTC"
      : state.streamState === "jpeg"
        ? "Chế độ tương thích"
        : online
          ? "Đã kết nối"
          : "Chưa đo";

  const s = state.statusData;
  const profile = state.trackpadProfile;
  const battKv =
    s?.battery?.percent !== null && s?.battery?.percent !== undefined
      ? `${s.battery.percent}%${s.battery.charging ? " ⚡" : ""}`
      : "—";
  const scUrlPower = typeof location !== "undefined" ? `${location.origin}/api/action/power` : "";
  const kvRows: ReadonlyArray<[string, string]> = s
    ? [
        ["Phiên bản", `v${s.version ?? "?"} (giao thức ${s.protocol ?? 1})`],
        ["Pin", battKv],
        ["Quyền Trợ năng", s.accessibility_granted ? "Đã cấp" : "Thiếu"],
        ["Quyền Ghi màn hình", s.screen_recording_granted ? "Đã cấp" : "Thiếu"],
        ["Máy đang xem", String(s.streaming_clients ?? 0)],
        ["Cuộn tự nhiên", profile ? (profile.natural_scroll ? "Bật" : "Tắt") : "—"],
        ["Kéo 3 ngón", profile ? (profile.three_finger_drag ? "Bật" : "Tắt") : "—"],
        ["Vuốt đổi màn", profile ? `${profile.gesture_finger_count ?? 3} ngón` : "—"],
      ]
    : [];

  const copyShortcutSnippet = async (kind: "lock" | "keep_awake" | "status") => {
    const tok = state.token;
    const text =
      kind === "lock"
        ? `POST ${scUrlPower}\nAuthorization: Bearer ${tok}\nBody JSON: {"action":"lock"}`
        : kind === "keep_awake"
          ? `POST ${scUrlPower}\nAuthorization: Bearer ${tok}\nBody JSON: {"action":"keep_awake_on"}`
          : `GET ${location.origin}/api/status\nAuthorization: Bearer ${tok}`;
    try {
      await navigator.clipboard.writeText(text);
      dispatch({ type: "SHOW_HUD", text: "Đã sao chép" });
    } catch (err) {
      console.warn("[clipboard] Copy blocked:", (err as Error)?.name ?? "unknown");
      dispatch({ type: "SHOW_HUD", text: "Trình duyệt chặn sao chép", isError: true });
    }
  };

  const syncTrackpadFromMac = async () => {
    try {
      const nextProfile = await conn.apiFetch<TrackpadProfile>("/api/trackpad-profile/refresh", {
        method: "POST",
      });
      dispatch({
        type: "PATCH",
        patch: {
          trackpadProfile: nextProfile,
          naturalScroll: Boolean(nextProfile.natural_scroll),
        },
      });
      dispatch({ type: "SHOW_HUD", text: "Đã đồng bộ Trackpad" });
    } catch (err) {
      dispatch({
        type: "SHOW_HUD",
        text: (err as Error)?.message || "Lỗi đồng bộ Trackpad",
        isError: true,
      });
    }
  };

  const setPage = (page: typeof state.macSubpage) =>
    dispatch({ type: "PATCH", patch: { macSubpage: page } });

  return (
    <Sheet
      id="sheet-mac"
      open={state.activeSheet === "mac"}
      title={cleanHost}
      titleId="sheet-mac-title"
      initialDetent="full"
      lockFullOnSwipeDown
      luminousWash
      onClose={() => dispatch({ type: "CLOSE_SHEETS" })}
      headerExtra={
        <div className="sheet-host-status">
          <span
            id="mac-sheet-dot"
            className={cn("status-dot", online && "online", connecting && "connecting")}
            aria-hidden="true"
          />
          <span id="mac-sheet-status">{avail.connLabel}</span>
        </div>
      }
    >
      <div
        id="mac-page-main"
        className={cn(
          "ui-drawer-body",
          state.macSubpage === "main" ? "sheet-subpage-enter" : "hidden",
        )}
      >
        <section
          id="mac-telemetry-wave"
          className="ui-telemetry-wave"
          aria-label="Đồ thị độ trễ kết nối"
        >
          <div className="ui-telemetry-head">
            <span id="telemetry-path-label" className="ui-telemetry-title">
              {pathLabel}
            </span>
            <span id="telemetry-status-pill" className="ui-telemetry-meta">
              {statusPill}
            </span>
          </div>
          <svg
            id="telemetry-sparkline"
            className="ui-telemetry-svg"
            viewBox="0 0 320 42"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path id="telemetry-area" className="ui-telemetry-area" d={spark.areaPath} />
            <path id="telemetry-line" className="ui-telemetry-line" d={spark.linePath} />
            <g id="telemetry-nodes">
              {spark.highlights.map((pt, i) => (
                <g key={i}>
                  <circle className="ui-telemetry-node-halo" cx={pt.x} cy={pt.y} r="6" />
                  <circle className="ui-telemetry-node-core" cx={pt.x} cy={pt.y} r="2.75" />
                </g>
              ))}
            </g>
          </svg>
        </section>

        <div className="ui-stat-grid">
          <div className="ui-stat-tile light">
            <span className="ui-stat-label">Pin</span>
            <div>
              <div id="stat-battery-val" className="ui-stat-value">
                {battPct}
              </div>
              <div id="stat-battery-sub" className="ui-stat-sub">
                {battSub}
              </div>
              <StatVernierRuler
                id="stat-battery-ruler"
                pct={computeBatteryNeedlePct(state.battery?.percent)}
              />
            </div>
          </div>
          <div className="ui-stat-tile dark">
            <span className="ui-stat-label">Độ trễ</span>
            <div>
              <div id="stat-latency-val" className="ui-stat-value">
                {effectiveRtt !== null ? `${effectiveRtt} ms` : "—"}
              </div>
              <div id="stat-latency-sub" className="ui-stat-sub">
                {latencySub}
              </div>
              <StatVernierRuler
                id="stat-latency-ruler"
                pct={computeLatencyNeedlePct(effectiveRtt)}
              />
            </div>
          </div>
        </div>

        <button
          className="ui-btn primary lg pill block"
          type="button"
          data-power="lock"
          disabled={!avail.canControl}
          onClick={() => void submitPowerAction("lock", "Khoá màn hình")}
        >
          <Lock size={18} strokeWidth={1.55} aria-hidden="true" />
          <span>Khoá màn hình</span>
        </button>

        <button
          id="btn-unlock-open"
          className={cn(
            "ui-btn secondary lg pill block",
            !(state.unlockEnabled && state.screenLocked) && "hidden",
          )}
          type="button"
          onClick={() => dispatch({ type: "OPEN_MODAL", modal: "unlock" })}
        >
          <LockOpen size={18} strokeWidth={1.55} aria-hidden="true" />
          <span>Mở khoá Mac (Face ID Keychain)</span>
        </button>

        <section className="sheet-section">
          <h3 className="sheet-section-title">Nguồn</h3>
          <div className="ui-list">
            <SwitchRow
              id="switch-keep-awake"
              label="Giữ máy thức"
              checked={state.keepAwake}
              disabled={!avail.canControl}
              icon={<Sun size={18} strokeWidth={1.55} aria-hidden="true" />}
              onChange={(checked) =>
                void submitPowerAction(checked ? "keep_awake_on" : "keep_awake_off")
              }
            />
            <button
              className="ui-list-row"
              type="button"
              data-power="display_sleep"
              disabled={!avail.canControl}
              onClick={() => void submitPowerAction("display_sleep", "Tắt màn hình")}
            >
              <span className="ui-list-row-lead">
                <span className="ui-row-icon">
                  <MonitorOff size={18} strokeWidth={1.55} aria-hidden="true" />
                </span>
                <span className="ui-list-row-label">Tắt màn hình</span>
              </span>
              <span className="ui-list-row-value">
                <span>Chạy ngay</span>
              </span>
            </button>
            <button
              id="btn-mac-sleep"
              className="ui-list-row destructive"
              type="button"
              disabled={!avail.canControl}
              onClick={() => dispatch({ type: "OPEN_MODAL", modal: "confirm-sleep" })}
            >
              <span className="ui-list-row-lead">
                <span className="ui-row-icon">
                  <Moon size={18} strokeWidth={1.55} aria-hidden="true" />
                </span>
                <span className="ui-list-row-label">Cho Mac ngủ</span>
              </span>
              <span className="ui-list-row-value">
                <span>Xác nhận</span>
              </span>
            </button>
          </div>
        </section>

        <section className="sheet-section">
          <h3 className="sheet-section-title">Cài đặt</h3>
          <div className="ui-list">
            <button
              className="ui-list-row"
              type="button"
              data-mac-subpage="trackpad"
              onClick={() => setPage("trackpad")}
            >
              <span className="ui-list-row-lead">
                <span className="ui-row-icon">
                  <Touchpad size={18} strokeWidth={1.55} aria-hidden="true" />
                </span>
                <span className="ui-list-row-label">Trackpad</span>
              </span>
              <span className="ui-list-row-value">
                <span id="val-sensitivity-summary">{state.sensitivity.toFixed(1)}x</span>
                <span className="ui-row-trail">
                  <ChevronRight size={15} strokeWidth={1.7} aria-hidden="true" />
                </span>
              </span>
            </button>
            <button
              className="ui-list-row"
              type="button"
              data-mac-subpage="theme"
              onClick={() => setPage("theme")}
            >
              <span className="ui-list-row-lead">
                <span className="ui-row-icon">
                  <Palette size={18} strokeWidth={1.55} aria-hidden="true" />
                </span>
                <span className="ui-list-row-label">{t("settingsTheme")} &amp; {t("settingsLanguage")}</span>
              </span>
              <span className="ui-list-row-value">
                <span id="val-theme-summary">{themeLabels[state.theme]}</span>
                <span className="ui-row-trail">
                  <ChevronRight size={15} strokeWidth={1.7} aria-hidden="true" />
                </span>
              </span>
            </button>
            <button
              className="ui-list-row"
              type="button"
              data-mac-subpage="automation"
              onClick={() => setPage("automation")}
            >
              <span className="ui-list-row-lead">
                <span className="ui-row-icon">
                  <Workflow size={18} strokeWidth={1.55} aria-hidden="true" />
                </span>
                <span className="ui-list-row-label">Tự động hoá</span>
              </span>
              <span className="ui-list-row-value">
                <span className="ui-row-trail">
                  <ChevronRight size={15} strokeWidth={1.7} aria-hidden="true" />
                </span>
              </span>
            </button>
            <button
              className="ui-list-row"
              type="button"
              data-mac-subpage="diagnostics"
              onClick={() => setPage("diagnostics")}
            >
              <span className="ui-list-row-lead">
                <span className="ui-row-icon">
                  <Activity size={18} strokeWidth={1.55} aria-hidden="true" />
                </span>
                <span className="ui-list-row-label">Chẩn đoán</span>
              </span>
              <span className="ui-list-row-value">
                <span className="ui-row-trail">
                  <ChevronRight size={15} strokeWidth={1.7} aria-hidden="true" />
                </span>
              </span>
            </button>
          </div>
        </section>
      </div>

      <div
        id="mac-page-trackpad"
        className={cn(
          "ui-drawer-body",
          state.macSubpage === "trackpad" ? "sheet-subpage-enter" : "hidden",
        )}
      >
        <div className="sheet-subpage-bar">
          <button
            className="sheet-back-btn"
            type="button"
            data-mac-subpage="main"
            onClick={() => setPage("main")}
          >
            <ChevronLeft size={18} strokeWidth={1.7} aria-hidden="true" />
            <span>Mac</span>
          </button>
        </div>
        <div className="form-row">
          <div className="sheet-section-head">
            <label htmlFor="range-sensitivity">Độ nhạy con trỏ</label>
            <span id="lbl-sensitivity" className="ui-tabular">
              {state.sensitivity.toFixed(1)}x
            </span>
          </div>
          <SensitivityRuler
            value={state.sensitivity}
            onChange={(val) => dispatch({ type: "PATCH", patch: { sensitivity: val } })}
          />
        </div>
        <div className="ui-list">
          <SwitchRow
            id="chk-natural-override"
            label="Cuộn tự nhiên"
            checked={state.naturalScroll}
            onChange={(checked) => dispatch({ type: "PATCH", patch: { naturalScroll: checked } })}
          />
          <SwitchRow
            id="chk-auto-keyboard"
            label="Tự mở bàn phím khi nhấn ô nhập"
            checked={state.autoKeyboard}
            onChange={(checked) => dispatch({ type: "PATCH", patch: { autoKeyboard: checked } })}
          />
          <SwitchRow
            id="chk-show-mouse-buttons"
            label="Hiện nút chuột rời (Trợ năng)"
            checked={state.showMouseButtons}
            onChange={(checked) =>
              dispatch({ type: "PATCH", patch: { showMouseButtons: checked } })
            }
          />
        </div>
        <div className="form-row">
          <label htmlFor="select-gesture-fingers">Số ngón vuốt Spaces / Tổng quan</label>
          <select
            id="select-gesture-fingers"
            className="ui-select"
            value={state.gestureFingers}
            onChange={(e) =>
              dispatch({
                type: "PATCH",
                patch: { gestureFingers: e.target.value as GestureFingerPref },
              })
            }
          >
            <option value="auto">Theo cài đặt Mac</option>
            <option value="3">3 ngón (dễ vuốt trên iPhone)</option>
            <option value="4">4 ngón (như Trackpad Mac)</option>
          </select>
        </div>
        <button
          id="btn-sync-trackpad"
          className="ui-btn secondary block"
          type="button"
          disabled={!avail.canControl}
          onClick={() => void syncTrackpadFromMac()}
        >
          Đồng bộ lại từ Mac
        </button>
      </div>

      <div
        id="mac-page-theme"
        className={cn(
          "ui-drawer-body",
          state.macSubpage === "theme" ? "sheet-subpage-enter" : "hidden",
        )}
      >
        <div className="sheet-subpage-bar">
          <button
            className="sheet-back-btn"
            type="button"
            data-mac-subpage="main"
            onClick={() => setPage("main")}
          >
            <ChevronLeft size={18} strokeWidth={1.7} aria-hidden="true" />
            <span>Mac</span>
          </button>
        </div>
        <div className="sheet-section">
          <h3 className="sheet-section-title">{t("settingsTheme")}</h3>
          <div className="ui-toggle-group" role="group" aria-label={t("settingsTheme")}>
            {(["system", "dark", "light"] as const).map((pref) => (
              <button
                key={pref}
                className={cn("ui-toggle-item", state.theme === pref && "active")}
                type="button"
                data-theme-pref={pref}
                aria-pressed={state.theme === pref}
                onClick={() => dispatch({ type: "PATCH", patch: { theme: pref } })}
              >
                {themeLabels[pref]}
              </button>
            ))}
          </div>
        </div>
        <div className="sheet-section">
          <h3 className="sheet-section-title">{t("settingsLanguage")}</h3>
          <div className="ui-toggle-group" role="group" aria-label={t("settingsLanguage")}>
            {(["auto", "vi", "en"] as const).map((pref) => (
              <button
                key={pref}
                className={cn("ui-toggle-item", state.locale === pref && "active")}
                type="button"
                data-locale-pref={pref}
                aria-pressed={state.locale === pref}
                onClick={() => dispatch({ type: "PATCH", patch: { locale: pref } })}
              >
                {pref === "auto" ? t("system") : LOCALE_LABELS[pref]}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div
        id="mac-page-automation"
        className={cn(
          "ui-drawer-body",
          state.macSubpage === "automation" ? "sheet-subpage-enter" : "hidden",
        )}
      >
        <div className="sheet-subpage-bar">
          <button
            className="sheet-back-btn"
            type="button"
            data-mac-subpage="main"
            onClick={() => setPage("main")}
          >
            <ChevronLeft size={18} strokeWidth={1.7} aria-hidden="true" />
            <span>Mac</span>
          </button>
        </div>
        <p className="hint-text">
          Sao chép đường dẫn và JSON để dán vào hành động <strong>Lấy nội dung URL</strong> (POST)
          trong Apple Shortcuts trên iPhone.
        </p>
        <div className="form-row">
          <label>Đường dẫn khoá Mac</label>
          <div id="sc-url-power" className="mono">
            {scUrlPower}
          </div>
        </div>
        <div className="form-row">
          <label>Tiêu đề xác thực</label>
          <div className="mono">Authorization: Bearer &lt;mã ghép nối&gt;</div>
        </div>
        <div className="chip-row-3">
          <button
            className="ui-chip"
            type="button"
            data-copy-shortcut="lock"
            disabled={!state.token}
            onClick={() => void copyShortcutSnippet("lock")}
          >
            Chép Khoá
          </button>
          <button
            className="ui-chip"
            type="button"
            data-copy-shortcut="keep_awake"
            disabled={!state.token}
            onClick={() => void copyShortcutSnippet("keep_awake")}
          >
            Giữ thức
          </button>
          <button
            className="ui-chip"
            type="button"
            data-copy-shortcut="status"
            disabled={!state.token}
            onClick={() => void copyShortcutSnippet("status")}
          >
            Trạng thái
          </button>
        </div>
        <div className="form-row">
          <label>Địa chỉ MAC Wake-on-LAN</label>
          <div id="wol-mac" className="mono">
            {s?.mac_address || "Không tìm thấy"}
          </div>
        </div>
      </div>

      <div
        id="mac-page-diagnostics"
        className={cn(
          "ui-drawer-body",
          state.macSubpage === "diagnostics" ? "sheet-subpage-enter" : "hidden",
        )}
      >
        <div className="sheet-subpage-bar">
          <button
            className="sheet-back-btn"
            type="button"
            data-mac-subpage="main"
            onClick={() => setPage("main")}
          >
            <ChevronLeft size={18} strokeWidth={1.7} aria-hidden="true" />
            <span>Mac</span>
          </button>
        </div>
        <div id="status-kv" className="kv-list">
          {kvRows.map(([k, v]) => (
            <div key={k} className="kv-item">
              <span className="kv-key">{k}</span>
              <span>{v}</span>
            </div>
          ))}
        </div>
        <div className="stack-actions">
          <button
            id="btn-pair-open"
            className="ui-btn primary block"
            type="button"
            onClick={() => dispatch({ type: "OPEN_MODAL", modal: "pair" })}
          >
            Ghép nối
          </button>
          <button
            id="btn-logout-token"
            className="ui-btn destructive-outline block"
            type="button"
            disabled={!state.token}
            onClick={() => dispatch({ type: "OPEN_MODAL", modal: "confirm-logout" })}
          >
            Xoá ghép nối trên máy này
          </button>
        </div>
      </div>
    </Sheet>
  );
}

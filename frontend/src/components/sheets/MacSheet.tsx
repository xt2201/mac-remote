import {
  Activity,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Lock,
  LockOpen,
  MonitorOff,
  Moon,
  Palette,
  SlidersHorizontal,
  Sun,
  Touchpad,
  Workflow,
} from "lucide-react";
import type { GestureFingerPref, ThemePref, TrackpadProfile, TransportPref } from "../../core/protocol";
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
  auto: "System",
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
  const highLatency = effectiveRtt !== null && effectiveRtt >= 300;
  const relayAlert = highLatency || (state.streamState === "jpeg" && state.transport !== "jpeg");
  const relayMessage = highLatency
    ? t("displayHighLatency", { rtt: effectiveRtt })
    : t("displayRelayJpeg");

  const spark = buildSparklinePath(state.rttHistory, 320, 42);
  const pathLabel =
    state.streamState === "webrtc"
      ? t("settingsPathWebrtc")
      : state.streamState === "jpeg"
        ? t("settingsPathCompat")
        : t("settingsPathDefault");

  const statusPill =
    !online
      ? t("settingsWaiting")
      : effectiveRtt === null
        ? t("settingsMeasuring")
        : effectiveRtt < 60
          ? t("settingsVerySmooth")
          : effectiveRtt < 150
            ? t("settingsStable")
            : t("settingsHighDelay");

  const battPct =
    state.battery?.percent !== null && state.battery?.percent !== undefined
      ? `${state.battery.percent}%`
      : "—";
  const battSub =
    state.battery?.percent === null || state.battery?.percent === undefined
      ? t("settingsNoData")
      : state.battery.charging
        ? t("settingsCharging")
        : t("settingsOnBattery");

  const latencySub =
    state.streamState === "webrtc"
      ? "WebRTC"
      : state.streamState === "jpeg"
        ? t("settingsCompatMode")
        : online
          ? t("settingsConnected")
          : t("settingsNotMeasured");

  const s = state.statusData;
  const profile = state.trackpadProfile;
  const battKv =
    s?.battery?.percent !== null && s?.battery?.percent !== undefined
      ? `${s.battery.percent}%${s.battery.charging ? " ⚡" : ""}`
      : "—";
  const scUrlPower = typeof location !== "undefined" ? `${location.origin}/api/action/power` : "";
  const kvRows: ReadonlyArray<[string, string]> = s
    ? [
        [
          t("diagVersion"),
          t("diagProtocolFormat", { version: s.version ?? "?", protocol: s.protocol ?? 1 }),
        ],
        [t("settingsBattery"), battKv],
        [t("diagPermAx"), s.accessibility_granted ? t("granted") : t("missing")],
        [t("diagPermSr"), s.screen_recording_granted ? t("granted") : t("missing")],
        [t("diagClients"), String(s.streaming_clients ?? 0)],
        [t("settingsNaturalScroll"), profile ? (profile.natural_scroll ? t("on") : t("off")) : "—"],
        [t("diagThreeFingerDrag"), profile ? (profile.three_finger_drag ? t("on") : t("off")) : "—"],
        [
          t("diagSwipeSpaces"),
          profile ? t("diagFingersCount", { count: profile.gesture_finger_count ?? 3 }) : "—",
        ],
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
      dispatch({ type: "SHOW_HUD", text: t("copied") });
    } catch (err) {
      console.warn("[clipboard] Copy blocked:", (err as Error)?.name ?? "unknown");
      dispatch({ type: "SHOW_HUD", text: t("copyBlocked"), isError: true });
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
      dispatch({ type: "SHOW_HUD", text: t("settingsSyncedTrackpad") });
    } catch (err) {
      dispatch({
        type: "SHOW_HUD",
        text: (err as Error)?.message || t("settingsSyncTrackpadError"),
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
          aria-label={t("settingsLatencyChartAria")}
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
            <span className="ui-stat-label">{t("settingsBattery")}</span>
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
            <span className="ui-stat-label">{t("settingsLatency")}</span>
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
          onClick={() => void submitPowerAction("lock", t("settingsLockMac"))}
        >
          <Lock size={18} strokeWidth={1.55} aria-hidden="true" />
          <span>{t("settingsLockMac")}</span>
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
          <span>{t("settingsUnlockMac")}</span>
        </button>

        <section className="sheet-section">
          <h3 className="sheet-section-title">{t("settingsPowerSection")}</h3>
          <div className="ui-list">
            <SwitchRow
              id="switch-keep-awake"
              label={t("settingsKeepAwake")}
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
              onClick={() => void submitPowerAction("display_sleep", t("settingsDisplaySleep"))}
            >
              <span className="ui-list-row-lead">
                <span className="ui-row-icon">
                  <MonitorOff size={18} strokeWidth={1.55} aria-hidden="true" />
                </span>
                <span className="ui-list-row-label">{t("settingsDisplaySleep")}</span>
              </span>
              <span className="ui-list-row-value">
                <span>{t("runNow")}</span>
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
                <span className="ui-list-row-label">{t("settingsSleepMac")}</span>
              </span>
              <span className="ui-list-row-value">
                <span>{t("confirm")}</span>
              </span>
            </button>
          </div>
        </section>

        <section className="sheet-section">
          <h3 className="sheet-section-title">{t("settingsSection")}</h3>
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
                <span className="ui-list-row-label">{t("settingsTrackpad")}</span>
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
                <span className="ui-list-row-label">
                  {t("settingsTheme")} &amp; {t("settingsLanguage")}
                </span>
              </span>
              <span className="ui-list-row-value">
                <span id="val-theme-summary">{themeLabels[state.theme]}</span>
                <span className="ui-row-trail">
                  <ChevronRight size={15} strokeWidth={1.7} aria-hidden="true" />
                </span>
              </span>
            </button>
            <button
              id="btn-mac-advanced"
              className="ui-list-row"
              type="button"
              data-mac-subpage="advanced"
              onClick={() => setPage("advanced")}
            >
              <span className="ui-list-row-lead">
                <span className="ui-row-icon">
                  <SlidersHorizontal size={18} strokeWidth={1.55} aria-hidden="true" />
                </span>
                <span className="ui-list-row-label">{t("settingsAdvancedRow")}</span>
              </span>
              <span className="ui-list-row-value">
                <span className="ui-row-trail">
                  <ChevronRight size={15} strokeWidth={1.7} aria-hidden="true" />
                </span>
              </span>
            </button>
          </div>
        </section>

        <section className="sheet-section">
          <h3 className="sheet-section-title">{t("settingsConnectionSection")}</h3>
          <div className="stack-actions">
            <button
              id="btn-pair-open"
              className="ui-btn primary block"
              type="button"
              onClick={() => dispatch({ type: "OPEN_MODAL", modal: "pair" })}
            >
              {t("settingsPair")}
            </button>
            <button
              id="btn-logout-token"
              className="ui-btn destructive-outline block"
              type="button"
              disabled={!state.token}
              onClick={() => dispatch({ type: "OPEN_MODAL", modal: "confirm-logout" })}
            >
              {t("settingsLogout")}
            </button>
          </div>
        </section>
      </div>

      <div
        id="mac-page-advanced"
        className={cn(
          "ui-drawer-body",
          state.macSubpage === "advanced" ? "sheet-subpage-enter" : "hidden",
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
            <span>{t("dockSettings")}</span>
          </button>
        </div>
        {relayAlert && (
          <div
            id="relay-latency-alert-advanced"
            className="relay-alert-card"
            data-relay-alert="advanced"
            role="status"
          >
            <div className="relay-alert-head">
              <AlertTriangle size={16} strokeWidth={1.7} aria-hidden="true" />
              <span>{relayMessage}</span>
            </div>
            {state.quality !== "low" && (
              <button
                id="btn-switch-low-quality-advanced"
                className="ui-btn secondary"
                type="button"
                data-switch-low-quality
                onClick={() => {
                  dispatch({ type: "PATCH", patch: { quality: "low" } });
                  dispatch({ type: "SHOW_HUD", text: t("displaySwitchedLow") });
                }}
              >
                {t("displaySwitchLow")}
              </button>
            )}
          </div>
        )}
        <div className="form-row">
          <label htmlFor="select-transport">{t("settingsTransport")}</label>
          <select
            id="select-transport"
            className="ui-select"
            aria-label={t("settingsTransport")}
            value={state.transport}
            onChange={(e) =>
              dispatch({ type: "PATCH", patch: { transport: e.target.value as TransportPref } })
            }
          >
            <option value="auto">{t("transportAuto")}</option>
            <option value="webrtc">{t("transportWebrtc")}</option>
            <option value="jpeg">{t("transportCompat")}</option>
          </select>
        </div>
        <div className="ui-list">
          <SwitchRow
            id="switch-stats"
            label={t("settingsStats")}
            checked={state.statsVisible}
            onChange={(checked) => dispatch({ type: "PATCH", patch: { statsVisible: checked } })}
          />
          <SwitchRow
            id="switch-cursor"
            label={t("settingsCursor")}
            checked={state.cursorVisible}
            onChange={(checked) => dispatch({ type: "PATCH", patch: { cursorVisible: checked } })}
          />
        </div>
        <div className="ui-list">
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
              <span className="ui-list-row-label">{t("settingsAutomation")}</span>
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
              <span className="ui-list-row-label">{t("settingsDiagnostics")}</span>
            </span>
            <span className="ui-list-row-value">
              <span className="ui-row-trail">
                <ChevronRight size={15} strokeWidth={1.7} aria-hidden="true" />
              </span>
            </span>
          </button>
        </div>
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
            <span>{t("dockSettings")}</span>
          </button>
        </div>
        <div className="form-row">
          <div className="sheet-section-head">
            <label htmlFor="range-sensitivity">{t("settingsSensitivity")}</label>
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
            label={t("settingsNaturalScroll")}
            checked={state.naturalScroll}
            onChange={(checked) => dispatch({ type: "PATCH", patch: { naturalScroll: checked } })}
          />
          <SwitchRow
            id="chk-auto-keyboard"
            label={t("settingsAutoKeyboard")}
            checked={state.autoKeyboard}
            onChange={(checked) => dispatch({ type: "PATCH", patch: { autoKeyboard: checked } })}
          />
          <SwitchRow
            id="chk-show-mouse-buttons"
            label={t("settingsShowMouseButtons")}
            checked={state.showMouseButtons}
            onChange={(checked) =>
              dispatch({ type: "PATCH", patch: { showMouseButtons: checked } })
            }
          />
        </div>
        <div className="form-row">
          <label htmlFor="select-gesture-fingers">{t("settingsGestureFingers")}</label>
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
            <option value="auto">{t("gestureFingersAuto")}</option>
            <option value="3">{t("gestureFingers3")}</option>
            <option value="4">{t("gestureFingers4")}</option>
          </select>
        </div>
        <button
          id="btn-sync-trackpad"
          className="ui-btn secondary block"
          type="button"
          disabled={!avail.canControl}
          onClick={() => void syncTrackpadFromMac()}
        >
          {t("settingsSyncTrackpad")}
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
            <span>{t("dockSettings")}</span>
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
            data-mac-subpage="advanced"
            onClick={() => setPage("advanced")}
          >
            <ChevronLeft size={18} strokeWidth={1.7} aria-hidden="true" />
            <span>{t("settingsAdvancedRow")}</span>
          </button>
        </div>
        <p className="hint-text">
          {t("autoHintLead")}
          <strong>{t("autoHintAction")}</strong>
          {t("autoHintTail")}
        </p>
        <div className="form-row">
          <label>{t("autoLockUrl")}</label>
          <div id="sc-url-power" className="mono">
            {scUrlPower}
          </div>
        </div>
        <div className="form-row">
          <label>{t("autoAuthHeader")}</label>
          <div className="mono">{t("autoAuthPlaceholder")}</div>
        </div>
        <div className="chip-row-3">
          <button
            className="ui-chip"
            type="button"
            data-copy-shortcut="lock"
            disabled={!state.token}
            onClick={() => void copyShortcutSnippet("lock")}
          >
            {t("autoCopyLock")}
          </button>
          <button
            className="ui-chip"
            type="button"
            data-copy-shortcut="keep_awake"
            disabled={!state.token}
            onClick={() => void copyShortcutSnippet("keep_awake")}
          >
            {t("autoCopyKeepAwake")}
          </button>
          <button
            className="ui-chip"
            type="button"
            data-copy-shortcut="status"
            disabled={!state.token}
            onClick={() => void copyShortcutSnippet("status")}
          >
            {t("autoCopyStatus")}
          </button>
        </div>
        <div className="form-row">
          <label>{t("autoWolMac")}</label>
          <div id="wol-mac" className="mono">
            {s?.mac_address || t("notFound")}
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
            data-mac-subpage="advanced"
            onClick={() => setPage("advanced")}
          >
            <ChevronLeft size={18} strokeWidth={1.7} aria-hidden="true" />
            <span>{t("settingsAdvancedRow")}</span>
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
      </div>
    </Sheet>
  );
}

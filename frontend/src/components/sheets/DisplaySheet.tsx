import {
  AlertTriangle,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  Leaf,
  Maximize2,
  Monitor,
  SlidersHorizontal,
  Sparkles,
  Type,
  Volume2,
  VolumeX,
  Waves,
  type LucideIcon,
} from "lucide-react";
import type { QualityPreset, TransportPref } from "../../core/protocol";
import { useI18n } from "../../i18n";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState, useAvailability } from "../../state/AppContext";
import { cn } from "../ui/cn";
import { Sheet } from "../ui/Sheet";
import { SwitchRow } from "../ui/Switch";

export interface DisplaySheetProps {
  onEnterFullscreen: () => void;
}

export function DisplaySheet({ onEnterFullscreen }: DisplaySheetProps) {
  const state = useAppState();
  const avail = useAvailability();
  const dispatch = useAppDispatch();
  const { stream, metrics, setMuteMac, setPrivacyDim } = useServices();
  const { t } = useI18n();

  const qualityOptions: ReadonlyArray<{ id: QualityPreset; label: string; Icon: LucideIcon }> = [
    { id: "auto", label: t("qualityAuto"), Icon: Sparkles },
    { id: "sharp", label: t("qualitySharp"), Icon: Type },
    { id: "smooth", label: t("qualitySmooth"), Icon: Waves },
    { id: "low", label: t("qualityLow"), Icon: Leaf },
  ];

  const features = state.statusData?.features ?? {};
  const selectedDisp =
    state.displays.find((d) => d.id === state.displayId) ?? state.displays[0] ?? null;
  const showAudio = Boolean(features.audio);
  const showKeepQuiet = Boolean(features.keep_quiet);
  const showPrivacyDim = Boolean(features.privacy_dim && (selectedDisp ? selectedDisp.can_dim !== false : true));
  const isDirect = state.screenTouchMode !== "trackpad";
  const streamActive = state.streamState !== "idle" && state.streamState !== "error";
  const effectiveRtt = state.rttMs ?? metrics.moveRttMs;
  const highLatency = effectiveRtt > 0 && effectiveRtt >= 300;
  const relayAlert = highLatency || (state.streamState === "jpeg" && state.transport !== "jpeg");
  const relayMessage = highLatency
    ? t("displayHighLatency", { rtt: effectiveRtt })
    : t("displayRelayJpeg");

  const renderRelayCard = (scope: "main" | "advanced") =>
    relayAlert ? (
      <div
        id={`relay-latency-alert-${scope}`}
        className="relay-alert-card"
        data-relay-alert={scope}
        role="status"
      >
        <div className="relay-alert-head">
          <AlertTriangle size={16} strokeWidth={1.7} aria-hidden="true" />
          <span>{relayMessage}</span>
        </div>
        {state.quality !== "low" && (
          <button
            id={`btn-switch-low-quality-${scope}`}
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
    ) : null;

  const setTouchMode = (asTrackpad: boolean) => {
    const mode = asTrackpad ? "trackpad" : "direct";
    dispatch({ type: "PATCH", patch: { screenTouchMode: mode } });
    dispatch({
      type: "SHOW_HUD",
      text: asTrackpad ? t("touchModeChangedTrackpad") : t("touchModeChangedDirect"),
    });
  };

  return (
    <Sheet
      id="sheet-display"
      open={state.activeSheet === "display"}
      title={t("displayTitle")}
      titleId="sheet-display-title"
      initialDetent="half"
      onClose={() => dispatch({ type: "CLOSE_SHEETS" })}
    >
      <div
        id="display-page-main"
        className={cn(
          "ui-drawer-body",
          state.displaySubpage === "main" ? "sheet-subpage-enter" : "hidden",
        )}
      >
        <section className="sheet-section">
          <h3 className="sheet-section-title">{t("displayQuality")}</h3>
          {renderRelayCard("main")}
          <div className="ui-quality-picker" role="group" aria-label={t("displayQuality")}>
            {qualityOptions.map(({ id, label, Icon }) => {
              const active = state.quality === id;
              return (
                <div key={id} className={cn("ui-quality-option", active && "active")} data-quality-opt={id}>
                  <button
                    className={cn("ui-quality-btn", active && "active")}
                    type="button"
                    data-quality={id}
                    aria-pressed={active}
                    aria-label={label}
                    onClick={() => dispatch({ type: "PATCH", patch: { quality: id } })}
                  >
                    <Icon size={20} strokeWidth={1.55} aria-hidden="true" />
                  </button>
                  <span className="ui-quality-label">{label}</span>
                </div>
              );
            })}
          </div>
        </section>

        <section className="sheet-section">
          <h3 className="sheet-section-title">{t("displayTouchMode")}</h3>
          <div className="ui-toggle-group" role="group" aria-label={t("displayTouchMode")}>
            <button
              id="btn-touch-direct"
              className={cn("ui-toggle-item", isDirect && "active")}
              type="button"
              data-touch-mode="direct"
              aria-pressed={isDirect}
              onClick={() => setTouchMode(false)}
            >
              {t("touchDirect")}
            </button>
            <button
              id="btn-touch-trackpad"
              className={cn("ui-toggle-item", !isDirect && "active")}
              type="button"
              data-touch-mode="trackpad"
              aria-pressed={!isDirect}
              onClick={() => setTouchMode(true)}
            >
              {t("touchTrackpad")}
            </button>
          </div>
        </section>

        <section className="sheet-section">
          <h3 className="sheet-section-title">{t("displayAudioSection")}</h3>
          <div className="ui-list">
            <SwitchRow
              id="switch-audio"
              label={t("displayAudio")}
              checked={Boolean(state.audioEnabled && !state.audioUnavailableReason && avail.canAudio)}
              disabled={state.streamState === "jpeg"}
              icon={<Volume2 size={18} strokeWidth={1.55} aria-hidden="true" />}
              className={cn(!showAudio && "hidden")}
              onChange={(checked) => {
                if (state.streamState === "jpeg") {
                  dispatch({
                    type: "SHOW_HUD",
                    text: t("displayAudioCompatWarn"),
                  });
                  return;
                }
                stream.setAudio(checked);
              }}
            />
            <SwitchRow
              id="switch-keep-quiet"
              rowId="row-keep-quiet"
              label={t("displayMuteMac")}
              checked={state.muteMac}
              icon={<VolumeX size={18} strokeWidth={1.55} aria-hidden="true" />}
              className={cn(!showKeepQuiet && "hidden")}
              onChange={(checked) => void setMuteMac(checked)}
            />
            <SwitchRow
              id="switch-privacy-dim"
              rowId="row-privacy-dim"
              label={t("displayPrivacyDim")}
              checked={state.privacyDim}
              icon={<EyeOff size={18} strokeWidth={1.55} aria-hidden="true" />}
              className={cn(!showPrivacyDim && "hidden")}
              onChange={(checked) => void setPrivacyDim(checked)}
            />
          </div>
          <p
            id="audio-hint"
            className={cn("hint-text warn-text", !state.audioUnavailableReason && "hidden")}
          >
            {state.audioUnavailableReason}
          </p>
        </section>

        <section className="sheet-section">
          <h3 className="sheet-section-title">{t("displayScreenSection")}</h3>
          <div className="ui-list">
            <div className="ui-list-row">
              <span className="ui-list-row-lead">
                <span className="ui-row-icon">
                  <Monitor size={18} strokeWidth={1.55} aria-hidden="true" />
                </span>
                <span className="ui-list-row-label">{t("displaySelect")}</span>
              </span>
              <select
                id="select-display"
                className="ui-select"
                aria-label={t("displayScreenSection")}
                style={{ width: "auto", maxWidth: "52%" }}
                disabled={state.displays.length === 0}
                value={state.displayId !== null ? String(state.displayId) : ""}
                onChange={(e) => {
                  const id = Number(e.target.value);
                  const found = state.displays.find((d) => d.id === id);
                  if (found) {
                    dispatch({ type: "PATCH", patch: { displayId: found.id } });
                    stream.setDisplayDimensions(found.width, found.height);
                  }
                }}
              >
                {state.displays.length === 0 ? (
                  <option value="">{state.token ? t("displayNoScreen") : t("displayNeedPair")}</option>
                ) : (
                  state.displays.map((d) => (
                    <option key={d.id} value={String(d.id)}>
                      {d.name} ({d.width}×{d.height})
                    </option>
                  ))
                )}
              </select>
            </div>
            <button
              id="btn-fullscreen-screen"
              className="ui-list-row"
              type="button"
              onClick={onEnterFullscreen}
            >
              <span className="ui-list-row-lead">
                <span className="ui-row-icon">
                  <Maximize2 size={18} strokeWidth={1.55} aria-hidden="true" />
                </span>
                <span className="ui-list-row-label">{t("displayFullscreen")}</span>
              </span>
              <span className="ui-list-row-value">
                <ArrowUpRight size={16} strokeWidth={1.6} aria-hidden="true" />
              </span>
            </button>
            <button
              id="btn-display-advanced"
              className="ui-list-row"
              type="button"
              data-display-subpage="advanced"
              onClick={() => dispatch({ type: "PATCH", patch: { displaySubpage: "advanced" } })}
            >
              <span className="ui-list-row-lead">
                <span className="ui-row-icon">
                  <SlidersHorizontal size={18} strokeWidth={1.55} aria-hidden="true" />
                </span>
                <span className="ui-list-row-label">{t("displayAdvanced")}</span>
              </span>
              <span className="ui-list-row-value">
                <span className="ui-row-trail">
                  <ChevronRight size={15} strokeWidth={1.7} aria-hidden="true" />
                </span>
              </span>
            </button>
          </div>
        </section>

        <button
          id="btn-stream-toggle"
          className={cn(
            "ui-btn lg block",
            streamActive ? "destructive-outline" : "primary",
          )}
          type="button"
          onClick={() => {
            if (stream.active) stream.stop();
            else void stream.start();
          }}
        >
          {streamActive ? t("displayStopStream") : t("displayStartStream")}
        </button>
      </div>

      <div
        id="display-page-advanced"
        className={cn(
          "ui-drawer-body",
          state.displaySubpage === "advanced" ? "sheet-subpage-enter" : "hidden",
        )}
      >
        <div className="sheet-subpage-bar">
          <button
            className="sheet-back-btn"
            type="button"
            data-display-subpage="main"
            onClick={() => dispatch({ type: "PATCH", patch: { displaySubpage: "main" } })}
          >
            <ChevronLeft size={18} strokeWidth={1.7} aria-hidden="true" />
            <span>{t("displayTitle")}</span>
          </button>
        </div>
        {renderRelayCard("advanced")}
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
      </div>
    </Sheet>
  );
}

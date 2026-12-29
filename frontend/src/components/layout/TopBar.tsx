import { Battery, BatteryCharging, EyeOff, Hand, VolumeX, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState, useAvailability } from "../../state/AppContext";
import { cn } from "../ui/cn";

function formatHostName(raw: string): string {
  const clean = raw.trim().replace(/\.local$/i, "");
  return clean || "MacRemote";
}

export function TopBar() {
  const state = useAppState();
  const avail = useAvailability();
  const dispatch = useAppDispatch();
  const { sendControl, setPrivacyDim, setMuteMac } = useServices();
  const { t } = useI18n();

  const online = state.connState === "online";
  const connecting = state.connState === "connecting" || state.connState === "reconnecting";
  const battPct = state.battery?.percent !== null && state.battery?.percent !== undefined
    ? `${state.battery.percent}%`
    : "";

  const activeChips = [
    state.dragging ? { key: "dragging" as const, label: t("chipDragging") } : null,
    state.privacyDim ? { key: "privacyDim" as const, label: t("chipPrivacyDim") } : null,
    state.muteMac ? { key: "muteMac" as const, label: t("chipMuteMac") } : null,
  ].filter((c): c is { key: "dragging" | "privacyDim" | "muteMac"; label: string } => c !== null);

  const handleReload = async () => {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    window.location.reload();
  };

  const handleClearState = (key: "dragging" | "privacyDim" | "muteMac") => {
    if (key === "dragging") {
      sendControl({ t: "up", btn: "left" });
      dispatch({ type: "PATCH", patch: { dragging: false } });
      dispatch({ type: "SHOW_HUD", text: t("mouseReleased") });
    } else if (key === "privacyDim") {
      void setPrivacyDim(false);
    } else {
      void setMuteMac(false);
    }
  };

  return (
    <>
      <header className="flex min-h-[44px] shrink-0 items-center justify-between gap-2 bg-background px-3 py-1 z-20 topbar">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            id="conn-dot"
            className={cn("status-dot", online && "online", connecting && "connecting")}
            aria-hidden="true"
          />
          <div className="flex min-w-0 flex-col leading-tight">
            <div
              id="host-name"
              className="truncate text-[0.9375rem] font-semibold tracking-tight text-foreground"
            >
              {formatHostName(state.hostName)}
            </div>
            <div
              id="host-meta"
              className={cn(
                "truncate text-[0.6875rem] text-muted-foreground",
                online && "hidden",
              )}
            >
              {avail.connLabel}
            </div>
          </div>
        </div>
        <span
          id="battery-badge"
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--surface-border-subtle)] bg-[var(--medallion-bg)] px-2.5 py-1 text-[0.6875rem] font-semibold tabular-nums text-muted-foreground whitespace-nowrap shadow-[inset_0_1px_0_var(--surface-rim)]",
            !battPct && "hidden",
          )}
          aria-label={t("macBatteryAria")}
        >
          {state.battery?.charging ? (
            <BatteryCharging size={15} strokeWidth={1.55} aria-hidden="true" />
          ) : (
            <Battery size={15} strokeWidth={1.55} aria-hidden="true" />
          )}
          {battPct && <span>{battPct}</span>}
        </span>
      </header>

      <div id="priority-slot" className="priority-slot flex shrink-0 flex-col gap-1 px-3 z-[19]">
        <div
          id="banner-reload"
          className={cn(
            "mb-1 flex min-h-[44px] items-center justify-between gap-2 rounded-lg border border-warning-border bg-warning-bg px-3 py-1 text-[0.8125rem] text-warning-text",
            !state.protocolMismatchBanner && "hidden",
          )}
          role="alert"
        >
          <span>{t("bannerOldVersion")}</span>
          <button id="btn-reload-app" className="ui-btn primary" type="button" onClick={() => void handleReload()}>
            {t("reload")}
          </button>
        </div>
        <div
          id="banner-offline"
          className={cn(
            "mb-1 flex min-h-[44px] items-center justify-between gap-2 rounded-lg border border-warning-border bg-warning-bg px-3 py-1 text-[0.8125rem] text-warning-text",
            (avail.canControl || !state.token || state.connState === "protocol_mismatch") && "hidden",
          )}
          role="status"
        >
          <span>{t("bannerOffline")}</span>
        </div>
      </div>

      <div
        id="active-state-chips"
        className={cn(
          "active-state-chips flex shrink-0 flex-nowrap gap-2 overflow-x-auto px-3 pb-1",
          activeChips.length === 0 && "hidden",
        )}
        aria-label={t("activeStatesAria")}
      >
        {activeChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-primary bg-primary px-3 text-[0.8125rem] font-semibold whitespace-nowrap text-primary-foreground"
            data-clear-state={chip.key}
            aria-label={t("chipTurnOffAria", { label: chip.label })}
            onClick={() => handleClearState(chip.key)}
          >
            {chip.key === "dragging" && <Hand size={16} strokeWidth={1.55} aria-hidden="true" />}
            {chip.key === "privacyDim" && <EyeOff size={16} strokeWidth={1.55} aria-hidden="true" />}
            {chip.key === "muteMac" && <VolumeX size={16} strokeWidth={1.55} aria-hidden="true" />}
            <span>{chip.label}</span>
            <X size={14} strokeWidth={1.55} aria-hidden="true" />
          </button>
        ))}
      </div>
    </>
  );
}

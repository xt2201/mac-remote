import { AlertTriangle } from "lucide-react";
import { useI18n } from "../../i18n";

export interface LatencyAlertCardProps {
  scope: "main" | "advanced";
  message: string;
  showSwitchLow: boolean;
  onSwitchLow: () => void;
}

export function LatencyAlertCard({
  scope,
  message,
  showSwitchLow,
  onSwitchLow,
}: LatencyAlertCardProps) {
  const { t } = useI18n();
  return (
    <div
      id={`relay-latency-alert-${scope}`}
      className="relay-alert-card"
      data-relay-alert={scope}
      role="status"
    >
      <div className="relay-alert-head">
        <AlertTriangle size={16} strokeWidth={1.7} aria-hidden="true" />
        <span>{message}</span>
      </div>
      {showSwitchLow && (
        <button
          id={`btn-switch-low-quality-${scope}`}
          className="ui-btn secondary"
          type="button"
          data-switch-low-quality
          onClick={onSwitchLow}
        >
          {t("displaySwitchLow")}
        </button>
      )}
    </div>
  );
}

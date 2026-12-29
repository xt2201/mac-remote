import type { CSSProperties } from "react";
import { useI18n } from "../../i18n";
import { cn } from "./cn";

const SENSITIVITY_TICKS = 26;
const STAT_TICKS = 29;

export interface SensitivityRulerProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
}

export function SensitivityRuler({
  value,
  min = 0.5,
  max = 3.0,
  step = 0.1,
  onChange,
}: SensitivityRulerProps) {
  const { t } = useI18n();
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  return (
    <div
      id="sensitivity-ruler"
      className="ui-tick-ruler"
      style={{ "--ruler-pct": `${pct}%` } as CSSProperties}
    >
      <div id="sensitivity-ticks" className="ui-tick-track">
        {Array.from({ length: SENSITIVITY_TICKS }, (_, idx) => {
          const passed = (idx / (SENSITIVITY_TICKS - 1)) * 100 <= pct;
          return (
            <span key={idx} className={cn("ui-tick", idx % 5 === 0 && "major", passed && "passed")} />
          );
        })}
      </div>
      <div className="ui-tick-needle" />
      <input
        id="range-sensitivity"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={t("settingsSensitivity")}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

export interface StatVernierRulerProps {
  id: string;
  pct: number | null;
}

export function StatVernierRuler({ id, pct }: StatVernierRulerProps) {
  return (
    <div
      id={id}
      className="ui-stat-ruler"
      data-empty={pct === null ? "true" : "false"}
      style={pct !== null ? ({ "--needle-pct": `${pct}%` } as CSSProperties) : undefined}
      aria-hidden="true"
    >
      <div className="ui-stat-ticks">
        {Array.from({ length: STAT_TICKS }, (_, idx) => (
          <span key={idx} className={cn("ui-stat-tick", idx % 5 === 0 && "major")} />
        ))}
      </div>
      <span className="ui-stat-needle" />
    </div>
  );
}

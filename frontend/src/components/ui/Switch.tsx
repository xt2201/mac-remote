import type { ReactNode } from "react";
import { cn } from "./cn";

export interface SwitchRowProps {
  id: string;
  rowId?: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  className?: string;
  onChange: (checked: boolean) => void;
}

export function SwitchRow({ id, rowId, label, checked, disabled, icon, className, onChange }: SwitchRowProps) {
  return (
    <label id={rowId} className={cn("ui-list-row", className)} htmlFor={id}>
      <span className="ui-list-row-lead">
        {icon && <span className="ui-row-icon">{icon}</span>}
        <span className="ui-list-row-label">{label}</span>
      </span>
      <input
        id={id}
        className="ui-switch"
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

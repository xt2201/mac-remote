import { useState, type RefObject } from "react";
import { useI18n } from "../../i18n";
import { cn } from "./cn";

export interface OtpInputProps {
  id: string;
  value: string;
  disabled?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  onChange: (digits: string) => void;
}

export function OtpInput({ id, value, disabled = false, inputRef, onChange }: OtpInputProps) {
  const [focused, setFocused] = useState(false);
  const { t } = useI18n();
  const digits = value.replace(/\D/g, "").slice(0, 6);

  return (
    <div id="otp-wrap" className={cn("ui-otp-wrap", disabled && "opacity-60")}>
      {Array.from({ length: 6 }, (_, i) => {
        const filled = i < digits.length;
        const active = !disabled && focused && i === Math.min(digits.length, 5);
        return (
          <div key={i} className={cn("ui-otp-cell", filled && "filled", active && "active")}>
            {filled ? "•" : ""}
          </div>
        );
      })}
      <input
        id={id}
        ref={inputRef}
        className="ui-otp-native"
        type="password"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={6}
        autoComplete="one-time-code"
        aria-label={t("otpAria")}
        disabled={disabled}
        value={digits}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          if (disabled) return;
          onChange(e.target.value.replace(/\D/g, "").slice(0, 6));
        }}
      />
    </div>
  );
}

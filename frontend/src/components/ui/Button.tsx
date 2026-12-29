import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "./cn";

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "destructive"
  | "destructive-outline"
  | "icon"
  | "circle";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  pill?: boolean;
  block?: boolean;
  selected?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", pill = false, block = false, selected = false, className, type = "button", ...props },
  ref,
) {
  const baseClass =
    variant === "icon"
      ? "ui-icon-btn ghost"
      : variant === "circle"
        ? cn("ui-circle-btn", size === "sm" && "sm", size === "lg" && "lg", selected && "selected")
        : cn(
            "ui-btn",
            variant,
            size === "lg" && "lg",
            pill && "pill",
            block && "block",
          );

  return <button ref={ref} type={type} className={cn(baseClass, className)} {...props} />;
});

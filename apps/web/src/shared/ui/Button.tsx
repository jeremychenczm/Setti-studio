import type { ButtonHTMLAttributes } from "react";
import { cx } from "./cx";

type Variant = "primary" | "secondary" | "ghost" | "danger";

const variants: Record<Variant, string> = {
  primary: "bg-action text-on-action hover:bg-action-hover",
  secondary: "bg-surface text-ink border border-line hover:bg-canvas",
  ghost: "text-ink hover:bg-line/50",
  danger: "bg-surface text-danger border border-line hover:bg-danger-soft",
};

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" };

export function Button({ variant = "secondary", size = "md", className, type = "button", ...props }: Props) {
  return (
    <button
      type={type}
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-ui font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
        size === "sm" ? "h-8 px-3 text-[13px]" : "h-9 px-4",
        variants[variant],
        className,
      )}
      {...props}
    />
  );
}

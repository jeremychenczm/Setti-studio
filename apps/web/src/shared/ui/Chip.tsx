import type { ReactNode } from "react";
import { cx } from "./cx";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "brand";

/** Status chips are neutral with a colored dot; "brand" is for the rare highlight only. */
const dots: Record<Tone, string> = {
  neutral: "bg-muted",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  brand: "bg-brand",
};

export const Dot = ({ tone }: { tone: Tone }) => <span className={cx("h-2 w-2 shrink-0 rounded-[2px]", dots[tone])} />;

export function Chip({ tone = "neutral", dot = false, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) {
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-ui border border-line bg-surface px-2 text-[12px] font-medium text-ink">
      {dot && <Dot tone={tone} />}
      {children}
    </span>
  );
}

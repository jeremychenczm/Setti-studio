import { useRef, useState, type ReactNode } from "react";
import { cx } from "./cx";
import { useDismiss } from "./useDismiss";

/** A small panel under a trigger, closed by a click outside or Escape. `children` gets a close function. */
export function Popover({ trigger, label, align = "left", panelClassName = "w-72 p-4", disabled, children }: {
  trigger: ReactNode;
  label: string;
  align?: "left" | "right";
  panelClassName?: string;
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(root, open, setOpen);

  return (
    <div ref={root} className="relative inline-block">
      <button type="button" aria-label={label} aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)} className="rounded-ui disabled:opacity-60">
        {trigger}
      </button>
      {open && (
        <div role="dialog" aria-label={label} className={cx("absolute z-30 mt-1 rounded-ui border border-line bg-surface shadow-lg", panelClassName, align === "right" ? "right-0" : "left-0")}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

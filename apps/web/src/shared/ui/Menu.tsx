import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { cx } from "./cx";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  danger?: boolean;
}

/**
 * A dropdown of actions: by default the "..." menu used on every object; pass `trigger` to open it
 * from something else (the account menu, a project name).
 */
export function Menu({ items, label = "More actions", trigger, header, align = "right" }: {
  items: MenuItem[];
  label?: string;
  trigger?: ReactNode;
  header?: ReactNode;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={root} className={cx("relative", trigger ? "block" : "inline-block")}>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={trigger ? "w-full rounded-ui text-left hover:bg-line/40" : "rounded-ui p-1.5 text-muted hover:bg-line/50"}
      >
        {trigger ?? <MoreHorizontal size={18} />}
      </button>
      {open && (
        <div className={cx("absolute z-30 mt-1 min-w-48 rounded-ui border border-line bg-surface py-1 shadow-lg", align === "right" ? "right-0" : "left-0")}>
          {header && <div className="border-b border-line px-3 py-2 text-[12px] text-muted">{header}</div>}
          <ul role="menu">
            {items.map((item) => (
              <li key={item.label}>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    item.onSelect();
                  }}
                  className={cx("block w-full px-3 py-1.5 text-left hover:bg-canvas", item.danger && "text-danger")}
                >
                  {item.label}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

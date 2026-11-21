import { useEffect, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { cx } from "./cx";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  danger?: boolean;
}

/** The "..." menu used on every object. */
export function Menu({ items, label = "More actions" }: { items: MenuItem[]; label?: string }) {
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
    <div ref={root} className="relative inline-block">
      <button type="button" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)} className="rounded-ui p-1.5 text-muted hover:bg-line/50">
        <MoreHorizontal size={18} />
      </button>
      {open && (
        <ul role="menu" className="absolute right-0 z-30 mt-1 min-w-40 rounded-ui border border-line bg-surface py-1 shadow-lg">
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
      )}
    </div>
  );
}

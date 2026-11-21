import { cx } from "./cx";

/** A small segmented switch ("All / Archived"). */
export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (value: T) => void; items: Array<{ value: T; label: string }> }) {
  return (
    <div role="tablist" className="inline-flex rounded-ui border border-line bg-surface p-0.5">
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          role="tab"
          aria-selected={item.value === value}
          onClick={() => onChange(item.value)}
          className={cx("h-7 rounded-[6px] px-3 text-[13px]", item.value === value ? "bg-canvas font-medium text-ink" : "text-muted hover:text-ink")}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

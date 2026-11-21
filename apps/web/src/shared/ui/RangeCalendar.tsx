import type { CSSProperties } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DayPicker, type ChevronProps, type DateRange } from "react-day-picker";
import "react-day-picker/style.css";

/** Days as "YYYY-MM-DD", the way the API sends them; null when not picked. */
export interface DayRange {
  from: string | null;
  to: string | null;
}

// Calendar days, not instants: build and read them in local time so no timezone shifts a day.
const toDate = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!);
};
const toDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

// The library's look, mapped onto Setti's tokens: near-black selection, quiet range, rounded squares.
const look = {
  "--rdp-accent-color": "var(--action)",
  "--rdp-accent-background-color": "var(--line)",
  "--rdp-today-color": "var(--brand-ink)",
  "--rdp-day-height": "36px",
  "--rdp-day-width": "36px",
  "--rdp-day_button-height": "34px",
  "--rdp-day_button-width": "34px",
  "--rdp-day_button-border-radius": "6px",
  "--rdp-nav-height": "2.25rem",
  "--rdp-nav_button-height": "2rem",
  "--rdp-nav_button-width": "2rem",
  fontSize: "13px",
} as CSSProperties;

// The same thin chevrons as the rest of the app, instead of the library's solid ones.
const Chevron = ({ orientation }: ChevronProps) => (orientation === "left" ? <ChevronLeft size={16} /> : <ChevronRight size={16} />);

/**
 * A month calendar for a start and an end day. It replaces the browser's date input, whose
 * placeholder and calendar follow the browser's language; this one is always English.
 * The first click picks the start, the second the end (the same day makes a one-day range); a click
 * after a full range starts a new one. A start alone is fine. Always six weeks tall, so it doesn't jump.
 */
export function RangeCalendar({ from, to, onChange }: DayRange & { onChange: (range: DayRange) => void }) {
  const selected: DateRange | undefined = from ? { from: toDate(from), to: to ? toDate(to) : undefined } : undefined;
  return (
    <DayPicker
      mode="range"
      resetOnSelect
      fixedWeeks
      selected={selected}
      defaultMonth={selected?.from}
      onSelect={(range) => onChange({ from: range?.from ? toDay(range.from) : null, to: range?.to ? toDay(range.to) : null })}
      style={look}
      components={{ Chevron }}
      // The library makes the month title and picked days large and bold; keep them at the page's scale.
      styles={{ month_caption: { fontSize: "14px", fontWeight: 600, paddingLeft: "6px" } }}
      modifiersStyles={{ selected: { fontSize: "inherit", fontWeight: 500 } }}
    />
  );
}

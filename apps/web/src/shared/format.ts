const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "$1,234.50" in the project's currency, from integer cents. */
export const formatMoney = (cents: number, currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);

const quantity = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });
/** "2.5", "1,200" */
export const formatQuantity = (value: number) => quantity.format(value);

/** "30%", "12.5%" or "8.25%" from basis points. */
export const formatPercent = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
const STEPS: Array<[Intl.RelativeTimeFormatUnit, number]> = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];

/** "2 hours ago", "yesterday", "just now". */
export function relativeTime(iso: string, now = Date.now()) {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  for (const [unit, size] of STEPS) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

// Date-only values ("2026-11-03") are calendar days, so format them in UTC to avoid a timezone shift.
const day = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const dayYear = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const asDay = (value: string) => new Date(`${value}T00:00:00Z`);

/** "Nov 3 → Dec 18, 2026", "Dec 1, 2026 → Mar 15, 2027", "From Nov 3, 2026", "Until Jan 30, 2027", or null. */
export function dateRange(start: string | null, end: string | null) {
  if (start && end) return `${(start.slice(0, 4) === end.slice(0, 4) ? day : dayYear).format(asDay(start))} → ${dayYear.format(asDay(end))}`;
  if (start) return `From ${dayYear.format(asDay(start))}`;
  if (end) return `Until ${dayYear.format(asDay(end))}`;
  return null;
}

import { useEffect, useRef, useState } from "react";
import { CalendarDays } from "lucide-react";
import { Currency, type Project } from "@setti/contracts";
import { dateRange } from "../../shared/format";
import { Field, Input, Label, RangeCalendar, Select, Textarea, type DayRange } from "../../shared/ui";

type Details = Pick<Project, "name" | "clientName" | "scope" | "currency" | "defaultMarkupBps" | "taxRateBps">;

/** Name, client, scope and pricing defaults: the fields of both the new-project and the edit-details dialogs. */
export function DetailFields({ project }: { project?: Details }) {
  return (
    <>
      <Field label="Project name">
        <Input name="name" required maxLength={120} defaultValue={project?.name} autoFocus placeholder="Harbor Street apartment" />
      </Field>
      <Field label="Client">
        <Input name="clientName" maxLength={120} defaultValue={project?.clientName} placeholder="Emma Lewis" />
      </Field>
      <Field label="Scope" hint="What this project covers, in a sentence or two.">
        <Textarea name="scope" maxLength={500} defaultValue={project?.scope} placeholder="Living room and kitchen: furniture, lighting and new joinery." />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Currency" hint="Locked once items have prices.">
          <Select name="currency" defaultValue={project?.currency ?? "USD"}>
            {Currency.options.map((code) => <option key={code} value={code}>{code}</option>)}
          </Select>
        </Field>
        <Field label="Default markup (%)" hint="Applied when an item gets a cost but no price.">
          <Input name="defaultMarkup" type="number" min={0} max={1000} step={0.1} required defaultValue={(project?.defaultMarkupBps ?? 0) / 100} />
        </Field>
        <Field label="Sales tax (%)" hint="Added to items marked taxable.">
          <Input name="taxRate" type="number" min={0} max={50} step={0.01} required defaultValue={(project?.taxRateBps ?? 0) / 100} />
        </Field>
      </div>
    </>
  );
}

export const readDetails = (form: FormData): Details => ({
  name: String(form.get("name")),
  clientName: String(form.get("clientName")),
  scope: String(form.get("scope")),
  currency: Currency.parse(form.get("currency")),
  defaultMarkupBps: Math.round(Number(form.get("defaultMarkup")) * 100),
  taxRateBps: Math.round(Number(form.get("taxRate")) * 100),
});

/** Only the fields edited since the form opened, so a save never re-sends (and overwrites) the others. */
export function changedDetails(form: FormData, opened: Details): Partial<Details> {
  const entries = Object.entries(readDetails(form)) as Array<[keyof Details, string | number]>;
  return Object.fromEntries(entries.filter(([key, value]) => (typeof value === "string" ? value.trim() : value) !== opened[key]));
}

/** The new project's dates: a summary that opens a calendar below it. Hidden inputs carry the days to the form. */
export function DateFields() {
  const [range, setRange] = useState<DayRange>({ from: null, to: null });
  const [open, setOpen] = useState(false);
  const calendar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) calendar.current?.scrollIntoView({ block: "nearest" });
  }, [open]);

  return (
    <div>
      <Label>Dates</Label>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-9 w-full items-center gap-2 rounded-ui border border-line bg-surface px-3 text-left hover:bg-canvas"
      >
        <CalendarDays size={14} className="text-muted" />
        {dateRange(range.from, range.to) ?? <span className="text-muted">Add dates</span>}
      </button>
      {open && (
        <div ref={calendar} className="mt-2 flex justify-center">
          <RangeCalendar from={range.from} to={range.to} onChange={setRange} />
        </div>
      )}
      <input type="hidden" name="startsOn" value={range.from ?? ""} />
      <input type="hidden" name="endsOn" value={range.to ?? ""} />
    </div>
  );
}

export const readDates = (form: FormData) => ({
  startsOn: String(form.get("startsOn")) || null,
  endsOn: String(form.get("endsOn")) || null,
});

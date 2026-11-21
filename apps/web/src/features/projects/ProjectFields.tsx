import { useState } from "react";
import type { Project } from "@setti/contracts";
import { Field, Input, Textarea } from "../../shared/ui";

type Details = Pick<Project, "name" | "clientName" | "scope">;

/** Name, client and scope: the fields of both the new-project and the edit-details dialogs. */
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
    </>
  );
}

export const readDetails = (form: FormData): Details => ({
  name: String(form.get("name")),
  clientName: String(form.get("clientName")),
  scope: String(form.get("scope")),
});

/** Only the fields edited since the form opened, so a save never re-sends (and overwrites) the others. */
export function changedDetails(form: FormData, opened: Details): Partial<Details> {
  const entries = Object.entries(readDetails(form)) as Array<[keyof Details, string]>;
  return Object.fromEntries(entries.filter(([key, value]) => value.trim() !== opened[key]));
}

/** Start and end dates; the browser won't let the end come before the start. */
export function DateFields({ startsOn = null, endsOn = null }: { startsOn?: string | null; endsOn?: string | null }) {
  const [start, setStart] = useState(startsOn ?? "");
  const [end, setEnd] = useState(endsOn ?? "");
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="Start date">
        <Input type="date" name="startsOn" value={start} max={end || undefined} onChange={(event) => setStart(event.target.value)} />
      </Field>
      <Field label="End date">
        <Input type="date" name="endsOn" value={end} min={start || undefined} onChange={(event) => setEnd(event.target.value)} />
      </Field>
    </div>
  );
}

export const readDates = (form: FormData) => ({
  startsOn: String(form.get("startsOn")) || null,
  endsOn: String(form.get("endsOn")) || null,
});

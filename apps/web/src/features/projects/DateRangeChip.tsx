import { useState } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import type { Project } from "@setti/contracts";
import { dateRange } from "../../shared/format";
import { Button, Chip, Popover } from "../../shared/ui";
import { DateFields, readDates } from "./ProjectFields";

type Range = Pick<Project, "startsOn" | "endsOn">;
type Dated = Pick<Project, "startsOn" | "endsOn" | "version">;

/** The project's dates as a chip; saving the popover saves them right away. */
export function DateRangeChip({ project, disabled, onChange }: { project: Dated; disabled?: boolean; onChange: (changes: Dated) => void }) {
  return (
    <Popover
      label="Project dates"
      panelClassName="w-80 p-4"
      disabled={disabled}
      trigger={
        <Chip>
          <CalendarDays size={12} className="text-muted" />
          {dateRange(project.startsOn, project.endsOn) ?? "Add dates"}
          <ChevronDown size={12} className="text-muted" />
        </Chip>
      }
    >
      {(close) => (
        <DateForm
          project={project}
          onSave={(changes) => {
            close();
            if (changes) onChange(changes);
          }}
        />
      )}
    </Popover>
  );
}

/** Keeps the dates and version it opened with, so a refetch while it is open can't slip a newer version under old dates. */
function DateForm({ project, onSave }: { project: Dated; onSave: (changes: Dated | null) => void }) {
  const [opened] = useState(project);
  const save = (range: Range) =>
    onSave(range.startsOn === opened.startsOn && range.endsOn === opened.endsOn ? null : { ...range, version: opened.version });

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        save(readDates(new FormData(event.currentTarget)));
      }}
    >
      <DateFields startsOn={opened.startsOn} endsOn={opened.endsOn} />
      <div className="flex justify-between">
        <Button variant="ghost" size="sm" onClick={() => save({ startsOn: null, endsOn: null })}>Clear</Button>
        <Button type="submit" variant="primary" size="sm">Save</Button>
      </div>
    </form>
  );
}

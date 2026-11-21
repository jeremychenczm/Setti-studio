import { useState } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import type { Project } from "@setti/contracts";
import { dateRange } from "../../shared/format";
import { Button, Chip, Popover, RangeCalendar, type DayRange } from "../../shared/ui";

type Dated = Pick<Project, "startsOn" | "endsOn" | "version">;

/** The project's dates as a chip; saving the popover saves them right away. */
export function DateRangeChip({ project, disabled, onChange }: { project: Dated; disabled?: boolean; onChange: (changes: Dated) => void }) {
  return (
    <Popover
      label="Project dates"
      panelClassName="p-3"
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
  const [range, setRange] = useState<DayRange>({ from: opened.startsOn, to: opened.endsOn });
  const save = ({ from, to }: DayRange) =>
    onSave(from === opened.startsOn && to === opened.endsOn ? null : { startsOn: from, endsOn: to, version: opened.version });

  return (
    <div className="space-y-3">
      <RangeCalendar from={range.from} to={range.to} onChange={setRange} />
      <div className="flex justify-between">
        <Button variant="ghost" size="sm" onClick={() => save({ from: null, to: null })}>Clear</Button>
        <Button variant="primary" size="sm" onClick={() => save(range)}>Save</Button>
      </div>
    </div>
  );
}

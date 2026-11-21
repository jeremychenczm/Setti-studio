import { ChevronDown } from "lucide-react";
import type { ProjectStatus } from "@setti/contracts";
import { Chip, cx, Dot, Popover } from "../../shared/ui";
import { STATUS_ORDER, STATUSES } from "./status";

/** The project's status as a chip; picking another one saves it right away. */
export function StatusChip({ value, onChange, disabled }: { value: ProjectStatus; onChange: (status: ProjectStatus) => void; disabled?: boolean }) {
  const current = STATUSES[value];
  return (
    <Popover
      label="Project status"
      panelClassName="w-44 py-1"
      disabled={disabled}
      trigger={
        <Chip dot tone={current.tone}>
          {current.label}
          <ChevronDown size={12} className="text-muted" />
        </Chip>
      }
    >
      {(close) => (
        <ul>
          {STATUS_ORDER.map((status) => (
            <li key={status}>
              <button
                type="button"
                onClick={() => {
                  close();
                  if (status !== value) onChange(status);
                }}
                className={cx("flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-canvas", status === value && "font-medium")}
              >
                <Dot tone={STATUSES[status].tone} />
                {STATUSES[status].label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}

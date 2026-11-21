import type { ProjectStatus } from "@setti/contracts";
import type { Tone } from "../../shared/ui";

export const STATUSES: Record<ProjectStatus, { label: string; tone: Tone }> = {
  planned: { label: "Planned", tone: "neutral" },
  active: { label: "Active", tone: "info" },
  on_hold: { label: "On hold", tone: "warning" },
  completed: { label: "Completed", tone: "success" },
  cancelled: { label: "Cancelled", tone: "danger" },
};

export const STATUS_ORDER = Object.keys(STATUSES) as ProjectStatus[];

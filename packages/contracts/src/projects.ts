import { z } from "zod";
import { page, PageQuery, RecordVersion } from "./common.js";
import { Currency } from "./money.js";

export const ProjectStatus = z.enum(["planned", "active", "on_hold", "completed", "cancelled"]);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

export const Project = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Display only; the client's email lives with contacts (M3). */
  clientName: z.string(),
  scope: z.string(),
  status: ProjectStatus,
  startsOn: z.iso.date().nullable(),
  endsOn: z.iso.date().nullable(),
  currency: Currency,
  /** Basis points: 3000 is 30%. */
  defaultMarkupBps: z.number().int(),
  /** Sales tax added on top of taxable items, in basis points (825 is 8.25%; decision 40). */
  taxRateBps: z.number().int(),
  archivedAt: z.iso.datetime().nullable(),
  /** Send it back with every change; a stale one gets 409. */
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Project = z.infer<typeof Project>;

const fields = {
  name: z.string().trim().min(1).max(120),
  clientName: z.string().trim().max(120),
  scope: z.string().trim().max(500),
  status: ProjectStatus,
  startsOn: z.iso.date().nullable(),
  endsOn: z.iso.date().nullable(),
  currency: Currency,
  defaultMarkupBps: z.number().int().min(0).max(100_000),
  taxRateBps: z.number().int().min(0).max(5000),
};

const DATE_ORDER = "The end date can't be before the start date.";
const datesInOrder = (value: { startsOn?: string | null; endsOn?: string | null }) =>
  !value.startsOn || !value.endsOn || value.endsOn >= value.startsOn;

/** POST /api/projects */
export const CreateProject = z
  .object({
    name: fields.name,
    clientName: fields.clientName.default(""),
    scope: fields.scope.default(""),
    status: fields.status.default("planned"),
    startsOn: fields.startsOn.default(null),
    endsOn: fields.endsOn.default(null),
    currency: fields.currency.default("USD"),
    defaultMarkupBps: fields.defaultMarkupBps.default(0),
    taxRateBps: fields.taxRateBps.default(0),
  })
  .refine(datesInOrder, { message: DATE_ORDER, path: ["endsOn"] });
export type CreateProject = z.input<typeof CreateProject>;

/** PATCH /api/projects/:id — any subset of the fields, plus the version it was read at. */
export const UpdateProject = z
  .object({ ...fields, version: RecordVersion })
  .partial()
  .required({ version: true })
  .refine(datesInOrder, { message: DATE_ORDER, path: ["endsOn"] });
export type UpdateProject = z.input<typeof UpdateProject>;

/** GET /api/projects */
export const ListProjectsQuery = PageQuery.extend({
  archived: z.stringbool().default(false),
  search: z.string().trim().max(120).optional(),
  sort: z.enum(["updated", "name"]).default("updated"),
});
export type ListProjectsQuery = z.input<typeof ListProjectsQuery>;

export const ProjectPage = page(Project);
export type ProjectPage = z.infer<typeof ProjectPage>;

export const ProjectParams = z.object({ id: z.uuid() });

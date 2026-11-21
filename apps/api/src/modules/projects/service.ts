import { and, asc, count, desc, eq, ilike, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { z } from "zod";
import type { CreateProject, ListProjectsQuery, Project, ProjectPage, ProjectStatus, UpdateProject } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { conflict, notFound } from "../../shared/errors.js";
import { projects } from "./schema.js";

type Row = typeof projects.$inferSelect;

const toProject = (row: Row): Project => ({
  id: row.id,
  name: row.name,
  clientName: row.clientName,
  scope: row.scope,
  status: row.status as ProjectStatus,
  startsOn: row.startsOn,
  endsOn: row.endsOn,
  archivedAt: row.archivedAt?.toISOString() ?? null,
  version: row.version,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** Every query below is scoped to one studio through this condition. */
const inStudio = (studioId: string, id: string) => and(eq(projects.studioId, studioId), eq(projects.id, id));

/** Each change bumps the version and the edit time. */
const touched = { version: sql`${projects.version} + 1`, updatedAt: sql`now()` };

const PROJECT_NOT_FOUND = "Project not found.";

export async function listProjects(studioId: string, query: z.output<typeof ListProjectsQuery>): Promise<ProjectPage> {
  const search = query.search ? `%${query.search}%` : null;
  const where = and(
    eq(projects.studioId, studioId),
    query.archived ? isNotNull(projects.archivedAt) : isNull(projects.archivedAt),
    search ? or(ilike(projects.name, search), ilike(projects.clientName, search)) : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db.select().from(projects).where(where)
      // id breaks ties so offset paging never repeats or skips a row
      .orderBy(query.sort === "name" ? asc(projects.name) : desc(projects.updatedAt), asc(projects.id))
      .limit(query.limit).offset(query.offset),
    db.select({ value: count() }).from(projects).where(where),
  ]);
  return { items: rows.map(toProject), total: total?.value ?? 0 };
}

export async function getProject(studioId: string, id: string): Promise<Project> {
  const [row] = await db.select().from(projects).where(inStudio(studioId, id));
  if (!row) throw notFound(PROJECT_NOT_FOUND);
  return toProject(row);
}

export async function createProject(studioId: string, input: z.output<typeof CreateProject>): Promise<Project> {
  const [row] = await db.insert(projects).values({ studioId, ...input }).returning();
  return toProject(row!);
}

/** Apply the fields sent, only if nobody changed the project since `version`. */
export async function updateProject(studioId: string, id: string, { version, ...changes }: z.output<typeof UpdateProject>): Promise<Project> {
  const [row] = await db.update(projects).set({ ...changes, ...touched })
    .where(and(inStudio(studioId, id), eq(projects.version, version))).returning();
  if (row) return toProject(row);
  await getProject(studioId, id); // 404 when it isn't this studio's project
  throw conflict("This project changed since you opened it. Reload and try again.");
}

/** Archiving an archived project (or restoring an active one) changes nothing and returns it as it is. */
export async function setArchived(studioId: string, id: string, archived: boolean): Promise<Project> {
  const [row] = await db.update(projects).set({ archivedAt: archived ? sql`now()` : null, ...touched })
    .where(and(inStudio(studioId, id), archived ? isNull(projects.archivedAt) : isNotNull(projects.archivedAt))).returning();
  return row ? toProject(row) : getProject(studioId, id);
}

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../app.js";
import { ORIGIN, signUpWithStudio } from "../../../test/helpers.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

type Studio = Awaited<ReturnType<typeof signUpWithStudio>>;

const call = (as: Studio, method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { ...ORIGIN, cookie: as.cookie } });

async function newProject(as: Studio, fields: object = {}) {
  const response = await call(as, "POST", "/api/projects", { name: "Harbor Loft", clientName: "Ava Chen", ...fields });
  expect(response.statusCode).toBe(201);
  return response.json() as { id: string; version: number; startsOn: string | null };
}

describe("projects", () => {
  it("rejects a change that puts the end date before the stored start date, even when only the end date is sent", async () => {
    const studio = await signUpWithStudio(app);
    const project = await newProject(studio, { startsOn: "2026-12-01" });

    const response = await call(studio, "PATCH", `/api/projects/${project.id}`, { endsOn: "2026-11-01", version: project.version });
    expect(response.statusCode).toBe(400);
  });

  it("keeps one studio's projects out of another studio's reach on every endpoint", async () => {
    const owner = await signUpWithStudio(app);
    const other = await signUpWithStudio(app);
    const project = await newProject(owner, { name: "Owner only" });

    const list = (await call(other, "GET", "/api/projects?search=Owner%20only")).json();
    expect(list.items).toEqual([]);
    for (const [method, url, payload] of [
      ["GET", `/api/projects/${project.id}`],
      ["PATCH", `/api/projects/${project.id}`, { name: "Taken", version: project.version }],
      ["POST", `/api/projects/${project.id}/archive`],
      ["POST", `/api/projects/${project.id}/unarchive`],
    ] as const) {
      expect((await call(other, method, url, payload)).statusCode, `${method} ${url}`).toBe(404);
    }
  });

  it("moves an archived project out of the default list and back when restored", async () => {
    const studio = await signUpWithStudio(app);
    const project = await newProject(studio);
    const ids = async (archived: boolean) =>
      (await call(studio, "GET", `/api/projects?archived=${archived}`)).json().items.map((item: { id: string }) => item.id);

    await call(studio, "POST", `/api/projects/${project.id}/archive`);
    expect(await ids(false)).not.toContain(project.id);
    expect(await ids(true)).toContain(project.id);

    await call(studio, "POST", `/api/projects/${project.id}/unarchive`);
    expect(await ids(false)).toContain(project.id);
  });

  it("refuses a change made from a stale version", async () => {
    const studio = await signUpWithStudio(app);
    const project = await newProject(studio);

    expect((await call(studio, "PATCH", `/api/projects/${project.id}`, { status: "active", version: project.version })).statusCode).toBe(200);
    expect((await call(studio, "PATCH", `/api/projects/${project.id}`, { status: "on_hold", version: project.version })).statusCode).toBe(409);
    expect((await call(studio, "PATCH", `/api/projects/${project.id}`, { status: "on_hold", version: 2 ** 40 })).statusCode).toBe(400); // past the integer column, not a 500
  });
});

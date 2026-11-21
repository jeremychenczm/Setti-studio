import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../app.js";
import { ORIGIN, signUp, signUpWithStudio } from "../../../test/helpers.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

type Person = { cookie: string };
const call = (as: Person | null, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { ...ORIGIN, ...(as ? { cookie: as.cookie } : {}) } });

async function designerWithProject() {
  const designer = await signUpWithStudio(app);
  const project = (await call(designer, "POST", "/api/projects", { name: "Harbor Loft" })).json() as { id: string };
  return { designer, project };
}

async function invite(designer: Person, projectId: string, email = `client-${Date.now()}-${Math.random()}@example.com`) {
  const response = await call(designer, "POST", `/api/projects/${projectId}/invitations`, { name: "Ava Chen", email });
  expect(response.statusCode, response.body).toBe(201);
  const { id, url } = response.json() as { id: string; url: string };
  return { id, token: url.split("/").pop()!, email };
}

const portalProjects = async (as: Person) => (await call(as, "GET", "/api/portal/projects")).json() as Array<{ id: string }>;

describe("portal access", () => {
  it("lets the account that accepts an invitation in, once", async () => {
    const { designer, project } = await designerWithProject();
    const { token, email } = await invite(designer, project.id);

    expect((await call(null, "GET", `/api/invitations/${token}`)).json()).toMatchObject({ projectName: "Harbor Loft", email, usable: true });
    const client = await signUp(app);
    expect((await call(client, "POST", `/api/invitations/${token}/accept`)).statusCode).toBe(200);
    expect((await portalProjects(client)).map((p) => p.id)).toEqual([project.id]);

    // Single use: nobody else can take it, and it reads as used.
    const other = await signUp(app);
    expect((await call(other, "POST", `/api/invitations/${token}/accept`)).statusCode).toBe(409);
    expect(await portalProjects(other)).toEqual([]);
    expect((await call(null, "GET", `/api/invitations/${token}`)).json()).toMatchObject({ usable: false });
  });

  it("keeps the studio's own team from accepting, and the link still works afterwards", async () => {
    const { designer, project } = await designerWithProject();
    const { token } = await invite(designer, project.id);
    const accepted = await call(designer, "POST", `/api/invitations/${token}/accept`);
    expect([accepted.statusCode, accepted.json().error]).toEqual([403, "studio_member"]);

    const client = await signUp(app);
    expect((await call(client, "POST", `/api/invitations/${token}/accept`)).statusCode).toBe(200);
  });

  it("never lets someone in by email alone, and revoking shuts the door", async () => {
    const { designer, project } = await designerWithProject();
    const { id, token } = await invite(designer, project.id);

    // An account with any email but no token gets nothing; a revoked invitation can't be used.
    const stranger = await signUp(app);
    expect(await portalProjects(stranger)).toEqual([]);
    expect((await call(designer, "POST", `/api/projects/${project.id}/invitations/${id}/revoke`)).statusCode).toBe(204);
    expect((await call(stranger, "POST", `/api/invitations/${token}/accept`)).statusCode).toBe(409);

    // Access already granted can be revoked too.
    const second = await invite(designer, project.id);
    const client = await signUp(app);
    await call(client, "POST", `/api/invitations/${second.token}/accept`);
    const clients = (await call(designer, "GET", `/api/projects/${project.id}/clients`)).json() as Array<{ id: string; status: string }>;
    const access = clients.find((entry) => entry.status === "active")!;
    expect((await call(designer, "DELETE", `/api/projects/${project.id}/access/${access.id}`)).statusCode).toBe(204);
    expect(await portalProjects(client)).toEqual([]);
  });

  it("keeps clients out of studio routes and other studios out of the invitations", async () => {
    const { designer, project } = await designerWithProject();
    const { id, token } = await invite(designer, project.id);
    const client = await signUp(app);
    await call(client, "POST", `/api/invitations/${token}/accept`);

    expect((await call(client, "GET", "/api/projects")).statusCode).toBe(403);
    expect((await call(client, "GET", `/api/projects/${project.id}/items`)).statusCode).toBe(403);
    expect((await call(client, "GET", `/api/projects/${project.id}/clients`)).statusCode).toBe(403);

    const other = await signUpWithStudio(app);
    for (const response of await Promise.all([
      call(other, "GET", `/api/projects/${project.id}/clients`),
      call(other, "POST", `/api/projects/${project.id}/invitations`, { name: "X", email: "x@example.com" }),
      call(other, "POST", `/api/projects/${project.id}/invitations/${id}/revoke`),
    ])) expect(response.statusCode, response.body).toBe(404);
  });
});

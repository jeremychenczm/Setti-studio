import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Item, Version, VersionSummary } from "@setti/contracts";
import { buildApp } from "../../app.js";
import { ORIGIN, signUpWithStudio } from "../../../test/helpers.js";
import { canonicalJson, sha256 } from "./versions.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

type Studio = Awaited<ReturnType<typeof signUpWithStudio>>;
const call = (as: Studio, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { ...ORIGIN, cookie: as.cookie } });
async function ok<T>(response: Awaited<ReturnType<typeof call>>, status = 200): Promise<T> {
  expect(response.statusCode, response.body).toBe(status);
  return response.json() as T;
}

function upload(as: Studio, itemId: string, data: Buffer) {
  const boundary = `----setti${randomUUID()}`;
  const head = [`--${boundary}`, `Content-Disposition: form-data; name="file"; filename="photo"`, "Content-Type: image/png", "", ""].join("\r\n");
  return app.inject({
    method: "POST", url: `/api/items/${itemId}/images`,
    headers: { ...ORIGIN, cookie: as.cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(head), data, Buffer.from(`\r\n--${boundary}--\r\n`)]),
  });
}

async function projectWithItems(as: Studio) {
  const project = await ok<{ id: string }>(await call(as, "POST", "/api/projects", { name: "Harbor Loft", currency: "AUD" }), 201);
  const room = await ok<{ id: string }>(await call(as, "POST", `/api/projects/${project.id}/areas`, { name: "Living" }), 201);
  const sofa = await ok<Item>(await call(as, "POST", `/api/projects/${project.id}/items`, {
    type: "product", name: "Sofa", unitCost: 77777, unitPrice: 120000, placements: [{ areaId: room.id, quantity: 1 }],
    details: { brand: "Hay", sku: "SKU-SECRET-1", url: "https://secret-supplier.example/sofa", dimensions: "220 cm", finish: "" },
    specs: [{ label: "Seat height", value: "45 cm" }],
  }), 201);
  const work = await ok<Item>(await call(as, "POST", `/api/projects/${project.id}/items`, {
    type: "work", name: "Joinery", unitCost: 400000, unitPrice: 520000, details: { trade: "Joinery", contractor: "Secret Builders" },
  }), 201);
  await ok<Item>(await call(as, "POST", `/api/projects/${project.id}/items`, { type: "service", name: "Design fee", unitPrice: 300000 }), 201);
  return { project, sofa, work };
}

const send = async (as: Studio, projectId: string) => ok<VersionSummary>(await call(as, "POST", `/api/projects/${projectId}/versions`), 201);
const read = async (as: Studio, projectId: string, number: number) => ok<Version>(await call(as, "GET", `/api/projects/${projectId}/versions/${number}`));

describe("versions", () => {
  it("freezes only what the client may see, and its hash can be recomputed", async () => {
    const studio = await signUpWithStudio(app);
    const { project } = await projectWithItems(studio);
    const sent = await send(studio, project.id);
    const version = await read(studio, project.id, sent.number);

    const text = JSON.stringify(version.snapshot);
    for (const secret of ["77777", "400000", "SKU-SECRET-1", "secret-supplier", "Secret Builders", "markup", "profit", "unitCost"]) expect(text).not.toContain(secret);
    expect(version.snapshot).toMatchObject({ format: 1, projectName: "Harbor Loft", currency: "AUD", number: 1, total: 120000 + 520000 + 300000 });
    expect(version.snapshot.items[0]).toMatchObject({ name: "Sofa", details: { brand: "Hay", dimensions: "220 cm" }, rooms: [{ name: "Living", quantity: 1, amount: 120000 }] });
    expect(sha256(canonicalJson(version.snapshot))).toBe(version.snapshotHash);
  });

  it("won't send nothing, or items without a price", async () => {
    const studio = await signUpWithStudio(app);
    const project = await ok<{ id: string }>(await call(studio, "POST", "/api/projects", { name: "Empty" }), 201);
    expect((await call(studio, "POST", `/api/projects/${project.id}/versions`)).statusCode).toBe(400);
    await call(studio, "POST", `/api/projects/${project.id}/items`, { type: "product", name: "Unpriced lamp" });
    expect((await call(studio, "POST", `/api/projects/${project.id}/versions`)).statusCode).toBe(400);
  });

  it("stays exactly as sent after the items and their pictures change", async () => {
    const studio = await signUpWithStudio(app);
    const { project, sofa } = await projectWithItems(studio);
    const photo = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("the original sofa photo")]);
    const image = await ok<{ id: string; url: string }>(await upload(studio, sofa.id, photo), 201);
    const sent = await send(studio, project.id);
    const before = await read(studio, project.id, sent.number);

    await ok(await call(studio, "PATCH", `/api/items/${sofa.id}`, { name: "Renamed sofa", unitPrice: 1, version: sofa.version }));
    expect((await call(studio, "DELETE", image.url)).statusCode).toBe(204);

    const after = await read(studio, project.id, sent.number);
    expect(after.snapshot).toEqual(before.snapshot);
    expect(after.snapshotHash).toBe(before.snapshotHash);
    const picture = await call(studio, "GET", `/api/projects/${project.id}/versions/${sent.number}/images/${before.snapshot.items[0]!.images[0]!.position}`);
    expect([picture.statusCode, picture.rawPayload.equals(photo)]).toEqual([200, true]);
  });

  it("keeps one version waiting at a time, and lets the studio withdraw it", async () => {
    const studio = await signUpWithStudio(app);
    const { project } = await projectWithItems(studio);
    await send(studio, project.id);
    await send(studio, project.id);
    const list = await ok<VersionSummary[]>(await call(studio, "GET", `/api/projects/${project.id}/versions`));
    expect(list.map((version) => [version.number, version.status])).toEqual([[2, "pending"], [1, "withdrawn"]]);

    expect((await ok<VersionSummary>(await call(studio, "POST", `/api/projects/${project.id}/versions/2/withdraw`))).status).toBe("withdrawn");
    expect((await call(studio, "POST", `/api/projects/${project.id}/versions/2/withdraw`)).statusCode).toBe(409);
  });

  it("keeps other studios out", async () => {
    const a = await signUpWithStudio(app);
    const b = await signUpWithStudio(app);
    const { project } = await projectWithItems(a);
    await send(a, project.id);
    for (const response of await Promise.all([
      call(b, "POST", `/api/projects/${project.id}/versions`),
      call(b, "GET", `/api/projects/${project.id}/versions`),
      call(b, "GET", `/api/projects/${project.id}/versions/1`),
      call(b, "POST", `/api/projects/${project.id}/versions/1/withdraw`),
      call(b, "GET", `/api/projects/${project.id}/versions/1/images/0`),
    ])) expect(response.statusCode, response.body).toBe(404);
  });
});

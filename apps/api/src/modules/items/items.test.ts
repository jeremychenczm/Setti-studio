import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Item, ItemList } from "@setti/contracts";
import { buildApp } from "../../app.js";
import { ORIGIN, signUpWithStudio } from "../../../test/helpers.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

type Studio = Awaited<ReturnType<typeof signUpWithStudio>>;

const call = (as: Studio, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { ...ORIGIN, cookie: as.cookie } });

async function ok<T>(response: Awaited<ReturnType<typeof call>>, status = 200): Promise<T> {
  expect(response.statusCode, `${response.statusCode} ${response.body}`).toBe(status);
  return response.json() as T;
}

const newProject = async (as: Studio, fields: object = {}) =>
  ok<{ id: string; version: number; currency: string }>(await call(as, "POST", "/api/projects", { name: "Harbor Loft", ...fields }), 201);
const newRoom = async (as: Studio, projectId: string, name: string) =>
  ok<{ id: string }>(await call(as, "POST", `/api/projects/${projectId}/areas`, { name }), 201);
const newItem = async (as: Studio, projectId: string, body: object) =>
  ok<Item>(await call(as, "POST", `/api/projects/${projectId}/items`, body), 201);
const list = async (as: Studio, projectId: string) => ok<ItemList>(await call(as, "GET", `/api/projects/${projectId}/items`));

/** A one-file multipart body, as a browser's FormData would send it. */
function upload(as: Studio, itemId: string, contentType: string, data: Buffer) {
  const boundary = `----setti${randomUUID()}`;
  const head = [`--${boundary}`, `Content-Disposition: form-data; name="file"; filename="photo"`, `Content-Type: ${contentType}`, "", ""].join("\r\n");
  return app.inject({
    method: "POST", url: `/api/items/${itemId}/images`,
    headers: { ...ORIGIN, cookie: as.cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(head), data, Buffer.from(`\r\n--${boundary}--\r\n`)]),
  });
}

describe("items", () => {
  it("keeps one studio out of another's rooms and items", async () => {
    const a = await signUpWithStudio(app);
    const b = await signUpWithStudio(app);
    const project = await newProject(a);
    const room = await newRoom(a, project.id, "Kitchen");
    const item = await newItem(a, project.id, { type: "product", name: "Pendant", unitPrice: 50000, placements: [{ areaId: room.id, quantity: 2 }] });

    const asB = [
      call(b, "GET", `/api/projects/${project.id}/items`),
      call(b, "POST", `/api/projects/${project.id}/items`, { type: "service", name: "Sneaky fee" }),
      call(b, "GET", `/api/projects/${project.id}/areas`),
      call(b, "POST", `/api/projects/${project.id}/areas`, { name: "Attic" }),
      call(b, "PATCH", `/api/areas/${room.id}`, { name: "Renamed" }),
      call(b, "DELETE", `/api/areas/${room.id}`),
      call(b, "GET", `/api/items/${item.id}`),
      call(b, "PATCH", `/api/items/${item.id}`, { name: "Renamed", version: item.version }),
      call(b, "POST", `/api/items/${item.id}/remove`),
      call(b, "POST", `/api/items/${item.id}/restore`),
    ];
    for (const response of await Promise.all(asB)) expect(response.statusCode, response.body).toBe(404);

    // B can't hang its own item in A's room, and A can't use a room from another of its projects.
    const bProject = await newProject(b);
    const bItem = await newItem(b, bProject.id, { type: "product", name: "Chair" });
    expect((await call(b, "POST", `/api/projects/${bProject.id}/items`, { type: "product", name: "Chair", placements: [{ areaId: room.id, quantity: 1 }] })).statusCode).toBe(400);
    expect((await call(b, "PATCH", `/api/items/${bItem.id}`, { placements: [{ areaId: room.id, quantity: 1 }], version: bItem.version })).statusCode).toBe(400);
    const otherProject = await newProject(a, { name: "Other" });
    expect((await call(a, "POST", `/api/projects/${otherProject.id}/items`, { type: "product", name: "Lamp", placements: [{ areaId: room.id, quantity: 1 }] })).statusCode).toBe(400);

    expect((await ok<Item>(await call(a, "GET", `/api/items/${item.id}`))).name).toBe("Pendant");
  });

  it("refuses an edit made from a stale version", async () => {
    const studio = await signUpWithStudio(app);
    const project = await newProject(studio);
    const item = await newItem(studio, project.id, { type: "service", name: "Design fee", unitPrice: 500000 });
    await ok(await call(studio, "PATCH", `/api/items/${item.id}`, { name: "Concept design fee", version: item.version }));
    expect((await call(studio, "PATCH", `/api/items/${item.id}`, { unitPrice: 1, version: item.version })).statusCode).toBe(409);
    expect((await call(studio, "PATCH", `/api/items/${item.id}`, { unitPrice: 1, version: 2 ** 40 })).statusCode).toBe(400); // past the integer column, not a 500
  });

  it("prices and totals a mixed project the way the plan says (decision 21)", async () => {
    const studio = await signUpWithStudio(app);
    const project = await newProject(studio, { defaultMarkupBps: 3000 });
    const living = await newRoom(studio, project.id, "Living");
    const dining = await newRoom(studio, project.id, "Dining");
    const study = await newRoom(studio, project.id, "Study");

    // 3 rooms, 1 + 1 + 1 of a $100.00 chair: $300.00 split evenly; cost $70.00 each.
    const chairs = await newItem(studio, project.id, {
      type: "product", name: "Chair", unitCost: 7000, unitPrice: 10000,
      placements: [{ areaId: study.id, quantity: 1 }, { areaId: living.id, quantity: 1 }, { areaId: dining.id, quantity: 1 }],
    });
    // 2.5 m² of tiling at $33.33 cost and $50.01 price: line 125.025 → $125.03, cost 83.325 → $83.33.
    const tiling = await newItem(studio, project.id, { type: "work", name: "Tiling", unit: "m²", unitCost: 3333, unitPrice: 5001, placements: [{ areaId: null, quantity: 2.5 }] });
    const fee = await newItem(studio, project.id, { type: "service", name: "Design fee", unitPrice: 250000 });
    const allowance = await newItem(studio, project.id, { type: "allowance", name: "Lighting allowance", unitPrice: 300000 });
    // Cost only: the project's 30% default markup sets the price, $99.99 → $129.987 → $129.99.
    const rug = await newItem(studio, project.id, { type: "product", name: "Rug", unitCost: 9999 });
    // A price without a cost: in the client total, out of cost and profit.
    await newItem(studio, project.id, { type: "product", name: "Sconce", unitPrice: 4500 });
    // No price yet.
    await newItem(studio, project.id, { type: "product", name: "Sofa" });
    // Removed: out of every total.
    const removed = await newItem(studio, project.id, { type: "product", name: "Old lamp", unitCost: 1000, unitPrice: 2000 });
    await ok(await call(studio, "POST", `/api/items/${removed.id}/remove`));

    expect(chairs.lineTotal).toBe(30000);
    expect(chairs.placements.map((placement) => [placement.areaName, placement.amount])).toEqual([["Living", 10000], ["Dining", 10000], ["Study", 10000]]);
    expect([tiling.lineTotal, tiling.costTotal, tiling.profit, tiling.quantity]).toEqual([12503, 8333, 4170, 2.5]);
    expect([fee.profit, allowance.profit]).toEqual([250000, null]);
    expect([rug.unitPrice, rug.markupBps]).toEqual([12999, 3000]);

    const { summary } = await list(studio, project.id);
    expect(summary).toEqual({
      count: 7,
      unpriced: 1,
      withoutCost: 1,
      clientTotal: 30000 + 12503 + 250000 + 300000 + 12999 + 4500,
      costTotal: 21000 + 8333 + 9999,
      profit: (30000 - 21000) + (12503 - 8333) + 250000 + (12999 - 9999),
      // The project has no tax rate, so the total is the client total.
      tax: 0,
      total: 30000 + 12503 + 250000 + 300000 + 12999 + 4500,
    });

    // A tie: 1.5 + 0.5 of $10.01 is $20.02 → 1501.5 / 500.5; the leftover cent goes to the room listed first
    // (rooms in creation order, whatever order the request used), and every read agrees.
    const uneven = await newItem(studio, project.id, { type: "product", name: "Cushion", unitPrice: 1001, placements: [{ areaId: dining.id, quantity: 0.5 }, { areaId: living.id, quantity: 1.5 }] });
    expect(uneven.placements.map((placement) => [placement.areaName, placement.amount])).toEqual([["Living", 1502], ["Dining", 500]]);
    const reread = await ok<Item>(await call(studio, "GET", `/api/items/${uneven.id}`));
    expect(reread.placements).toEqual(uneven.placements);
  });

  it("adds the project's tax to taxable items and splits each total over its payment schedule (decisions 40, 41)", async () => {
    const studio = await signUpWithStudio(app);
    const project = await newProject(studio, { taxRateBps: 825 });
    const sofa = await newItem(studio, project.id, { type: "product", name: "Sofa", unitPrice: 100001 });
    const joinery = await newItem(studio, project.id, { type: "work", name: "Joinery", unitPrice: 100000 });
    const fee = await newItem(studio, project.id, { type: "service", name: "Design fee", unitPrice: 50000 });
    const budget = await newItem(studio, project.id, { type: "allowance", name: "Lighting budget", unitPrice: 30000, taxable: true });

    // 100001 × 8.25% = 8250.08 → 8250; fees aren't taxed unless asked; an allowance can be.
    expect([sofa, joinery, fee, budget].map((item) => [item.taxable, item.tax, item.total])).toEqual([[true, 8250, 108251], [true, 8250, 108250], [false, 0, 50000], [true, 2475, 32475]]);
    expect(sofa.payment).toEqual({ method: "hold", nodes: [{ key: "full", label: "Full payment", percentBps: 10000, amount: 108251 }] });
    // 30/40/30 of 108250 = 32475 / 43300 / 32475.
    expect(joinery.payment.nodes.map((node) => [node.key, node.amount])).toEqual([["deposit", 32475], ["progress", 43300], ["completion", 32475]]);
    // 33.33 / 33.33 / 33.34% of 108250 = 36079.725 / 36079.725 / 36090.55: the floors leave 2 cents, which go to the largest remainders.
    const uneven = [{ label: "One", percentBps: 3333 }, { label: "Two", percentBps: 3333 }, { label: "Three", percentBps: 3334 }];
    const unevenJoinery = await ok<Item>(await call(studio, "PATCH", `/api/items/${joinery.id}`, { paymentTerms: uneven, version: joinery.version }));
    expect(unevenJoinery.payment.nodes.map((node) => node.amount)).toEqual([36080, 36080, 36090]);
    joinery.version = unevenJoinery.version;
    expect(fee.payment.method).toBe("request");

    // Three equal parts of 100.00 + tax: the leftover cents land so the parts add up exactly.
    const thirds = [{ label: "One", percentBps: 3334 }, { label: "Two", percentBps: 3333 }, { label: "Three", percentBps: 3333 }];
    const split = await ok<Item>(await call(studio, "PATCH", `/api/items/${fee.id}`, { paymentTerms: thirds, version: fee.version }));
    expect(split.payment.nodes.reduce((sum, node) => sum + node.amount!, 0)).toBe(50000);
    expect(split.payment.nodes.every((node) => /^[a-z0-9-]{1,24}$/.test(node.key))).toBe(true);

    // A renamed part keeps its key, so payments can follow it; null goes back to the default.
    const renamed = split.payment.nodes.map((node, index) => ({ key: node.key, label: index === 0 ? "Kick-off" : node.label, percentBps: node.percentBps }));
    const after = await ok<Item>(await call(studio, "PATCH", `/api/items/${fee.id}`, { paymentTerms: renamed, version: split.version }));
    expect(after.payment.nodes[0]).toMatchObject({ key: split.payment.nodes[0]!.key, label: "Kick-off" });
    const reset = await ok<Item>(await call(studio, "PATCH", `/api/items/${fee.id}`, { paymentTerms: null, version: after.version }));
    expect(reset.payment.nodes.map((node) => node.key)).toEqual(["full"]);

    // Schedules must add up to 100%, keep their keys apart, and a product's can't change.
    const bad = (body: object, url = `/api/items/${fee.id}`) => call(studio, "PATCH", url, { ...body, version: reset.version });
    expect((await bad({ paymentTerms: [{ label: "Half", percentBps: 5000 }] })).statusCode).toBe(400);
    expect((await bad({ paymentTerms: [{ key: "a", label: "A", percentBps: 5000 }, { key: "a", label: "B", percentBps: 5000 }] })).statusCode).toBe(400);
    expect((await call(studio, "PATCH", `/api/items/${sofa.id}`, { paymentTerms: thirds, version: sofa.version })).statusCode).toBe(400);
    expect((await call(studio, "POST", `/api/projects/${project.id}/items`, { type: "product", name: "Lamp", paymentTerms: thirds })).statusCode).toBe(400);

    // Untaxing an item and changing the rate show in the totals.
    await ok<Item>(await call(studio, "PATCH", `/api/items/${joinery.id}`, { taxable: false, version: joinery.version }));
    await ok(await call(studio, "PATCH", `/api/projects/${project.id}`, { taxRateBps: 1000, version: project.version }));
    const { summary } = await list(studio, project.id);
    expect(summary).toMatchObject({ clientTotal: 280001, tax: 10000 + 3000, total: 280001 + 13000 }); // sofa 10000.1 → 10000, budget 3000
    expect((await call(studio, "PATCH", `/api/projects/${project.id}`, { taxRateBps: 5001, version: project.version + 1 })).statusCode).toBe(400);
  });

  it("locks the project's currency once any item, even a removed one, has a price", async () => {
    const studio = await signUpWithStudio(app);
    const project = await newProject(studio);
    const patchCurrency = async (currency: string) => {
      const current = await ok<{ version: number }>(await call(studio, "GET", `/api/projects/${project.id}`));
      return call(studio, "PATCH", `/api/projects/${project.id}`, { currency, version: current.version });
    };

    await newItem(studio, project.id, { type: "product", name: "Unpriced sofa" });
    expect((await patchCurrency("EUR")).statusCode).toBe(200); // no prices yet

    const priced = await newItem(studio, project.id, { type: "product", name: "Lamp", unitCost: 1000 });
    expect((await patchCurrency("GBP")).statusCode).toBe(409);
    expect((await patchCurrency("EUR")).statusCode).toBe(200); // the same currency again is fine

    await ok(await call(studio, "POST", `/api/items/${priced.id}/remove`));
    expect((await patchCurrency("GBP")).statusCode).toBe(409); // restoring it later would change its currency
  });

  it("keeps each item's type and its rules", async () => {
    const studio = await signUpWithStudio(app);
    const project = await newProject(studio);
    expect((await call(studio, "POST", `/api/projects/${project.id}/items`, { type: "service", name: "Fee", unitCost: 100 })).statusCode).toBe(400);
    expect((await call(studio, "POST", `/api/projects/${project.id}/items`, { type: "product", name: "Chair", unitPrice: -1 })).statusCode).toBe(400);
    expect((await call(studio, "POST", `/api/projects/${project.id}/items`, { type: "product", name: "Chair", details: { url: "javascript:alert(1)" } })).statusCode).toBe(400);

    const fee = await newItem(studio, project.id, { type: "service", name: "Fee", unitPrice: 100 });
    expect((await call(studio, "PATCH", `/api/items/${fee.id}`, { unitCost: 50, version: fee.version })).statusCode).toBe(400);
    expect((await call(studio, "PATCH", `/api/items/${fee.id}`, { type: "product", version: fee.version })).statusCode).toBe(400);
    const work = await newItem(studio, project.id, { type: "work", name: "Plumbing" });
    expect((await call(studio, "PATCH", `/api/items/${work.id}`, { details: { brand: "Kohler" }, version: work.version })).statusCode).toBe(400);
    expect((await ok<Item>(await call(studio, "PATCH", `/api/items/${work.id}`, { details: { trade: "Plumbing" }, version: work.version }))).details).toEqual({ trade: "Plumbing", contractor: "" });
  });

  it("won't delete a room that still holds items, removed ones included", async () => {
    const studio = await signUpWithStudio(app);
    const project = await newProject(studio);
    const room = await newRoom(studio, project.id, "Bath");
    const item = await newItem(studio, project.id, { type: "product", name: "Vanity", placements: [{ areaId: room.id, quantity: 1 }] });
    await ok(await call(studio, "POST", `/api/items/${item.id}/remove`));
    expect((await call(studio, "DELETE", `/api/areas/${room.id}`)).statusCode).toBe(409);

    const moved = await ok<Item>(await call(studio, "GET", `/api/items/${item.id}`));
    await ok(await call(studio, "PATCH", `/api/items/${item.id}`, { placements: [{ areaId: null, quantity: 1 }], version: moved.version }));
    expect((await call(studio, "DELETE", `/api/areas/${room.id}`)).statusCode).toBe(204);
  });

  it("keeps images to the studio that owns them, takes only images, and orders them cover first", async () => {
    const a = await signUpWithStudio(app);
    const b = await signUpWithStudio(app);
    const project = await newProject(a);
    const item = await newItem(a, project.id, { type: "product", name: "Lamp" });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("a png body")]);
    const first = await ok<{ id: string; url: string }>(await upload(a, item.id, "image/png", png), 201);
    const second = await ok<{ id: string }>(await upload(a, item.id, "image/webp", Buffer.from("RIFF\0\0\0\0WEBPVP8 body")), 201);
    expect((await upload(a, item.id, "text/html", Buffer.from("<script>alert(1)</script>"))).statusCode).toBe(400);
    expect((await upload(a, item.id, "image/png", Buffer.from("<script>alert(1)</script>"))).statusCode).toBe(400); // the bytes decide, not the label

    const served = await call(a, "GET", first.url);
    expect([served.statusCode, served.headers["content-type"], served.rawPayload.equals(png)]).toEqual([200, "image/png", true]);

    const asB = [
      call(b, "GET", first.url),
      call(b, "DELETE", first.url),
      call(b, "POST", `${first.url}/make-cover`),
      upload(b, item.id, "image/png", png),
    ];
    for (const response of await Promise.all(asB)) expect(response.statusCode, response.body).toBe(404);

    expect((await call(a, "POST", `/api/items/${item.id}/images/${second.id}/make-cover`)).statusCode).toBe(204);
    expect((await ok<Item>(await call(a, "GET", `/api/items/${item.id}`))).images.map((image) => image.id)).toEqual([second.id, first.id]);
    expect((await call(a, "DELETE", first.url)).statusCode).toBe(204);
    expect((await call(a, "GET", first.url)).statusCode).toBe(404);
    expect((await ok<Item>(await call(a, "GET", `/api/items/${item.id}`))).images.map((image) => image.id)).toEqual([second.id]);
  });
});

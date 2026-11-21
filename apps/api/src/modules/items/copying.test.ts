import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Item, LibraryProduct, LibraryPage } from "@setti/contracts";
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

/** A distinct file that passes the PNG check. */
const png = () => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), randomBytes(32)]);

function upload(as: Studio, url: string, data: Buffer) {
  const boundary = `----setti${randomUUID()}`;
  const head = [`--${boundary}`, `Content-Disposition: form-data; name="file"; filename="photo"`, "Content-Type: image/png", "", ""].join("\r\n");
  return app.inject({
    method: "POST", url,
    headers: { ...ORIGIN, cookie: as.cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(head), data, Buffer.from(`\r\n--${boundary}--\r\n`)]),
  });
}
const bytes = async (as: Studio, url: string) => (await call(as, "GET", url)).rawPayload;

const newProject = async (as: Studio) => ok<{ id: string }>(await call(as, "POST", "/api/projects", { name: "Harbor Loft" }), 201);
const newProduct = async (as: Studio) => ok<LibraryProduct>(await call(as, "POST", "/api/library", {
  name: "Arc pendant", description: "Hand-blown glass.", unit: "ea", brand: "Hay", sku: "AB-1001", url: "https://example.com/arc",
  dimensions: "Ø 40 cm", finish: "Smoke", category: "lighting", subcategory: "pendants", specs: [{ label: "Bulb", value: "E27" }],
}), 201);

describe("library and project items", () => {
  it("copies a product into a project and back, and each copy lives on its own", async () => {
    const a = await signUpWithStudio(app);
    const project = await newProject(a);
    const room = await ok<{ id: string }>(await call(a, "POST", `/api/projects/${project.id}/areas`, { name: "Kitchen" }), 201);
    const product = await newProduct(a);
    const [first, second] = [png(), png()];
    await ok(await upload(a, `/api/library/${product.id}/images`, first), 201);
    const secondImage = await ok<{ id: string }>(await upload(a, `/api/library/${product.id}/images`, second), 201);
    await call(a, "POST", `/api/library/${product.id}/images/${secondImage.id}/make-cover`);

    // Library → project: details, specs and pictures (cover first), no price.
    const item = await ok<Item>(await call(a, "POST", `/api/projects/${project.id}/items/from-library`, { productId: product.id, placements: [{ areaId: room.id, quantity: 2 }] }), 201);
    expect(item).toMatchObject({
      type: "product", name: "Arc pendant", description: "Hand-blown glass.", unit: "ea", unitCost: null, unitPrice: null, quantity: 2,
      details: { brand: "Hay", sku: "AB-1001", url: "https://example.com/arc", dimensions: "Ø 40 cm", finish: "Smoke" },
      specs: [{ label: "Bulb", value: "E27" }],
    });
    expect(item.images).toHaveLength(2);
    expect(await bytes(a, item.images[0]!.url)).toEqual(second);
    expect(await bytes(a, item.images[1]!.url)).toEqual(first);

    // Changing the library product afterwards leaves the item alone.
    const fresh = await ok<LibraryProduct>(await call(a, "GET", `/api/library/${product.id}`));
    await ok(await call(a, "PATCH", `/api/library/${product.id}`, { name: "Renamed", specs: [], version: fresh.version }));
    for (const image of fresh.images) expect((await call(a, "DELETE", `/api/library/${product.id}/images/${image.id}`)).statusCode).toBe(204);
    const itemAfter = await ok<Item>(await call(a, "GET", `/api/items/${item.id}`));
    expect(itemAfter).toMatchObject({ name: "Arc pendant", specs: [{ label: "Bulb", value: "E27" }] });
    expect(itemAfter.images.map((image) => image.id)).toEqual(item.images.map((image) => image.id));
    expect(await bytes(a, itemAfter.images[0]!.url)).toEqual(second);

    // Project → library: a new product with the item's details and its own picture files.
    const saved = await ok<LibraryProduct>(await call(a, "POST", `/api/items/${item.id}/save-to-library`, { category: "decor", subcategory: "accessories" }), 201);
    expect(saved).toMatchObject({
      name: "Arc pendant", brand: "Hay", sku: "AB-1001", url: "https://example.com/arc", dimensions: "Ø 40 cm", finish: "Smoke",
      category: "decor", subcategory: "accessories", specs: [{ label: "Bulb", value: "E27" }],
    });
    expect(saved.images).toHaveLength(2);
    expect(await bytes(a, saved.images[0]!.url)).toEqual(second);
    expect(Object.keys(saved)).not.toContain("unitPrice");

    // Changing the item afterwards leaves the saved product alone.
    await ok(await call(a, "PATCH", `/api/items/${item.id}`, { name: "Kitchen pendant", unitPrice: 42000, version: itemAfter.version }));
    expect((await call(a, "DELETE", `/api/items/${item.id}/images/${item.images[0]!.id}`)).statusCode).toBe(204);
    const savedAfter = await ok<LibraryProduct>(await call(a, "GET", `/api/library/${saved.id}`));
    expect(savedAfter.name).toBe("Arc pendant");
    expect(savedAfter.images.map((image) => image.id)).toEqual(saved.images.map((image) => image.id));
    expect(await bytes(a, savedAfter.images[0]!.url)).toEqual(second);
  });

  it("keeps one studio's products and items away from another", async () => {
    const a = await signUpWithStudio(app);
    const b = await signUpWithStudio(app);
    const projectA = await newProject(a);
    const projectB = await newProject(b);
    const productA = await newProduct(a);
    const productB = await newProduct(b);
    const itemA = await ok<Item>(await call(a, "POST", `/api/projects/${projectA.id}/items`, { type: "product", name: "Sofa" }), 201);

    const attempts = [
      call(b, "POST", `/api/projects/${projectB.id}/items/from-library`, { productId: productA.id }), // A's product into B's project
      call(b, "POST", `/api/projects/${projectA.id}/items/from-library`, { productId: productB.id }), // B's product into A's project
      call(b, "POST", `/api/items/${itemA.id}/save-to-library`, { category: "other", subcategory: "other" }),
    ];
    expect((await Promise.all(attempts)).map((response) => response.statusCode)).toEqual([404, 404, 404]);
    expect((await ok<{ items: Item[] }>(await call(b, "GET", `/api/projects/${projectB.id}/items`))).items).toEqual([]);
    expect((await ok<{ items: Item[] }>(await call(a, "GET", `/api/projects/${projectA.id}/items`))).items).toHaveLength(1);
    expect((await ok<LibraryPage>(await call(b, "GET", "/api/library"))).items.map((product) => product.id)).toEqual([productB.id]);
    expect((await ok<LibraryPage>(await call(a, "GET", "/api/library"))).items.map((product) => product.id)).toEqual([productA.id]);
  });

  it("saves only products to the library, into a real category", async () => {
    const a = await signUpWithStudio(app);
    const project = await newProject(a);
    const add = async (body: object) => ok<Item>(await call(a, "POST", `/api/projects/${project.id}/items`, body), 201);
    const fee = await add({ type: "service", name: "Concept design" });
    const work = await add({ type: "work", name: "Plumbing" });
    const product = await add({ type: "product", name: "Sofa" });
    const save = (id: string, body: object = { category: "other", subcategory: "other" }) => call(a, "POST", `/api/items/${id}/save-to-library`, body);
    expect((await save(fee.id)).statusCode).toBe(400);
    expect((await save(work.id)).statusCode).toBe(400);
    expect((await save(product.id, { category: "lighting", subcategory: "rugs" })).statusCode).toBe(400);
    expect((await ok<LibraryPage>(await call(a, "GET", "/api/library"))).total).toBe(0);
    expect((await save(product.id)).statusCode).toBe(201);
  });

  it("doesn't add an archived product to a project", async () => {
    const a = await signUpWithStudio(app);
    const project = await newProject(a);
    const product = await newProduct(a);
    await ok(await call(a, "POST", `/api/library/${product.id}/archive`));
    const add = () => call(a, "POST", `/api/projects/${project.id}/items/from-library`, { productId: product.id });
    expect((await add()).statusCode).toBe(400);
    await ok(await call(a, "POST", `/api/library/${product.id}/restore`));
    expect((await add()).statusCode).toBe(201);
  });
});

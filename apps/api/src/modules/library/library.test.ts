import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { LibraryPage, LibraryProduct } from "@setti/contracts";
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

const newProduct = async (as: Studio, fields: object = {}) =>
  ok<LibraryProduct>(await call(as, "POST", "/api/library", { name: "Arc pendant", category: "lighting", subcategory: "pendants", ...fields }), 201);
const names = async (as: Studio, query = "") => (await ok<LibraryPage>(await call(as, "GET", `/api/library${query}`))).items.map((product) => product.name);

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
function upload(as: Studio, productId: string) {
  const boundary = `----setti${randomUUID()}`;
  const head = [`--${boundary}`, `Content-Disposition: form-data; name="file"; filename="photo"`, "Content-Type: image/png", "", ""].join("\r\n");
  return app.inject({
    method: "POST", url: `/api/library/${productId}/images`,
    headers: { ...ORIGIN, cookie: as.cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(head), PNG, Buffer.from(`\r\n--${boundary}--\r\n`)]),
  });
}

describe("library", () => {
  it("keeps one studio out of another's products and pictures", async () => {
    const a = await signUpWithStudio(app);
    const b = await signUpWithStudio(app);
    const product = await newProduct(a, { brand: "Hay" });
    const image = await ok<{ id: string }>(await upload(a, product.id), 201);

    const asB = [
      call(b, "GET", `/api/library/${product.id}`),
      call(b, "PATCH", `/api/library/${product.id}`, { name: "Renamed", version: product.version }),
      call(b, "POST", `/api/library/${product.id}/archive`),
      call(b, "POST", `/api/library/${product.id}/restore`),
      upload(b, product.id),
      call(b, "GET", `/api/library/${product.id}/images/${image.id}`),
      call(b, "DELETE", `/api/library/${product.id}/images/${image.id}`),
      call(b, "POST", `/api/library/${product.id}/images/${image.id}/make-cover`),
    ];
    expect((await Promise.all(asB)).map((response) => response.statusCode)).toEqual(asB.map(() => 404));
    expect(await names(b, "?search=Hay")).toEqual([]);
    expect(await names(b)).toEqual([]);

    // Nothing B tried changed A's product.
    const after = await ok<LibraryProduct>(await call(a, "GET", `/api/library/${product.id}`));
    expect(after).toMatchObject({ name: "Arc pendant", version: product.version, archivedAt: null, images: [{ id: image.id }] });
    expect((await call(a, "GET", `/api/library/${product.id}/images/${image.id}`)).statusCode).toBe(200);
  });

  it("refuses a stale edit", async () => {
    const a = await signUpWithStudio(app);
    const product = await newProduct(a);
    await ok(await call(a, "PATCH", `/api/library/${product.id}`, { finish: "Brass", version: product.version }));
    const stale = await call(a, "PATCH", `/api/library/${product.id}`, { finish: "Chrome", version: product.version });
    expect(stale.statusCode).toBe(409);
    // A version past the database's integer range is a bad request, not a crash.
    expect((await call(a, "PATCH", `/api/library/${product.id}`, { finish: "Chrome", version: 2 ** 40 })).statusCode).toBe(400);
    expect((await ok<LibraryProduct>(await call(a, "GET", `/api/library/${product.id}`))).finish).toBe("Brass");
  });

  it("only takes a subcategory of the chosen category", async () => {
    const a = await signUpWithStudio(app);
    expect((await call(a, "POST", "/api/library", { name: "Rug", category: "lighting", subcategory: "rugs" })).statusCode).toBe(400);
    expect((await call(a, "POST", "/api/library", { name: "Rug", category: "textiles", subcategory: "nope" })).statusCode).toBe(400);
    expect((await call(a, "POST", "/api/library", { name: "Rug", category: "textiles", subcategory: "toString" })).statusCode).toBe(400);
    const product = await newProduct(a);
    const patch = (body: object) => call(a, "PATCH", `/api/library/${product.id}`, { ...body, version: product.version });
    expect((await patch({ category: "textiles", subcategory: "pendants" })).statusCode).toBe(400);
    expect((await patch({ category: "textiles" })).statusCode).toBe(400); // the pair moves together
    expect((await patch({ subcategory: "wall" })).statusCode).toBe(400);
    const moved = await ok<LibraryProduct>(await patch({ category: "textiles", subcategory: "rugs" }));
    expect(moved).toMatchObject({ category: "textiles", subcategory: "rugs" });
  });

  it("moves archived products out of the list and back", async () => {
    const a = await signUpWithStudio(app);
    const product = await newProduct(a, { name: "Oak stool" });
    const archived = await ok<LibraryProduct>(await call(a, "POST", `/api/library/${product.id}/archive`));
    const again = await ok<LibraryProduct>(await call(a, "POST", `/api/library/${product.id}/archive`));
    expect(again).toMatchObject({ version: archived.version, archivedAt: archived.archivedAt }); // a second archive changes nothing
    expect(await names(a)).toEqual([]);
    expect(await names(a, "?archived=true")).toEqual(["Oak stool"]);
    const restored = await ok<LibraryProduct>(await call(a, "POST", `/api/library/${product.id}/restore`));
    const restoredAgain = await ok<LibraryProduct>(await call(a, "POST", `/api/library/${product.id}/restore`));
    expect(restoredAgain.version).toBe(restored.version); // restoring an active product changes nothing
    expect(await names(a)).toEqual(["Oak stool"]);
    expect(await names(a, "?archived=true")).toEqual([]);
  });

  it("finds products by name, brand or SKU, and filters by category", async () => {
    const a = await signUpWithStudio(app);
    await newProduct(a, { name: "Arc pendant", brand: "Hay", sku: "AB-1001" });
    await newProduct(a, { name: "Wool rug", brand: "Nanimarquina", sku: "NM-77", category: "textiles", subcategory: "rugs" });
    expect(await names(a, "?search=hay")).toEqual(["Arc pendant"]);
    expect(await names(a, "?search=nm-77")).toEqual(["Wool rug"]);
    expect(await names(a, "?search=wool")).toEqual(["Wool rug"]);
    expect(await names(a, "?category=textiles")).toEqual(["Wool rug"]);
    expect(await names(a, "?category=lighting&subcategory=pendants")).toEqual(["Arc pendant"]);
    expect(await names(a, "?sort=name")).toEqual(["Arc pendant", "Wool rug"]);
    // Search text is literal: _ and % are not wildcards.
    expect(await names(a, "?search=AB_1001")).toEqual([]);
    expect(await names(a, "?search=%25")).toEqual([]);
  });
});

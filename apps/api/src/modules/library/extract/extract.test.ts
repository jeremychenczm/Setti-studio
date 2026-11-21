import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { CreateLibraryProduct, EXTRACT_DAILY_LIMIT } from "@setti/contracts";
import { buildApp } from "../../../app.js";
import { db } from "../../../shared/db/client.js";
import { AppError } from "../../../shared/errors.js";
import { signUpWithStudio } from "../../../../test/helpers.js";
import { libraryExtractions } from "../schema.js";
import type { ModelDraft } from "./claude.js";
import { readPage } from "./page.js";
import { BlockedAddressError, isInternal, safeFetch, type Fetched } from "./safeFetch.js";
import { extractProduct, type ExtractDeps } from "./service.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const PAGE_URL = "https://shop.example.com/products/arc-pendant";
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64, 7)]);
const PNG_2 = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64, 8)]);
const html = (body: string, head = "") => `<!doctype html><html><head><title>Arc Pendant | Example Shop</title>${head}</head><body>${body}</body></html>`;
const page = (body: string, status = 200): Fetched => ({ url: PAGE_URL, status, contentType: "text/html; charset=utf-8", contentEncoding: "", body: Buffer.from(body), truncated: false });
const blank: ModelDraft = { name: "", brand: "", sku: "", dimensions: "", finish: "", description: "", specs: [], category: "", subcategory: "", imageUrls: [] };

/** Fakes for the page, the pictures and the model: nothing leaves the machine, nothing is billed. */
function deps(pageResult: Fetched | Error, draft: Partial<ModelDraft> | null, images: Record<string, Buffer> = {}) {
  const calls = { model: 0, images: [] as string[] };
  const fake: ExtractDeps = {
    fetchPage: async () => {
      if (pageResult instanceof Error) throw pageResult;
      return pageResult;
    },
    fetchImage: async (url) => {
      calls.images.push(url);
      const body = images[url];
      return body ? { url, status: 200, contentType: "image/png", contentEncoding: "", body, truncated: false } : null;
    },
    readWithModel: async () => {
      calls.model++;
      return { draft: draft && { ...blank, ...draft }, inputTokens: 1000, outputTokens: 200 };
    },
    globalDailyLimit: 1_000_000,
  };
  return { fake, calls };
}

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
}

const STRUCTURED = html(
  `<h1>Arc Pendant</h1><p>Dimensions: Ø 40 x H 32 cm</p><p>Finish: Smoke</p><img src="/img/arc-side.png"><img src="/img/logo.png">`,
  `<script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org", "@type": "Product", name: "Arc Pendant", sku: "AB-1001", brand: { "@type": "Brand", name: "Hay" },
    description: "A hand-blown glass shade on a brass fitting. Made in Denmark.", image: ["https://cdn.example.com/arc-1.jpg"],
  })}</script><meta property="og:image" content="https://cdn.example.com/arc-og.jpg">`,
);

describe("reading a product page", () => {
  it("fills the draft from structured data, keeping only what the page says", async () => {
    const studio = await signUpWithStudio(app);
    const { fake } = deps(page(STRUCTURED), {
      name: "Arc Pendant", brand: "Hay", sku: "AB-1001", dimensions: "Ø 40 x H 32 cm", finish: "Smoke",
      description: "A hand-blown glass shade on a brass fitting. Made in Denmark.", category: "lighting", subcategory: "pendants",
      imageUrls: ["https://cdn.example.com/arc-1.jpg", "https://cdn.example.com/arc-og.jpg", "/img/arc-side.png", "https://elsewhere.example.net/not-on-the-page.png"],
    }, { "https://cdn.example.com/arc-1.jpg": PNG, "https://cdn.example.com/arc-og.jpg": PNG, "https://shop.example.com/img/arc-side.png": PNG_2 });
    const draft = await extractProduct(studio.studio.id, PAGE_URL, fake);
    expect(draft).toMatchObject({
      url: PAGE_URL, name: "Arc Pendant", brand: "Hay", sku: "AB-1001", dimensions: "Ø 40 x H 32 cm", finish: "Smoke",
      description: "A hand-blown glass shade on a brass fitting. Made in Denmark.", category: "lighting", subcategory: "pendants",
    });
    // Only pictures that are on the page, downloaded, checked to be images, and each photo once (og:image is arc-1 again).
    expect(draft.images.map((image) => image.data)).toEqual([PNG.toString("base64"), PNG_2.toString("base64")]);
  });

  it("reads a page with only text, and keeps sizes split into width, depth and height", async () => {
    const studio = await signUpWithStudio(app);
    const text = html(`<h1>Oak stool</h1><p>Overall size 55 x 51 x 76 cm</p><table><tr><td>Width</td><td>55 cm</td></tr><tr><td>Depth</td><td>51 cm</td></tr><tr><td>Height</td><td>76 cm</td></tr><tr><td>Material</td><td>Solid oak</td></tr></table>`);
    const { fake } = deps(page(text), {
      name: "Oak stool", dimensions: "W 55 x D 51 x H 76 cm",
      specs: [{ label: "Width", value: "55 cm" }, { label: "Depth", value: "51 cm" }, { label: "Height", value: "76 cm" }, { label: "Material", value: "Solid oak" }],
    });
    const draft = await extractProduct(studio.studio.id, PAGE_URL, fake);
    expect(draft.name).toBe("Oak stool");
    expect(draft.dimensions).toBe("W 55 x D 51 x H 76 cm"); // reworded, but every number is on one line of the page
    expect(draft.specs).toEqual([{ label: "Width", value: "55 cm" }, { label: "Depth", value: "51 cm" }, { label: "Height", value: "76 cm" }, { label: "Material", value: "Solid oak" }]);
    expect(draft.category).toBeNull();
  });

  it("drops what the model made up", async () => {
    const studio = await signUpWithStudio(app);
    const { fake } = deps(page(STRUCTURED), {
      name: "Arc Pendant", brand: "Muuto", sku: "AB-1001", dimensions: "Ø 45 x H 32 cm", finish: "Opal white",
      description: "A hand-blown glass shade on a brass fitting. Dimmable with any switch.",
      specs: [{ label: "Seat height", value: "45 cm" }, { label: "Bulb", value: "E27" }],
      category: "toString", subcategory: "pendants",
    });
    const draft = await extractProduct(studio.studio.id, PAGE_URL, fake);
    expect(draft).toMatchObject({ name: "Arc Pendant", brand: "", sku: "AB-1001", dimensions: "", finish: "", specs: [], category: null, subcategory: "" });
    expect(draft.description).toBe("A hand-blown glass shade on a brass fitting."); // the invented sentence is gone
  });

  it("doesn't let made-up values through on near misses", async () => {
    const studio = await signUpWithStudio(app);
    const traps = html(`<h1>Linen floor lamp</h1><p>Not dimmable. Not suitable for outdoor use.</p>
      <table><tr><td>Seat height</td><td>45 cm</td></tr><tr><td>Width</td><td>60 cm</td></tr></table>
      <ul><li>Black</li><li>Oak</li><li>White</li></ul><p>Rated 4.8 by 76 customers</p><p>Free shipping over $200</p><p>Item 3 of 9</p><p>Shade: 100% cotton</p>`);
    const { fake } = deps(page(traps), {
      name: "Linen floor lamp",
      brand: "Ton", // inside "cotton"
      sku: "3", // "Item 3 of 9"
      finish: "Black Oak", // two separate list items
      dimensions: "W 76 x D 200 x H 45 cm", // numbers from a rating, a price and a table
      description: "Dimmable. Suitable for outdoor use.", // the page says the opposite
      specs: [{ label: "Width", value: "45 cm" }, { label: "Seat height", value: "60 cm" }, { label: "Shade", value: "100% cotton" }], // two swapped, one real
    });
    const draft = await extractProduct(studio.studio.id, PAGE_URL, fake);
    expect(draft).toMatchObject({ name: "Linen floor lamp", brand: "", sku: "", finish: "", dimensions: "", description: "", specs: [{ label: "Shade", value: "100% cotton" }] });
  });

  it("reads a hostile page in time proportional to its size", () => {
    // Unclosed tags that make regex-based readers rescan the rest of the page from every one of them.
    for (const unit of ["<", "<img ", "<!--", "<script type=application/ld+json>", "<nav>", "<title>", "<meta content="]) {
      const hostile = unit.repeat(Math.ceil((2 * 1024 * 1024) / unit.length));
      const started = performance.now();
      readPage(hostile, PAGE_URL);
      expect(performance.now() - started, unit).toBeLessThan(1000);
    }
  });

  it("cuts a long description so the draft can always be saved", async () => {
    const studio = await signUpWithStudio(app);
    const sentences = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} tells you about the oiled oak frame and its paper cord seat.`).join(" ");
    const { fake } = deps(page(html(`<h1>Wishbone chair</h1><p>${sentences}</p>`)), { name: "Wishbone chair", description: sentences });
    const draft = await extractProduct(studio.studio.id, PAGE_URL, fake);
    expect(draft.description.length).toBeLessThanOrEqual(2000);
    expect(draft.description.endsWith("seat.")).toBe(true);
    const { name, brand, sku, url, dimensions, finish, description, specs } = draft;
    expect(CreateLibraryProduct.safeParse({ name, brand, sku, url, dimensions, finish, description, specs, category: "furniture", subcategory: "seating" }).success).toBe(true);
  });

  it("says so when the page can't be read, instead of making a draft", async () => {
    const studio = await signUpWithStudio(app);
    const read = (pageResult: Fetched | Error, draft: Partial<ModelDraft> | null) => failure(extractProduct(studio.studio.id, PAGE_URL, deps(pageResult, draft).fake));
    // A refused page, a bot check with nothing but a title, a model that declined, a timeout, an internal address.
    expect((await read(page("Forbidden", 403), { name: "Forbidden" })).code).toBe("unreadable");
    expect((await read(page(html("<h1>Access denied</h1><p>Please verify you are a human.</p>")), { name: "Access denied" })).code).toBe("unreadable");
    expect((await read(page(STRUCTURED), null)).code).toBe("unreadable");
    expect((await read(new Error("timeout"), { name: "x" })).code).toBe("unreadable");
    const blocked = await read(new BlockedAddressError("10.0.0.1"), { name: "x" });
    expect([blocked.status, blocked.code]).toEqual([400, "blocked_address"]);
  });

  it("stops at the daily limit, before fetching anything", async () => {
    const studio = await signUpWithStudio(app);
    await db.insert(libraryExtractions).values(Array.from({ length: EXTRACT_DAILY_LIMIT }, () => ({ studioId: studio.studio.id, url: PAGE_URL, outcome: "ok" })));
    const { fake, calls } = deps(page(STRUCTURED), { name: "Arc Pendant" });
    const error = await failure(extractProduct(studio.studio.id, PAGE_URL, fake));
    expect([error.status, error.code, calls.model]).toEqual([429, "daily_limit", 0]);
    // Another studio still has its own allowance, until everyone's reads together reach the global ceiling.
    const other = await signUpWithStudio(app);
    const allowed = deps(page(STRUCTURED), { name: "Arc Pendant", sku: "AB-1001" }).fake;
    expect((await extractProduct(other.studio.id, PAGE_URL, allowed)).sku).toBe("AB-1001");
    const paused = await failure(extractProduct(other.studio.id, PAGE_URL, { ...allowed, globalDailyLimit: 0 }));
    expect([paused.status, paused.message]).toEqual([429, "Reading web pages is paused for today. Add this product by hand, or try again tomorrow."]);
  });
});

describe("fetching from the web", () => {
  let server: Server;
  let base: string;
  const hits: string[] = [];
  beforeAll(async () => {
    server = createServer((request, response) => {
      hits.push(request.url!);
      if (request.url === "/to-metadata") return response.writeHead(302, { location: "http://169.254.169.254/latest/meta-data" }).end();
      if (request.url === "/loop") return response.writeHead(302, { location: "/loop" }).end();
      if (request.url === "/big-page") return response.writeHead(200, { "content-type": "text/html" }).end(Buffer.alloc(3 * 1024 * 1024, 97));
      if (request.url === "/big-image") {
        response.writeHead(200, { "content-type": "image/png" }); // no length given: the size is counted as it streams
        return response.end(Buffer.alloc(4 * 1024 * 1024, 1));
      }
      if (request.url === "/slow") return; // never answers
      response.writeHead(200, { "content-type": "text/html" }).end("<h1>ok</h1>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  const pageOptions = { maxBytes: 2 * 1024 * 1024, overflow: "truncate" as const, accept: "text/html" };

  it("tells internal addresses from public ones", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.16.0.9", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "::7f00:1", "::ffff:0:7f00:1", "2002:7f00:1::1", "fec0::1"]) {
      expect(isInternal(address), address).toBe(true);
    }
    for (const address of ["8.8.8.8", "93.184.216.34", "1.1.1.1", "2606:4700:4700::1111", "2a00:1450:4001:80b::200e", "::ffff:8.8.8.8"]) {
      expect(isInternal(address), address).toBe(false);
    }
  });

  it("never reaches an internal address, by name, by number or through a redirect", async () => {
    for (const address of [`${base}/`, "http://localhost/", "http://127.0.0.1/", "http://[::1]/", "http://0.0.0.0/", "http://2130706433/", "http://[::ffff:127.0.0.1]/", "http://169.254.169.254/latest/meta-data", "http://10.0.0.1/", "file:///etc/passwd"]) {
      await expect(safeFetch(address, pageOptions), address).rejects.toBeInstanceOf(BlockedAddressError);
    }
    expect(hits).toEqual([]); // the server on this machine never saw a request
    await expect(safeFetch(`${base}/to-metadata`, { ...pageOptions, allowLoopback: true })).rejects.toBeInstanceOf(BlockedAddressError);
  });

  it("cuts a big page, drops a big picture, gives up on slow servers and redirect loops", async () => {
    const big = await safeFetch(`${base}/big-page`, { ...pageOptions, allowLoopback: true });
    expect([big!.body.length, big!.truncated]).toEqual([2 * 1024 * 1024, true]);
    expect(await safeFetch(`${base}/big-image`, { maxBytes: 3 * 1024 * 1024, overflow: "drop", accept: "image/*", allowLoopback: true })).toBeNull();
    await expect(safeFetch(`${base}/slow`, { ...pageOptions, allowLoopback: true, timeoutMs: 300 })).rejects.toThrow();
    await expect(safeFetch(`${base}/loop`, { ...pageOptions, allowLoopback: true })).rejects.toThrow("Too many redirects.");
  });
});

import { createHash } from "node:crypto";
import { and, count, eq, gt, ne, sql } from "drizzle-orm";
import { EXTRACT_DAILY_LIMIT, imageTypeOf, type ExtractedProduct } from "@setti/contracts";
import { db } from "../../../shared/db/client.js";
import { AppError } from "../../../shared/errors.js";
import { libraryExtractions } from "../schema.js";
import { claudeReader, ModelUnavailableError, type ReadWithModel } from "./claude.js";
import { readPage, type Page } from "./page.js";
import { BlockedAddressError, safeFetch, type Fetched } from "./safeFetch.js";
import { verifyDraft } from "./verify.js";

/**
 * "Add from a web page": fetch the supplier's page, let the model fill in the product, keep only what
 * the page really says, and hand back a draft with up to four checked pictures. Nothing is saved
 * here; the designer reviews the draft and saves it like any other product or item.
 */

/** The outside world, passed in so tests use fakes and never reach the internet or the model. */
export interface ExtractDeps {
  fetchPage: (url: string) => Promise<Fetched | null>;
  fetchImage: (url: string) => Promise<Fetched | null>;
  readWithModel: ReadWithModel;
  /** Reads allowed across all studios in 24 hours: the ceiling on what the feature can spend. */
  globalDailyLimit: number;
}

const PAGE_BYTES = 2 * 1024 * 1024; // the head of a page holds the structured data; the rest is cut
const IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_IMAGES = 4;
const INPUT_CHARS = 30_000; // about 8,000 tokens: a few cents a read, whatever the page holds

let reader: ReadWithModel | undefined;
/** The real fetchers and model; throws a clear error when the server has no API key. */
export function liveDeps(): ExtractDeps {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new AppError(503, "not_configured", "Reading web pages isn't set up on this server yet. Add the product by hand.");
  reader ??= claudeReader(apiKey);
  return {
    fetchPage: (url) => safeFetch(url, { maxBytes: PAGE_BYTES, overflow: "truncate", accept: "text/html,application/xhtml+xml" }),
    // Only the types Setti stores: an image CDN asked for AVIF would send AVIF.
    fetchImage: (url) => safeFetch(url, { maxBytes: IMAGE_BYTES, overflow: "drop", accept: "image/webp,image/png,image/jpeg" }),
    readWithModel: reader,
    globalDailyLimit: Number(process.env.EXTRACT_GLOBAL_DAILY_LIMIT ?? 500),
  };
}

const unreadable = (cause?: unknown) => new AppError(422, "unreadable", "We couldn't read this page. Add the product by hand.", { cause });

/** What the model reads: the address, title, structured data, meta tags, picture addresses, then as much page text as fits. */
export function modelInput(page: Page, url: string) {
  const parts = [`Page address: ${url}`, `Title: ${page.title}`];
  if (page.products.length) parts.push(`Structured product data (JSON-LD):\n${JSON.stringify(page.products).slice(0, 12_000)}`);
  const meta = Object.entries(page.meta).map(([key, value]) => `${key}: ${value}`).join("\n");
  if (meta) parts.push(`Meta tags:\n${meta.slice(0, 4_000)}`);
  parts.push(`Picture addresses:\n${page.images.slice(0, 40).join("\n").slice(0, 6_000)}`);
  const head = parts.join("\n\n");
  return `${head}\n\nPage text:\n${page.blocks.join("\n")}`.slice(0, Math.max(head.length, INPUT_CHARS));
}

/** The page's text in the charset it declares; compressed bodies (which we never asked for) are refused. */
function decode(fetched: Fetched) {
  if (fetched.contentEncoding && fetched.contentEncoding !== "identity") throw unreadable(new Error(`Compressed body (${fetched.contentEncoding}).`));
  const declared = /charset=([\w-]+)/i.exec(fetched.contentType)?.[1] ?? /<meta[^>]{0,200}charset=["']?([\w-]+)/i.exec(fetched.body.subarray(0, 4096).toString("latin1"))?.[1];
  try {
    return new TextDecoder(declared ?? "utf-8").decode(fetched.body);
  } catch {
    return new TextDecoder("utf-8").decode(fetched.body); // an unknown charset name
  }
}

const inLastDay = gt(libraryExtractions.createdAt, sql`now() - interval '24 hours'`);
const counted = ne(libraryExtractions.outcome, "daily_limit"); // turned-away attempts don't use up the allowance

/**
 * Logs the attempt first, then counts it with all the others, so simultaneous requests can't all slip
 * under the limit (in a race, both may be turned away; never both let through).
 */
async function startAttempt(studioId: string, url: URL, globalDailyLimit: number) {
  const [log] = await db.insert(libraryExtractions).values({ studioId, url: `${url.origin}${url.pathname}` }).returning({ id: libraryExtractions.id });
  const [[studio], [everyone]] = await Promise.all([
    db.select({ value: count() }).from(libraryExtractions).where(and(eq(libraryExtractions.studioId, studioId), inLastDay, counted)),
    db.select({ value: count() }).from(libraryExtractions).where(and(inLastDay, counted)),
  ]);
  const limit = studio!.value > EXTRACT_DAILY_LIMIT
    ? `You've read ${EXTRACT_DAILY_LIMIT} pages in the last day, the limit. Add this product by hand, or try again tomorrow.`
    : everyone!.value > globalDailyLimit ? "Reading web pages is paused for today. Add this product by hand, or try again tomorrow." : null;
  if (limit) {
    await db.update(libraryExtractions).set({ outcome: "daily_limit", finishedAt: sql`now()` }).where(eq(libraryExtractions.id, log!.id));
    throw new AppError(429, "daily_limit", limit);
  }
  return log!.id;
}

/** Up to four real pictures, in the model's order; the same photo under two addresses comes once. */
async function pictures(urls: string[], fetchImage: ExtractDeps["fetchImage"]): Promise<ExtractedProduct["images"]> {
  const fetched = await Promise.all(urls.slice(0, MAX_IMAGES + 2).map((url) => fetchImage(url).catch(() => null)));
  const seen = new Set<string>();
  return fetched.flatMap((file) => {
    const type = file && file.status >= 200 && file.status < 300 ? imageTypeOf(file.body) : null;
    if (!file || !type) return [];
    const hash = createHash("sha256").update(file.body).digest("hex");
    if (seen.has(hash)) return [];
    seen.add(hash);
    return [{ contentType: type, data: file.body.toString("base64") }];
  }).slice(0, MAX_IMAGES);
}

export async function extractProduct(studioId: string, url: string, deps: ExtractDeps): Promise<ExtractedProduct> {
  const logId = await startAttempt(studioId, new URL(url), deps.globalDailyLimit);
  const usage = { inputTokens: 0, outputTokens: 0 };
  let outcome = "error";
  let detail = "";
  try {
    const fetched = await deps.fetchPage(url).catch((error: unknown) => {
      if (error instanceof BlockedAddressError) {
        throw new AppError(400, "blocked_address", "Setti can only read public web pages at an ordinary address (no port number or login in it).", { cause: error });
      }
      throw unreadable(error); // timeouts, refused connections, bad certificates
    });
    if (!fetched || fetched.status < 200 || fetched.status >= 300 || !/html/i.test(fetched.contentType)) {
      throw unreadable(new Error(fetched ? `HTTP ${fetched.status}, ${fetched.contentType || "no content type"}` : "Empty response"));
    }
    const page = readPage(decode(fetched), fetched.url);

    const result = await deps.readWithModel(modelInput(page, fetched.url)).catch((error: unknown) => {
      if (error instanceof ModelUnavailableError) {
        throw new AppError(502, "reader_unavailable", "The page reader isn't answering right now. Try again in a minute, or add the product by hand.", { cause: error });
      }
      throw error;
    });
    Object.assign(usage, { inputTokens: result.inputTokens, outputTokens: result.outputTokens });
    if (!result.draft) throw unreadable(new Error(result.reason ?? "The model returned no draft."));

    const { imageUrls, ...draft } = verifyDraft(result.draft, page, fetched.url);
    const images = await pictures(imageUrls, deps.fetchImage);
    // A blocked or empty page gives nothing the page itself confirms beyond, at best, a name.
    const confirmed = [draft.brand, draft.sku, draft.dimensions, draft.finish, draft.description].some(Boolean) || draft.specs.length > 0 || images.length > 0;
    if (!confirmed) throw unreadable(new Error(`Nothing beyond the name was confirmed on the page (name: "${draft.name}").`));
    outcome = "ok";
    return { url, ...draft, images };
  } catch (error) {
    if (error instanceof AppError) outcome = error.code;
    detail = error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error);
    throw error;
  } finally {
    // The log is the operator's view: how many pages each studio read, what they cost, and why any failed.
    // A failure to write it must not hide the error the designer should see.
    await db.update(libraryExtractions).set({ outcome, detail: detail.slice(0, 500), ...usage, finishedAt: sql`now()` })
      .where(eq(libraryExtractions.id, logId)).catch(() => undefined);
  }
}

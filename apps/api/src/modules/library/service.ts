import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, ilike, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { z } from "zod";
import type { CreateLibraryProduct, LibraryPage, LibraryProduct, ListLibraryQuery, Spec, Unit, UpdateLibraryProduct } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { containing } from "../../shared/db/like.js";
import { conflict, notFound } from "../../shared/errors.js";
import { storage, type StoredFile } from "../../shared/storage/index.js";
import { copyFilesFor, imagesOf } from "./images.js";
import { libraryImages, libraryProducts } from "./schema.js";

const PRODUCT_NOT_FOUND = "Product not found.";
const inStudio = (studioId: string, id: string) => and(eq(libraryProducts.studioId, studioId), eq(libraryProducts.id, id));

type Row = typeof libraryProducts.$inferSelect;
const toProduct = (row: Row, images: LibraryProduct["images"]): LibraryProduct => ({
  id: row.id,
  name: row.name,
  description: row.description,
  unit: row.unit as Unit,
  brand: row.brand,
  sku: row.sku,
  url: row.url,
  dimensions: row.dimensions,
  finish: row.finish,
  category: row.category as LibraryProduct["category"],
  subcategory: row.subcategory,
  specs: row.specs as Spec[],
  images,
  archivedAt: row.archivedAt?.toISOString() ?? null,
  version: row.version,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

async function withImages(studioId: string, rows: Row[]): Promise<LibraryProduct[]> {
  const images = await imagesOf(studioId, rows.map((row) => row.id));
  return rows.map((row) => toProduct(row, images.get(row.id) ?? []));
}

export async function listProducts(studioId: string, query: z.output<typeof ListLibraryQuery>): Promise<LibraryPage> {
  const search = query.search ? containing(query.search) : null;
  const where = and(
    eq(libraryProducts.studioId, studioId),
    query.archived ? isNotNull(libraryProducts.archivedAt) : isNull(libraryProducts.archivedAt),
    query.category ? eq(libraryProducts.category, query.category) : undefined,
    query.subcategory ? eq(libraryProducts.subcategory, query.subcategory) : undefined,
    search ? or(ilike(libraryProducts.name, search), ilike(libraryProducts.brand, search), ilike(libraryProducts.sku, search)) : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db.select().from(libraryProducts).where(where)
      // id breaks ties so offset paging never repeats or skips a row
      .orderBy(query.sort === "name" ? asc(libraryProducts.name) : desc(libraryProducts.updatedAt), asc(libraryProducts.id))
      .limit(query.limit).offset(query.offset),
    db.select({ value: count() }).from(libraryProducts).where(where),
  ]);
  return { items: await withImages(studioId, rows), total: total?.value ?? 0 };
}

export async function getProduct(studioId: string, id: string): Promise<LibraryProduct> {
  const [row] = await db.select().from(libraryProducts).where(inStudio(studioId, id));
  if (!row) throw notFound(PRODUCT_NOT_FOUND);
  const [product] = await withImages(studioId, [row]);
  return product!;
}

/** A new product, with copies of `images` (a project item's picture files when saving one to the library). */
export async function createProduct(studioId: string, input: z.output<typeof CreateLibraryProduct>, images: StoredFile[] = []): Promise<LibraryProduct> {
  // Files are copied before the transaction opens, so it only ever holds database work.
  const id = randomUUID();
  const written: string[] = [];
  try {
    const imageRows = await copyFilesFor(studioId, id, images, written);
    await db.transaction(async (tx) => {
      await tx.insert(libraryProducts).values({ id, studioId, ...input });
      if (imageRows.length) await tx.insert(libraryImages).values(imageRows);
    });
  } catch (error) {
    await Promise.all(written.map((key) => storage.remove(key))); // nothing saved: don't leave the copies behind
    throw error;
  }
  return getProduct(studioId, id);
}

/** Apply the fields sent, only if nobody changed the product since `version`. */
export async function updateProduct(studioId: string, id: string, { version, ...fields }: z.output<typeof UpdateLibraryProduct>): Promise<LibraryProduct> {
  const [row] = await db.update(libraryProducts)
    .set({ ...fields, version: sql`${libraryProducts.version} + 1`, updatedAt: sql`now()` })
    .where(and(inStudio(studioId, id), eq(libraryProducts.version, version))).returning({ id: libraryProducts.id });
  if (!row) {
    await getProduct(studioId, id); // 404 if it isn't this studio's
    throw conflict("This product changed since you opened it. Reload and try again.");
  }
  return getProduct(studioId, id);
}

/** Archiving an archived product (or restoring an active one) changes nothing. */
export async function setArchived(studioId: string, id: string, archived: boolean): Promise<LibraryProduct> {
  await db.update(libraryProducts)
    .set({ archivedAt: archived ? sql`now()` : null, version: sql`${libraryProducts.version} + 1`, updatedAt: sql`now()` })
    .where(and(inStudio(studioId, id), archived ? isNull(libraryProducts.archivedAt) : isNotNull(libraryProducts.archivedAt)));
  return getProduct(studioId, id);
}

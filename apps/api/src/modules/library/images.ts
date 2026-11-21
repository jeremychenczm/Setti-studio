import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, max, min } from "drizzle-orm";
import { imageTypeOf, type ItemImage } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { badRequest, notFound } from "../../shared/errors.js";
import { storage, type StoredFile } from "../../shared/storage/index.js";
import { libraryImages, libraryProducts } from "./schema.js";

const IMAGE_NOT_FOUND = "Image not found.";
const url = (productId: string, imageId: string) => `/api/library/${productId}/images/${imageId}`;
const keyOf = (studioId: string, productId: string, imageId: string) => `${studioId}/library/${productId}/${imageId}`;

/** Each product's images, cover first. */
export async function imagesOf(studioId: string, productIds: string[]): Promise<Map<string, ItemImage[]>> {
  const rows = productIds.length === 0 ? [] : await db.select({ id: libraryImages.id, productId: libraryImages.productId }).from(libraryImages)
    .where(and(eq(libraryImages.studioId, studioId), inArray(libraryImages.productId, productIds)))
    .orderBy(asc(libraryImages.position), asc(libraryImages.createdAt));
  const byProduct = new Map<string, ItemImage[]>();
  for (const row of rows) byProduct.set(row.productId, [...(byProduct.get(row.productId) ?? []), { id: row.id, url: url(row.productId, row.id) }]);
  return byProduct;
}

async function requireProduct(studioId: string, productId: string) {
  const [product] = await db.select({ id: libraryProducts.id }).from(libraryProducts)
    .where(and(eq(libraryProducts.studioId, studioId), eq(libraryProducts.id, productId)));
  if (!product) throw notFound("Product not found.");
}

const imageInProduct = (studioId: string, productId: string, imageId: string) =>
  and(eq(libraryImages.studioId, studioId), eq(libraryImages.productId, productId), eq(libraryImages.id, imageId));

async function requireImage(studioId: string, productId: string, imageId: string) {
  const [image] = await db.select().from(libraryImages).where(imageInProduct(studioId, productId, imageId));
  if (!image) throw notFound(IMAGE_NOT_FOUND);
  return image;
}

/** The stored files behind a product's images, cover first: what adding it to a project copies. */
export const imageFilesOf = (studioId: string, productId: string): Promise<StoredFile[]> =>
  db.select({ storageKey: libraryImages.storageKey, contentType: libraryImages.contentType, sizeBytes: libraryImages.sizeBytes }).from(libraryImages)
    .where(and(eq(libraryImages.studioId, studioId), eq(libraryImages.productId, productId)))
    .orderBy(asc(libraryImages.position), asc(libraryImages.createdAt));

/**
 * Copies picture files for a new product (cover first), before its transaction opens; returns the rows to
 * insert inside it. Every key is pushed onto `written` first, so the caller can remove them all if
 * anything fails. A source file that has gone missing is left out.
 */
export async function copyFilesFor(studioId: string, productId: string, files: StoredFile[], written: string[]) {
  const rows: Array<typeof libraryImages.$inferInsert> = [];
  for (const file of files) {
    const id = randomUUID();
    const storageKey = keyOf(studioId, productId, id);
    written.push(storageKey);
    if (await storage.copy(file.storageKey, storageKey)) {
      rows.push({ id, studioId, productId, storageKey, contentType: file.contentType, sizeBytes: file.sizeBytes, position: rows.length + 1 });
    }
  }
  return rows;
}

/** A new image goes last; only real JPEG, PNG and WebP files (the size cap is enforced while the upload streams in). */
export async function addImage(studioId: string, productId: string, data: Buffer): Promise<ItemImage> {
  await requireProduct(studioId, productId);
  const contentType = imageTypeOf(data);
  if (!contentType) throw badRequest("Upload a JPEG, PNG or WebP image.");
  const id = randomUUID();
  const storageKey = keyOf(studioId, productId, id);
  await storage.put(storageKey, data);
  const [last] = await db.select({ value: max(libraryImages.position) }).from(libraryImages)
    .where(and(eq(libraryImages.studioId, studioId), eq(libraryImages.productId, productId)));
  await db.insert(libraryImages).values({ id, studioId, productId, storageKey, contentType, sizeBytes: data.length, position: (last?.value ?? 0) + 1 });
  return { id, url: url(productId, id) };
}

export async function readImage(studioId: string, productId: string, imageId: string) {
  const image = await requireImage(studioId, productId, imageId);
  const stream = await storage.read(image.storageKey);
  if (!stream) throw notFound(IMAGE_NOT_FOUND);
  return { contentType: image.contentType, stream };
}

export async function deleteImage(studioId: string, productId: string, imageId: string) {
  const image = await requireImage(studioId, productId, imageId);
  await db.delete(libraryImages).where(imageInProduct(studioId, productId, imageId));
  await storage.remove(image.storageKey);
}

/** Moves the image in front of the others. */
export async function makeCover(studioId: string, productId: string, imageId: string) {
  await requireImage(studioId, productId, imageId);
  const [first] = await db.select({ value: min(libraryImages.position) }).from(libraryImages)
    .where(and(eq(libraryImages.studioId, studioId), eq(libraryImages.productId, productId)));
  await db.update(libraryImages).set({ position: (first?.value ?? 0) - 1 }).where(imageInProduct(studioId, productId, imageId));
}

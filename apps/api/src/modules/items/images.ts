import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, max, min } from "drizzle-orm";
import { imageTypeOf, type ItemImage } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { badRequest, notFound } from "../../shared/errors.js";
import { storage, type StoredFile } from "../../shared/storage/index.js";
import { itemImages, items } from "./schema.js";

const IMAGE_NOT_FOUND = "Image not found.";
const url = (itemId: string, imageId: string) => `/api/items/${itemId}/images/${imageId}`;
const keyOf = (studioId: string, itemId: string, imageId: string) => `${studioId}/${itemId}/${imageId}`;

/** Each item's images, cover first. */
export async function imagesOf(studioId: string, itemIds: string[]): Promise<Map<string, ItemImage[]>> {
  const rows = itemIds.length === 0 ? [] : await db.select({ id: itemImages.id, itemId: itemImages.itemId }).from(itemImages)
    .where(and(eq(itemImages.studioId, studioId), inArray(itemImages.itemId, itemIds))).orderBy(asc(itemImages.position), asc(itemImages.createdAt));
  const byItem = new Map<string, ItemImage[]>();
  for (const row of rows) byItem.set(row.itemId, [...(byItem.get(row.itemId) ?? []), { id: row.id, url: url(row.itemId, row.id) }]);
  return byItem;
}

async function requireItem(studioId: string, itemId: string) {
  const [item] = await db.select({ id: items.id }).from(items).where(and(eq(items.studioId, studioId), eq(items.id, itemId)));
  if (!item) throw notFound("Item not found.");
}

const imageInItem = (studioId: string, itemId: string, imageId: string) =>
  and(eq(itemImages.studioId, studioId), eq(itemImages.itemId, itemId), eq(itemImages.id, imageId));

async function requireImage(studioId: string, itemId: string, imageId: string) {
  const [image] = await db.select().from(itemImages).where(imageInItem(studioId, itemId, imageId));
  if (!image) throw notFound(IMAGE_NOT_FOUND);
  return image;
}

/** The stored files behind each item's images, cover first: what a sent version copies. */
export async function imageFilesOf(studioId: string, itemIds: string[]): Promise<Map<string, Array<StoredFile & { id: string }>>> {
  const rows = itemIds.length === 0 ? [] : await db.select({ itemId: itemImages.itemId, id: itemImages.id, storageKey: itemImages.storageKey, contentType: itemImages.contentType, sizeBytes: itemImages.sizeBytes }).from(itemImages)
    .where(and(eq(itemImages.studioId, studioId), inArray(itemImages.itemId, itemIds))).orderBy(asc(itemImages.position), asc(itemImages.createdAt));
  const byItem = new Map<string, Array<StoredFile & { id: string }>>();
  for (const { itemId, ...file } of rows) byItem.set(itemId, [...(byItem.get(itemId) ?? []), file]);
  return byItem;
}

/**
 * Copies picture files for a new item (cover first), before its transaction opens; returns the rows to
 * insert inside it. Every key is pushed onto `written` first, so the caller can remove them all if
 * anything fails. A source file that has gone missing is left out.
 */
export async function copyFilesFor(studioId: string, itemId: string, files: StoredFile[], written: string[]) {
  const rows: Array<typeof itemImages.$inferInsert> = [];
  for (const file of files) {
    const id = randomUUID();
    const storageKey = keyOf(studioId, itemId, id);
    written.push(storageKey);
    if (await storage.copy(file.storageKey, storageKey)) {
      rows.push({ id, studioId, itemId, storageKey, contentType: file.contentType, sizeBytes: file.sizeBytes, position: rows.length + 1 });
    }
  }
  return rows;
}

/** A new image goes last; only real JPEG, PNG and WebP files (the 10 MB cap is enforced while the upload streams in). */
export async function addImage(studioId: string, itemId: string, data: Buffer): Promise<ItemImage> {
  await requireItem(studioId, itemId);
  const contentType = imageTypeOf(data);
  if (!contentType) throw badRequest("Upload a JPEG, PNG or WebP image.");
  const file = { mimetype: contentType, data };
  const id = randomUUID();
  const storageKey = keyOf(studioId, itemId, id);
  await storage.put(storageKey, file.data);
  const [last] = await db.select({ value: max(itemImages.position) }).from(itemImages).where(and(eq(itemImages.studioId, studioId), eq(itemImages.itemId, itemId)));
  await db.insert(itemImages).values({ id, studioId, itemId, storageKey, contentType: file.mimetype, sizeBytes: file.data.length, position: (last?.value ?? 0) + 1 });
  return { id, url: url(itemId, id) };
}

export async function readImage(studioId: string, itemId: string, imageId: string) {
  const image = await requireImage(studioId, itemId, imageId);
  const stream = await storage.read(image.storageKey);
  if (!stream) throw notFound(IMAGE_NOT_FOUND);
  return { contentType: image.contentType, stream };
}

export async function deleteImage(studioId: string, itemId: string, imageId: string) {
  const image = await requireImage(studioId, itemId, imageId);
  await db.delete(itemImages).where(imageInItem(studioId, itemId, imageId));
  await storage.remove(image.storageKey);
}

/** Moves the image in front of the others. */
export async function makeCover(studioId: string, itemId: string, imageId: string) {
  await requireImage(studioId, itemId, imageId);
  const [first] = await db.select({ value: min(itemImages.position) }).from(itemImages).where(and(eq(itemImages.studioId, studioId), eq(itemImages.itemId, itemId)));
  await db.update(itemImages).set({ position: (first?.value ?? 0) - 1 }).where(imageInItem(studioId, itemId, imageId));
}

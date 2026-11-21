import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, max, min } from "drizzle-orm";
import { IMAGE_TYPES, type ItemImage } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { badRequest, notFound } from "../../shared/errors.js";
import { storage } from "../../shared/storage/index.js";
import { itemImages, items } from "./schema.js";

const IMAGE_NOT_FOUND = "Image not found.";
const url = (itemId: string, imageId: string) => `/api/items/${itemId}/images/${imageId}`;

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
export async function imageFilesOf(studioId: string, itemIds: string[]): Promise<Map<string, Array<{ id: string; storageKey: string; contentType: string }>>> {
  const rows = itemIds.length === 0 ? [] : await db.select({ itemId: itemImages.itemId, id: itemImages.id, storageKey: itemImages.storageKey, contentType: itemImages.contentType }).from(itemImages)
    .where(and(eq(itemImages.studioId, studioId), inArray(itemImages.itemId, itemIds))).orderBy(asc(itemImages.position), asc(itemImages.createdAt));
  const byItem = new Map<string, Array<{ id: string; storageKey: string; contentType: string }>>();
  for (const { itemId, ...file } of rows) byItem.set(itemId, [...(byItem.get(itemId) ?? []), file]);
  return byItem;
}

/** What the file really is, from its first bytes; the type a browser declares can be anything. */
function imageTypeOf(data: Buffer): (typeof IMAGE_TYPES)[number] | null {
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** A new image goes last; only real JPEG, PNG and WebP files (the 10 MB cap is enforced while the upload streams in). */
export async function addImage(studioId: string, itemId: string, data: Buffer): Promise<ItemImage> {
  await requireItem(studioId, itemId);
  const contentType = imageTypeOf(data);
  if (!contentType) throw badRequest("Upload a JPEG, PNG or WebP image.");
  const file = { mimetype: contentType, data };
  const id = randomUUID();
  const storageKey = `${studioId}/${itemId}/${id}`;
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

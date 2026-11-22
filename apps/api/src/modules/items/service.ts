import { randomUUID } from "node:crypto";
import { and, asc, count, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { z } from "zod";
import { DEFAULT_PAYMENT_TERMS, DETAILS_BY_TYPE, priceFromMarkup, taxableByDefault, toMilli, type Area, type CreateItem, type Item, type ItemList, type ItemType, type PaymentNodeInput, type PlacementInput, type Project, type UpdateItem } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { AppError, badRequest, conflict, notFound } from "../../shared/errors.js";
import { storage, type StoredFile } from "../../shared/storage/index.js";
import { getProject, type ProjectChanges } from "../projects/index.js";
import { copyFilesFor, imagesOf } from "./images.js";
import { summarize, toItem, type PlacementRow, type StoredTerms } from "./pricing.js";
import { areas, itemImages, itemPlacements, items } from "./schema.js";

const ITEM_NOT_FOUND = "Item not found.";
const AREA_NOT_FOUND = "Room not found.";

/** Every query below is scoped to one studio through these conditions. */
const itemInStudio = (studioId: string, id: string) => and(eq(items.studioId, studioId), eq(items.id, id));
const areaInStudio = (studioId: string, id: string) => and(eq(areas.studioId, studioId), eq(areas.id, id));

// ── Rooms ────────────────────────────────────────────────────────────────────

const toArea = (row: typeof areas.$inferSelect): Area => ({ id: row.id, name: row.name });

export async function listAreas(studioId: string, projectId: string): Promise<Area[]> {
  await getProject(studioId, projectId); // 404 unless it is this studio's project
  const rows = await db.select().from(areas)
    .where(and(eq(areas.studioId, studioId), eq(areas.projectId, projectId))).orderBy(asc(areas.createdAt), asc(areas.id));
  return rows.map(toArea);
}

export async function createArea(studioId: string, projectId: string, name: string): Promise<Area> {
  await getProject(studioId, projectId);
  const [row] = await db.insert(areas).values({ studioId, projectId, name }).returning(); // a taken name is a 409
  return toArea(row!);
}

export async function renameArea(studioId: string, id: string, name: string): Promise<Area> {
  const [row] = await db.update(areas).set({ name }).where(areaInStudio(studioId, id)).returning();
  if (!row) throw notFound(AREA_NOT_FOUND);
  return toArea(row);
}

/** A room still holding items can't go, removed items included: restoring one would leave it without its quantity. */
export async function deleteArea(studioId: string, id: string): Promise<void> {
  const [area] = await db.select({ id: areas.id }).from(areas).where(areaInStudio(studioId, id));
  if (!area) throw notFound(AREA_NOT_FOUND);
  const [used] = await db.select({ value: count() }).from(itemPlacements).where(and(eq(itemPlacements.studioId, studioId), eq(itemPlacements.areaId, id)));
  if (used!.value > 0) throw conflict("This room still has items, including any removed ones. Move them to another room first.");
  await db.delete(areas).where(areaInStudio(studioId, id));
}

// ── Items ────────────────────────────────────────────────────────────────────

/** Items with their placements, rooms in a fixed order ("no room" last) so the split of each line is stable. */
async function loadItems(studioId: string, where: ReturnType<typeof and>): Promise<Item[]> {
  const rows = await db.select().from(items).where(and(eq(items.studioId, studioId), where)).orderBy(asc(items.createdAt), asc(items.id));
  if (rows.length === 0) return [];
  const placements = await db
    .select({ itemId: itemPlacements.itemId, areaId: itemPlacements.areaId, areaName: areas.name, quantityMilli: itemPlacements.quantityMilli })
    .from(itemPlacements)
    .leftJoin(areas, eq(areas.id, itemPlacements.areaId))
    .where(and(eq(itemPlacements.studioId, studioId), inArray(itemPlacements.itemId, rows.map((row) => row.id))))
    .orderBy(sql`${areas.createdAt} ASC NULLS LAST`, asc(areas.id));
  const byItem = new Map<string, PlacementRow[]>();
  for (const placement of placements) byItem.set(placement.itemId, [...(byItem.get(placement.itemId) ?? []), placement]);
  const images = await imagesOf(studioId, rows.map((row) => row.id));
  // Tax is the project's rate (decision 40); a list holds one project, so this is one lookup.
  const taxRates = new Map<string, number>();
  for (const projectId of new Set(rows.map((row) => row.projectId))) taxRates.set(projectId, (await getProject(studioId, projectId)).taxRateBps);
  return rows.map((row) => toItem(row, byItem.get(row.id) ?? [], images.get(row.id) ?? [], taxRates.get(row.projectId)!));
}

export async function listItems(studioId: string, projectId: string, removed: boolean): Promise<ItemList> {
  await getProject(studioId, projectId);
  const all = await loadItems(studioId, eq(items.projectId, projectId));
  return { items: all.filter((item) => (item.removedAt !== null) === removed), summary: summarize(all) };
}

/** The items a version would send: everything not removed, in list order. */
export const activeItems = (studioId: string, projectId: string) => loadItems(studioId, and(eq(items.projectId, projectId), isNull(items.removedAt)));

export async function getItem(studioId: string, id: string): Promise<Item> {
  const [item] = await loadItems(studioId, eq(items.id, id));
  if (!item) throw notFound(ITEM_NOT_FOUND);
  return item;
}

/** Rooms must belong to the item's project (the database checks it too, through a composite key). */
async function checkRooms(studioId: string, projectId: string, placements: PlacementInput[]) {
  const ids = placements.flatMap((placement) => (placement.areaId ? [placement.areaId] : []));
  if (ids.length === 0) return;
  const found = await db.select({ id: areas.id }).from(areas)
    .where(and(eq(areas.studioId, studioId), eq(areas.projectId, projectId), inArray(areas.id, ids)));
  if (found.length !== ids.length) throw badRequest("That room isn't in this project.");
}

/** New parts of a schedule get a key, which then follows the part through renames and versions. */
const withKeys = (terms: PaymentNodeInput[]): StoredTerms =>
  terms.map((node) => ({ key: node.key ?? randomUUID().slice(0, 8), label: node.label, percentBps: node.percentBps }));

/**
 * The schedule an item stores: what was sent, or its type's default written out in full (never null,
 * so changing the defaults in code later can't move the parts of existing items). A product has none.
 */
const termsToStore = (type: ItemType, terms: PaymentNodeInput[] | null | undefined): StoredTerms | null =>
  type === "product" ? null : withKeys(terms ?? DEFAULT_PAYMENT_TERMS[type]);

const placementRows = (studioId: string, projectId: string, itemId: string, placements: PlacementInput[]) =>
  placements.map((placement) => ({ studioId, projectId, itemId, areaId: placement.areaId, quantityMilli: toMilli(placement.quantity) }));

/** A new item, with copies of `images` (a library product's picture files when adding one from the library). */
export async function createItem(studioId: string, projectId: string, input: z.output<typeof CreateItem>, images: StoredFile[] = []): Promise<Item> {
  const project = await getProject(studioId, projectId);
  await checkRooms(studioId, projectId, input.placements);
  const unitCost = "unitCost" in input ? input.unitCost : null;
  const paymentTerms = termsToStore(input.type, "paymentTerms" in input ? input.paymentTerms : null);
  // Goods given a cost but no price take the project's default markup.
  const unitPrice = input.unitPrice !== undefined ? input.unitPrice : unitCost === null ? null : priceFromMarkup(unitCost, project.defaultMarkupBps);

  // Files are copied before the transaction opens, so it only ever holds database work.
  const id = randomUUID();
  const written: string[] = [];
  try {
    const imageRows = await copyFilesFor(studioId, id, images, written);
    await db.transaction(async (tx) => {
      await tx.insert(items).values({
        id, studioId, projectId, type: input.type, name: input.name, description: input.description, unit: input.unit,
        unitCostCents: unitCost, unitPriceCents: unitPrice, details: input.details, specs: input.specs,
        taxable: input.taxable ?? taxableByDefault(input.type), paymentTerms,
      });
      await tx.insert(itemPlacements).values(placementRows(studioId, projectId, id, input.placements));
      if (imageRows.length) await tx.insert(itemImages).values(imageRows);
    });
  } catch (error) {
    await Promise.all(written.map((key) => storage.remove(key))); // nothing saved: don't leave the copies behind
    throw error;
  }
  return getItem(studioId, id);
}

/** A check a module further right puts on item edits (DESIGN 6.3, rule 3a); it throws to stop the edit. */
type ItemUpdateCheck = (studioId: string, item: { id: string; type: ItemType }, changes: z.output<typeof UpdateItem>) => Promise<void>;
const updateChecks: ItemUpdateCheck[] = [];
export function beforeItemUpdate(check: ItemUpdateCheck) {
  updateChecks.push(check);
}

/** Apply the fields sent, only if nobody changed the item since `version`. */
export async function updateItem(studioId: string, id: string, changes: z.output<typeof UpdateItem>): Promise<Item> {
  const { version, placements, details, unitCost, unitPrice, paymentTerms, ...fields } = changes;
  const [current] = await db.select({ type: items.type, projectId: items.projectId }).from(items).where(itemInStudio(studioId, id));
  if (!current) throw notFound(ITEM_NOT_FOUND);
  for (const check of updateChecks) await check(studioId, { id, type: current.type as ItemType }, changes);
  if (paymentTerms !== undefined && current.type === "product") throw badRequest("A product is paid in full with a hold, so its payment schedule can't change.");
  const parsedDetails = details === undefined ? undefined : DETAILS_BY_TYPE[current.type as ItemType].safeParse(details);
  if (parsedDetails && !parsedDetails.success) throw badRequest(`Details don't fit a ${current.type} item: ${parsedDetails.error.issues[0]?.message}`);
  if (placements) await checkRooms(studioId, current.projectId, placements);

  await db.transaction(async (tx) => {
    const [row] = await tx.update(items)
      .set({
        ...fields,
        ...(unitCost !== undefined && { unitCostCents: unitCost }),
        ...(unitPrice !== undefined && { unitPriceCents: unitPrice }),
        ...(parsedDetails && { details: parsedDetails.data }),
        ...(paymentTerms !== undefined && { paymentTerms: termsToStore(current.type as ItemType, paymentTerms) }),
        version: sql`${items.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(and(itemInStudio(studioId, id), eq(items.version, version))).returning({ id: items.id });
    if (!row) throw conflict("This item changed since you opened it. Reload and try again.");
    if (placements) {
      await tx.delete(itemPlacements).where(and(eq(itemPlacements.studioId, studioId), eq(itemPlacements.itemId, id)));
      await tx.insert(itemPlacements).values(placementRows(studioId, current.projectId, id, placements));
    }
  });
  return getItem(studioId, id);
}

/** Removing a removed item (or restoring an active one) changes nothing. */
export async function setRemoved(studioId: string, id: string, removed: boolean): Promise<Item> {
  await db.update(items).set({ removedAt: removed ? sql`now()` : null, version: sql`${items.version} + 1`, updatedAt: sql`now()` })
    .where(and(itemInStudio(studioId, id), removed ? isNull(items.removedAt) : isNotNull(items.removedAt)));
  return getItem(studioId, id);
}

/**
 * Registered with projects (beforeProjectUpdate): once any item has a cost or a price, removed ones
 * included, the project's currency stays; otherwise a restored item would change currency. Sending the
 * same currency again is fine.
 */
export async function currencyLock(studioId: string, current: Project, changes: ProjectChanges) {
  if (changes.currency === undefined || changes.currency === current.currency) return;
  const [priced] = await db.select({ id: items.id }).from(items)
    .where(and(eq(items.studioId, studioId), eq(items.projectId, current.id), or(isNotNull(items.unitCostCents), isNotNull(items.unitPriceCents))))
    .limit(1);
  if (priced) throw new AppError(409, "currency_locked", "The currency can't change once items have prices.");
}

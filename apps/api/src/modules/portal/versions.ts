import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, max, sql } from "drizzle-orm";
import { parseSnapshot, type Snapshot, type Decision, type Item, type SnapshotItem, type Version, type VersionStatus, type VersionSummary } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { buffer } from "node:stream/consumers";
import { badRequest, conflict, notFound } from "../../shared/errors.js";
import { storage } from "../../shared/storage/index.js";
import { activeItems, imageFilesOf } from "../items/index.js";
import { getProject } from "../projects/index.js";
import { portalDecisions, portalSignatures, portalVersionImages, portalVersions } from "./schema.js";

// ── Canonical JSON and hashes ────────────────────────────────────────────────

/** JSON with every object's keys sorted, at every depth: the same value always gives the same text. */
export function canonicalJson(value: unknown): string {
  const sorted = (node: unknown): unknown =>
    Array.isArray(node) ? node.map(sorted)
      : node && typeof node === "object" ? Object.fromEntries(Object.keys(node).sort().map((key) => [key, sorted((node as Record<string, unknown>)[key])]))
        : node;
  return JSON.stringify(sorted(value));
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// ── Building a snapshot ──────────────────────────────────────────────────────

/** Only what the client may see (decision 24): never cost, markup, profit, supplier links, SKUs or contractors. */
const CLIENT_DETAILS: Record<Item["type"], string[]> = { product: ["brand", "dimensions", "finish"], work: ["trade"], service: [], allowance: [] };

export function snapshotItem(item: Item, images: SnapshotItem["images"]): Omit<SnapshotItem, "change"> {
  const details = item.details as Record<string, string>;
  return {
    itemId: item.id,
    itemVersion: item.version,
    type: item.type,
    name: item.name,
    description: item.description,
    unit: item.unit,
    quantity: item.quantity,
    unitPrice: item.unitPrice!,
    lineTotal: item.lineTotal!,
    rooms: item.placements.map((placement) => ({ name: placement.areaName, quantity: placement.quantity, amount: placement.amount! })),
    specs: item.specs.map((spec) => ({ label: spec.label, value: spec.value })),
    details: Object.fromEntries(CLIENT_DETAILS[item.type].filter((key) => details[key]).map((key) => [key, details[key]!])),
    images,
    tax: item.tax!,
    total: item.total!,
    payment: { method: item.payment.method, nodes: item.payment.nodes.map((node) => ({ key: node.key, label: node.label, percentBps: node.percentBps, amount: node.amount! })) },
  };
}

/** What the client saw of an item, minus where its pictures sit in each version: equal means nothing they can see changed. */
const seen = (item: Omit<SnapshotItem, "change"> & { change?: unknown }) =>
  canonicalJson({ ...item, itemVersion: 0, change: null, images: item.images.map((image) => image.sha256) });

/** The same comparison without the pictures, which status checks by image id instead (no file reads). */
export const seenWithoutImages = (item: Omit<SnapshotItem, "change"> & { change?: unknown }) =>
  canonicalJson({ ...item, itemVersion: 0, change: null, images: [] });

// ── Reading versions ─────────────────────────────────────────────────────────

type VersionRow = typeof portalVersions.$inferSelect;

export const toSummary = (row: VersionRow): VersionSummary => ({
  number: row.number,
  status: row.status as VersionStatus,
  sentAt: row.sentAt.toISOString(),
  signedAt: row.signedAt?.toISOString() ?? null,
  withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
  itemCount: row.itemCount,
  total: row.total,
  snapshotHash: row.snapshotHash,
});

/** The version without its decisions and receipt (see signing.ts for the whole thing). */
export const toVersion = (row: VersionRow): Omit<Version, "decisions" | "signature"> => ({ ...toSummary(row), snapshot: parseSnapshot(row.snapshot), revision: row.revision });

/** A project's version by number, for whichever side has already been allowed into the project. */
export async function versionRow(studioId: string, projectId: string, number: number) {
  const [row] = await db.select().from(portalVersions)
    .where(and(eq(portalVersions.studioId, studioId), eq(portalVersions.projectId, projectId), eq(portalVersions.number, number)));
  if (!row) throw notFound("Version not found.");
  return row;
}

export async function listVersions(studioId: string, projectId: string): Promise<VersionSummary[]> {
  await getProject(studioId, projectId);
  const rows = await db.select().from(portalVersions)
    .where(and(eq(portalVersions.studioId, studioId), eq(portalVersions.projectId, projectId))).orderBy(desc(portalVersions.number));
  return rows.map(toSummary);
}

export async function versionImage(studioId: string, projectId: string, number: number, position: number) {
  const version = await versionRow(studioId, projectId, number);
  const [image] = await db.select().from(portalVersionImages).where(and(eq(portalVersionImages.versionId, version.id), eq(portalVersionImages.position, position)));
  const stream = image && (await storage.read(image.storageKey));
  if (!image || !stream) throw notFound("Image not found.");
  return { contentType: image.contentType, stream };
}

// ── Sending and withdrawing (studio side) ────────────────────────────────────

/**
 * Freeze the project's items as the next version for the client. Every item needs a price. A version
 * still waiting for the client is withdrawn in the same transaction; the partial unique index makes
 * two sends at once fail rather than leave two pending versions.
 */
export async function sendVersion(studioId: string, projectId: string, userId: string): Promise<VersionSummary> {
  const project = await getProject(studioId, projectId);
  const items = await activeItems(studioId, projectId);
  if (items.length === 0) throw badRequest("Add items before sending them to the client.");
  const unpriced = items.filter((item) => item.unitPrice === null).length;
  if (unpriced > 0) throw badRequest(`Give every item a price before sending: ${unpriced} ${unpriced === 1 ? "has" : "have"} none yet.`);

  // The version's own copies of the pictures, numbered in item order, each with the hash of its bytes.
  const id = randomUUID();
  const files = await imageFilesOf(studioId, items.map((item) => item.id));
  const copies: Array<{ position: number; storageKey: string; contentType: string; sourceImageId: string }> = [];
  const sent: Array<Omit<SnapshotItem, "change">> = [];
  try {
    for (const item of items) {
      const images: SnapshotItem["images"] = [];
      for (const file of files.get(item.id) ?? []) {
        const stream = await storage.read(file.storageKey);
        if (!stream) throw new Error(`Image file missing: ${file.storageKey}`);
        const bytes = await buffer(stream);
        const position = copies.length;
        const storageKey = `${studioId}/versions/${id}/${position}`;
        await storage.put(storageKey, bytes);
        copies.push({ position, storageKey, contentType: file.contentType, sourceImageId: file.id });
        images.push({ position, sha256: createHash("sha256").update(bytes).digest("hex") });
      }
      sent.push(snapshotItem(item, images));
    }

    return await db.transaction(async (tx) => {
      // Withdraw first. A signature racing this send has then either landed (and is the basis below) or
      // will fail, so the comparison never rests on a version that was signed meanwhile.
      await tx.update(portalVersions).set({ status: "withdrawn", withdrawnAt: sql`now()` })
        .where(and(eq(portalVersions.studioId, studioId), eq(portalVersions.projectId, projectId), eq(portalVersions.status, "pending")));

      // Compared with the last signed version (decision 28): what's new, changed or the same, what was
      // removed, and the decisions that carry over for items the client would see exactly as they signed them.
      const [basis] = await tx.select().from(portalVersions)
        .where(and(eq(portalVersions.studioId, studioId), eq(portalVersions.projectId, projectId), eq(portalVersions.status, "signed")))
        .orderBy(desc(portalVersions.number)).limit(1);
      const before = basis ? toVersion(basis).snapshot.items : [];
      const beforeById = new Map(before.map((item) => [item.itemId, item]));
      const snapshotItems: SnapshotItem[] = sent.map((item) => {
        const previous = beforeById.get(item.itemId);
        const change = !basis ? null : !previous ? "new" : seen(previous) === seen(item) ? "same" : "changed";
        return { ...item, change };
      });
      const removed = before.filter((item) => !sent.some((entry) => entry.itemId === item.itemId))
        .map((item) => ({ itemId: item.itemId, name: item.name, lineTotal: item.lineTotal, total: item.total }));
      const [basisSignature] = basis
        ? await tx.select({ decisions: portalSignatures.decisions, signerId: portalSignatures.signerId }).from(portalSignatures).where(eq(portalSignatures.versionId, basis.id))
        : [];
      const signedDecisions = new Map((basisSignature ? (JSON.parse(basisSignature.decisions) as Decision[]) : []).map((decision) => [decision.itemId, decision]));

      const [last] = await tx.select({ value: max(portalVersions.number) }).from(portalVersions).where(eq(portalVersions.projectId, projectId));
      const number = (last?.value ?? 0) + 1;
      const sentAt = new Date();
      const subtotal = snapshotItems.reduce((sum, item) => sum + item.lineTotal, 0);
      const tax = snapshotItems.reduce((sum, item) => sum + item.tax, 0);
      const total = subtotal + tax;
      const snapshot: Snapshot = {
        format: 2, projectName: project.name, currency: project.currency, number, sentAt: sentAt.toISOString(), subtotal, tax, total, items: snapshotItems,
        basedOn: basis?.number ?? null, removed,
      };
      const text = canonicalJson(snapshot);
      const [row] = await tx.insert(portalVersions).values({
        id, studioId, projectId, number, snapshot: text, snapshotHash: sha256(text), itemCount: snapshotItems.length, total, sentBy: userId, sentAt,
      }).returning();
      if (copies.length) await tx.insert(portalVersionImages).values(copies.map((copy) => ({ versionId: id, ...copy })));
      const carried = snapshotItems.filter((item) => item.change === "same" && signedDecisions.has(item.itemId)).map((item) => {
        const decision = signedDecisions.get(item.itemId)!;
        // The client who signed that version stands behind the carried decision.
        return {
          versionId: id, itemId: item.itemId, decision: decision.decision, comment: decision.comment, decidedBy: basisSignature!.signerId,
          decidedByName: decision.decidedByName, decidedAt: new Date(decision.decidedAt), carriedFrom: basis!.number,
        };
      });
      if (carried.length) await tx.insert(portalDecisions).values(carried);
      return toSummary(row!);
    });
  } catch (error) {
    // Nothing was sent: don't leave the copied pictures behind (the one place cleanup is ours to do).
    await Promise.all(copies.map((copy) => storage.remove(copy.storageKey)));
    throw error;
  }
}

/** Only a version still waiting for the client can be withdrawn; a signed one stays signed. */
export async function withdrawVersion(studioId: string, projectId: string, number: number): Promise<VersionSummary> {
  await versionRow(studioId, projectId, number);
  const [row] = await db.update(portalVersions).set({ status: "withdrawn", withdrawnAt: sql`now()` })
    .where(and(eq(portalVersions.studioId, studioId), eq(portalVersions.projectId, projectId), eq(portalVersions.number, number), eq(portalVersions.status, "pending")))
    .returning();
  if (!row) throw conflict("Only a version still waiting for the client can be withdrawn.");
  return toSummary(row);
}

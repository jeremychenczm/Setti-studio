import { and, desc, eq, ne } from "drizzle-orm";
import type { Decision, ItemStatus } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { activeItems } from "../items/index.js";
import { getProject } from "../projects/index.js";
import { portalDecisions, portalSignatures, portalVersionImages, portalVersions } from "./schema.js";
import { seenWithoutImages, snapshotItem, toVersion } from "./versions.js";

/**
 * Each live item's standing with the client in the latest version (decision 28): not in it, waiting,
 * approved or rejected, and whether what the client would see has changed since. "Changed" follows the
 * same rule as the next version's comparison: visible fields and pictures, not cost or the edit count.
 */
export async function itemStatuses(studioId: string, projectId: string): Promise<ItemStatus[]> {
  await getProject(studioId, projectId);
  const items = await activeItems(studioId, projectId);
  const [latest] = await db.select().from(portalVersions)
    .where(and(eq(portalVersions.studioId, studioId), eq(portalVersions.projectId, projectId), ne(portalVersions.status, "withdrawn")))
    .orderBy(desc(portalVersions.number)).limit(1);
  if (!latest) return items.map((item) => ({ itemId: item.id, versionNumber: null, state: "not_sent", changed: false }));

  const snapshot = toVersion(latest).snapshot;
  // A signed version's decisions are the frozen ones in its receipt; a pending one's are still live.
  const [signature] = await db.select({ decisions: portalSignatures.decisions }).from(portalSignatures).where(eq(portalSignatures.versionId, latest.id));
  const decisions = signature
    ? (JSON.parse(signature.decisions) as Decision[])
    : await db.select({ itemId: portalDecisions.itemId, decision: portalDecisions.decision }).from(portalDecisions).where(eq(portalDecisions.versionId, latest.id));
  const decided = new Map(decisions.map((decision) => [decision.itemId, decision.decision as Decision["decision"]]));
  const copies = await db.select({ position: portalVersionImages.position, sourceImageId: portalVersionImages.sourceImageId }).from(portalVersionImages)
    .where(eq(portalVersionImages.versionId, latest.id));
  const sourceOf = new Map(copies.map((copy) => [copy.position, copy.sourceImageId]));

  return items.map((item) => {
    const sent = snapshot.items.find((entry) => entry.itemId === item.id);
    if (!sent) return { itemId: item.id, versionNumber: null, state: "not_sent", changed: false };
    const sameText = seenWithoutImages(snapshotItem(item, [])) === seenWithoutImages(sent);
    const samePictures = item.images.map((image) => image.id).join() === sent.images.map((image) => sourceOf.get(image.position)).join();
    return { itemId: item.id, versionNumber: latest.number, state: decided.get(item.id) ?? "waiting", changed: !(sameText && samePictures) };
  });
}

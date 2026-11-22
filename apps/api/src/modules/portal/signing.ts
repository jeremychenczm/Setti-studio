import type { FastifyRequest } from "fastify";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { Decision, SIGN_STATEMENT, type DecisionInput, type Signature, type SignInput, type Snapshot, type Version, type VersionSummary } from "@setti/contracts";
import { users } from "../../shared/auth/index.js";
import { db } from "../../shared/db/client.js";
import { badRequest, conflict, notFound } from "../../shared/errors.js";
import { contactsByIds } from "../contacts/index.js";
import { refuseStudioMembers, type ClientViewer } from "./access.js";
import { portalDecisions, portalSignatures, portalVersions } from "./schema.js";
import { canonicalJson, sha256, toSummary, toVersion, versionRow } from "./versions.js";

type VersionRow = typeof portalVersions.$inferSelect;

/** A version with its decisions and, once signed, its receipt: the same shape for both sides. */
export async function versionDetail(row: VersionRow): Promise<Version> {
  const base = toVersion(row);
  const [signature] = await db.select().from(portalSignatures).where(eq(portalSignatures.versionId, row.id));
  if (signature) return { ...base, decisions: JSON.parse(signature.decisions) as Decision[], signature: toSignature(signature) };
  const rows = await db.select().from(portalDecisions).where(eq(portalDecisions.versionId, row.id)).orderBy(asc(portalDecisions.decidedAt));
  return { ...base, decisions: rows.map(toDecision), signature: null };
}

const toDecision = (row: typeof portalDecisions.$inferSelect): Decision => ({
  itemId: row.itemId, decision: row.decision as Decision["decision"], comment: row.comment, decidedByName: row.decidedByName, decidedAt: row.decidedAt.toISOString(),
  carriedFrom: row.carriedFrom,
});

const toSignature = (row: typeof portalSignatures.$inferSelect): Signature => ({
  name: row.name, accountEmail: row.accountEmail, invitedEmail: row.invitedEmail, statement: row.statement, signedAt: row.signedAt.toISOString(),
  ip: row.ip, userAgent: row.userAgent, snapshotHash: row.snapshotHash, decisions: JSON.parse(row.decisions) as Decision[], receiptHash: row.receiptHash,
});

export interface SignedVersion {
  number: number;
  snapshot: Snapshot;
  /** Items the client approved in it (the frozen decisions of its receipt). */
  approved: Set<string>;
}

/** What payments collect against (decision 47): the project's latest signed version and what the client approved in it. */
export async function latestSigned(studioId: string, projectId: string): Promise<SignedVersion | null> {
  const [row] = await db.select().from(portalVersions)
    .where(and(eq(portalVersions.studioId, studioId), eq(portalVersions.projectId, projectId), eq(portalVersions.status, "signed")))
    .orderBy(desc(portalVersions.number)).limit(1);
  if (!row) return null;
  const [signature] = await db.select({ decisions: portalSignatures.decisions }).from(portalSignatures).where(eq(portalSignatures.versionId, row.id));
  const decisions = JSON.parse(signature!.decisions) as Decision[];
  return { number: row.number, snapshot: toVersion(row).snapshot, approved: new Set(decisions.filter((decision) => decision.decision === "approved").map((decision) => decision.itemId)) };
}

/** What a client may open: versions waiting for them and signed ones, never withdrawn drafts. */
export async function clientVersionRow(client: ClientViewer, number: number) {
  const row = await versionRow(client.studioId, client.projectId, number);
  if (row.status === "withdrawn") throw notFound("Version not found.");
  return row;
}

export async function clientVersions(client: ClientViewer): Promise<VersionSummary[]> {
  const rows = await db.select().from(portalVersions)
    .where(and(eq(portalVersions.studioId, client.studioId), eq(portalVersions.projectId, client.projectId), ne(portalVersions.status, "withdrawn")))
    .orderBy(sql`${portalVersions.number} DESC`);
  return rows.map(toSummary);
}

/** The receipt's seal, from fields both sides can read: anyone holding the receipt can recompute it. */
export const receiptHashOf = (receipt: Pick<Signature, "snapshotHash" | "decisions" | "name" | "accountEmail" | "invitedEmail" | "signedAt" | "statement">) =>
  sha256(canonicalJson({
    snapshotHash: receipt.snapshotHash, decisions: receipt.decisions, statement: receipt.statement, signedAt: receipt.signedAt,
    signer: { name: receipt.name, accountEmail: receipt.accountEmail, invitedEmail: receipt.invitedEmail },
  }));

const NOT_PENDING = "This version is no longer waiting for your decision. Reload to see where it stands.";

/**
 * Record or change a decision while the version is pending. Each one bumps the version's revision,
 * so a signature made against an older view of the decisions is refused (decision 27).
 */
export async function decide(client: ClientViewer, number: number, itemId: string, input: DecisionInput): Promise<Version> {
  await refuseStudioMembers(client);
  const row = await clientVersionRow(client, number);
  if (!toVersion(row).snapshot.items.some((item) => item.itemId === itemId)) throw notFound("That item isn't in this version.");
  const [user] = await db.select({ name: users.name }).from(users).where(eq(users.id, client.userId));

  await db.transaction(async (tx) => {
    const [bumped] = await tx.update(portalVersions).set({ revision: sql`${portalVersions.revision} + 1` })
      .where(and(eq(portalVersions.id, row.id), eq(portalVersions.status, "pending"))).returning({ id: portalVersions.id });
    if (!bumped) throw conflict(NOT_PENDING);
    // A decision the client makes themselves is no longer a carried-over one.
    const values = { decision: input.decision, comment: input.comment ?? "", decidedBy: client.userId, decidedByName: user!.name, decidedAt: new Date(), carriedFrom: null };
    await tx.insert(portalDecisions).values({ versionId: row.id, itemId, ...values })
      .onConflictDoUpdate({ target: [portalDecisions.versionId, portalDecisions.itemId], set: values });
  });
  return versionDetail(await versionRow(client.studioId, client.projectId, number));
}

/**
 * Sign: every item decided, against the revision the client saw, while still pending. The status
 * change and the receipt are one transaction, so a version can't end up both signed and withdrawn.
 */
export async function sign(request: FastifyRequest, client: ClientViewer, number: number, input: SignInput): Promise<Version> {
  await refuseStudioMembers(client);
  const row = await clientVersionRow(client, number);
  const invited = (await contactsByIds(client.studioId, [client.contactId])).get(client.contactId)!;

  await db.transaction(async (tx) => {
    const rows = await tx.select().from(portalDecisions).where(eq(portalDecisions.versionId, row.id));
    const left = row.itemCount - rows.length;
    if (left > 0) throw badRequest(`Decide on every item before signing: ${left} left.`);
    const signedAt = new Date();
    const [locked] = await tx.update(portalVersions).set({ status: "signed", signedAt })
      .where(and(eq(portalVersions.id, row.id), eq(portalVersions.status, "pending"), eq(portalVersions.revision, input.revision))).returning({ id: portalVersions.id });
    if (!locked) throw conflict("Something changed since you loaded this page. Reload, check your decisions, and sign again.");

    // Frozen in the snapshot's item order.
    const order = toVersion(row).snapshot.items.map((item) => item.itemId);
    const decisions = rows.map(toDecision).sort((a, b) => order.indexOf(a.itemId) - order.indexOf(b.itemId));
    const decisionsText = canonicalJson(decisions);
    const receiptHash = receiptHashOf({
      snapshotHash: row.snapshotHash, decisions, name: input.name, accountEmail: client.email, invitedEmail: invited.email,
      signedAt: signedAt.toISOString(), statement: SIGN_STATEMENT,
    });
    await tx.insert(portalSignatures).values({
      versionId: row.id, signerId: client.userId, name: input.name, accountEmail: client.email, invitedEmail: invited.email, statement: SIGN_STATEMENT,
      signedAt, ip: request.ip, userAgent: request.headers["user-agent"] ?? "", snapshotHash: row.snapshotHash, decisions: decisionsText, receiptHash,
    });
  });
  return versionDetail(await versionRow(client.studioId, client.projectId, number));
}

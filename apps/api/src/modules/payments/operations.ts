import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { SAVE_METHOD_STATEMENT, type OperationStatus } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { ENDED, NOT_FOUND, providerNamed, type CallContext, type Lookup, type Outcome } from "./providers/index.js";
import { paymentAllocations, paymentMethods, paymentOperations, paymentRequests } from "./schema.js";

/*
 * How money moves (DESIGN 6.9): write the intent under the project's lock, call the provider outside
 * any transaction, then record what it said through applyResult — the one way a result gets in,
 * whether it came straight back, from the browser after an approval, or from reconcile asking later.
 */

export type Operation = typeof paymentOperations.$inferSelect;
export type Allocation = typeof paymentAllocations.$inferSelect;
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Still moving, or waiting to be checked: counts against what can be charged or refunded (decision 45). */
export const IN_FLIGHT: readonly string[] = ["pending", "processing", "needs_buyer", "unknown", "needs_review"] satisfies OperationStatus[];
/** A pending operation older than this was cut off mid-call; treat it as unknown (decision 51). */
const STALE_MS = 60_000;
/** A checkout the client never approved is given up after this long, and what it claimed is freed. */
const ABANDONED_MS = 3 * 3_600_000;
/** Give the client time to finish an approval before reconcile asks the provider about it. */
const APPROVAL_GRACE_MS = 2 * 60_000;

const WEB = () => process.env.WEB_ORIGIN ?? "http://localhost:5173";

/** Holds whose days ran out end now, so their part reads as due again (decision 50). */
export const endExpiredHolds = (reader: Pick<Tx, "update">, projectId: string) =>
  reader.update(paymentOperations).set({ endedAt: sql`now()`, endReason: "expired" })
    .where(and(eq(paymentOperations.projectId, projectId), eq(paymentOperations.kind, "hold"), eq(paymentOperations.status, "succeeded"), isNull(paymentOperations.endedAt), lt(paymentOperations.expiresAt, new Date())));

/** Money decisions for one project happen one at a time: the checks and the rows they lead to share this lock. */
export const lockProject = (tx: Tx, projectId: string) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`payments:${projectId}`}, 0))`);

export type NewAllocation = Pick<Allocation, "itemId" | "nodeKey" | "itemName" | "itemType" | "nodeLabel" | "method" | "amount" | "versionNumber" | "basisAmount">;
export type NewOperation = Omit<typeof paymentOperations.$inferInsert, "id">;

/** An operation and how its amount splits over schedule parts, written inside the caller's locked transaction. */
export async function insertOperation(tx: Tx, operation: NewOperation, allocations: NewAllocation[]): Promise<Operation> {
  const id = randomUUID();
  const [row] = await tx.insert(paymentOperations).values({ ...operation, id }).returning();
  if (allocations.length) await tx.insert(paymentAllocations).values(allocations.map((allocation) => ({ ...allocation, studioId: operation.studioId, operationId: id })));
  return row!;
}

export async function getOperation(id: string): Promise<Operation> {
  const [row] = await db.select().from(paymentOperations).where(eq(paymentOperations.id, id));
  return row!;
}

// ── Calling the provider ─────────────────────────────────────────────────────

async function refOf(id: string | null) {
  const [parent] = await db.select({ providerRef: paymentOperations.providerRef }).from(paymentOperations).where(eq(paymentOperations.id, id!));
  return parent!.providerRef!;
}

async function describe(operation: Operation) {
  const parts = await db.select({ itemName: paymentAllocations.itemName, nodeLabel: paymentAllocations.nodeLabel }).from(paymentAllocations)
    .where(eq(paymentAllocations.operationId, operation.id));
  if (parts.length === 1) return `${parts[0]!.itemName} · ${parts[0]!.nodeLabel}`;
  return parts.length ? `${parts.length} payments` : "Payment method";
}

/**
 * The provider call an operation stands for. Calling it again sends the same idempotency keys, so a
 * repeat within the provider's window returns the first answer instead of moving money twice.
 */
async function callProvider(operation: Operation): Promise<Outcome> {
  const provider = providerNamed(operation.provider);
  const ctx = (phase: string): CallContext => ({ payee: null, idempotencyKey: `${operation.id}${phase}`, reference: operation.id, currency: operation.currency });
  const page = `${WEB()}/portal/projects/${operation.projectId}/payments?operation=${operation.id}`;
  const links = { returnUrl: page, cancelUrl: `${page}&cancelled=1` };
  try {
    switch (operation.kind) {
      case "save_method":
        return operation.checkoutRef ? await provider.finishSaveMethod(ctx(":finish"), operation.checkoutRef) : await provider.startSaveMethod(ctx(":start"), links);
      case "hold":
      case "charge": {
        const intent = operation.kind;
        if (operation.checkoutRef) return await provider.finishCheckout(ctx(":finish"), operation.checkoutRef, intent);
        const description = await describe(operation);
        if (operation.viaCheckout) return await provider.startCheckout(ctx(":start"), { intent, amount: operation.amount, description, saveMethod: operation.saveMethod }, links);
        const [method] = await db.select({ token: paymentMethods.providerRef }).from(paymentMethods).where(eq(paymentMethods.id, operation.methodId!));
        return intent === "hold" ? await provider.hold(ctx(""), method!.token, operation.amount, description, links) : await provider.charge(ctx(""), method!.token, operation.amount, description, links);
      }
      case "capture":
        return await provider.capture(ctx(""), await refOf(operation.parentId), operation.amount);
      case "release":
        return await provider.release(ctx(""), await refOf(operation.parentId));
      case "refund":
        return await provider.refund(ctx(""), await refOf(operation.parentId), operation.amount);
      default:
        throw new Error(`Unknown operation kind ${operation.kind}`);
    }
  } catch (error) {
    // An adapter sorts the failures it expects; anything else may or may not have reached the provider.
    return { kind: "unknown", message: error instanceof Error ? error.message : String(error) };
  }
}

/** Make the call and record the answer; a call that never left is tried once more right away. */
export async function run(id: string): Promise<Operation> {
  const operation = await getOperation(id);
  let outcome = await callProvider(operation);
  if (outcome.kind === "retryable") outcome = await callProvider(operation);
  await applyResult(id, outcome);
  return getOperation(id);
}

// ── Recording results ────────────────────────────────────────────────────────

/**
 * Record what the provider said about an operation, and what follows from it. A result for an operation
 * that already succeeded changes nothing, so every path may call this safely. A success reported for one
 * Setti had given up on isn't dropped: it's marked for review, because money may have moved.
 */
export async function applyResult(id: string, outcome: Outcome): Promise<void> {
  const followUps: Array<() => Promise<unknown>> = [];
  await db.transaction(async (tx) => {
    const [{ projectId }] = await tx.select({ projectId: paymentOperations.projectId }).from(paymentOperations).where(eq(paymentOperations.id, id)) as [{ projectId: string }];
    await lockProject(tx, projectId);
    const [operation] = await tx.select().from(paymentOperations).where(eq(paymentOperations.id, id));
    if (!operation || operation.status === "succeeded") return;
    const now = new Date();
    if (operation.status === "failed") {
      if (outcome.kind === "done" && outcome.reported.status === "succeeded") {
        await tx.update(paymentOperations).set({ status: "needs_review", failureMessage: "The payment provider reported this as done after Setti had stopped waiting for it. Check it in the provider's dashboard.", updatedAt: now })
          .where(eq(paymentOperations.id, id));
      }
      return;
    }

    if (outcome.kind === "done") {
      const reported = outcome.reported;
      const succeeded = reported.status === "succeeded";
      let methodId = operation.methodId;
      if (reported.method && (operation.kind === "save_method" || operation.saveMethod)) {
        await tx.insert(paymentMethods).values({
          studioId: operation.studioId, projectId, userId: operation.requestedBy, provider: operation.provider, providerRef: reported.method.token,
          kind: reported.method.kind, label: reported.method.label, statement: SAVE_METHOD_STATEMENT, operationId: operation.id,
        }).onConflictDoNothing();
        const [saved] = await tx.select({ id: paymentMethods.id }).from(paymentMethods).where(eq(paymentMethods.operationId, operation.id));
        methodId = saved!.id;
      }
      // A provider that doesn't say when a hold lapses gets its declared number of days (decision 50).
      const days = providerNamed(operation.provider).capabilities.hold?.days ?? 0;
      const expiresAt = reported.expiresAt ?? operation.expiresAt ?? (operation.kind === "hold" && succeeded ? new Date(now.getTime() + days * 86_400_000) : null);
      await tx.update(paymentOperations).set({
        status: reported.status, methodId, expiresAt,
        providerRef: reported.ref ?? operation.providerRef, checkoutRef: reported.checkoutRef ?? operation.checkoutRef,
        buyerData: reported.status === "needs_buyer" ? (reported.buyerData ?? operation.buyerData) : null,
        fee: reported.fee ?? operation.fee, net: reported.net ?? operation.net,
        failureCode: null, failureMessage: null, updatedAt: now, completedAt: succeeded ? now : null,
      }).where(eq(paymentOperations.id, id));
      if (succeeded) await settle(tx, operation, followUps);
    } else if (outcome.kind === "rejected") {
      await tx.update(paymentOperations).set({
        status: "failed", failureCode: outcome.code, failureMessage: outcome.message, buyerData: null,
        endedAt: now, endReason: "failed", updatedAt: now, completedAt: now,
      }).where(eq(paymentOperations.id, id));
      // What it claimed can be paid another way.
      await tx.update(paymentRequests).set({ operationId: null }).where(and(eq(paymentRequests.operationId, id), isNull(paymentRequests.paidAt)));
    } else {
      // unknown: sent, answer lost. retryable: never sent. Either way it stays open for reconcile.
      await tx.update(paymentOperations).set({ status: outcome.kind === "unknown" ? "unknown" : "pending", failureMessage: outcome.message, updatedAt: now })
        .where(eq(paymentOperations.id, id));
    }
  });
  for (const next of followUps) await next();
}

/** What a success means beyond the operation itself. */
async function settle(tx: Tx, operation: Operation, followUps: Array<() => Promise<unknown>>) {
  const end = (parentId: string, reason: string) => tx.update(paymentOperations).set({ endedAt: new Date(), endReason: reason })
    .where(and(eq(paymentOperations.id, parentId), isNull(paymentOperations.endedAt)));

  switch (operation.kind) {
    case "capture":
      // Every capture is final: the rest of the hold is released with it (decision 53).
      await end(operation.parentId!, "captured");
      return;
    case "release":
      await end(operation.parentId!, "released");
      return;
    case "charge":
      await tx.update(paymentRequests).set({ paidAt: new Date() }).where(eq(paymentRequests.operationId, operation.id));
      return;
    case "refund": {
      // A product charged in place of a hold (no holds with this provider) ends once all of it is back.
      const [parent] = await tx.select().from(paymentOperations).where(eq(paymentOperations.id, operation.parentId!));
      if (!parent?.itemId) return;
      // This refund is already marked succeeded, so the sum includes it.
      const [{ refunded }] = await tx.select({ refunded: sql<number>`coalesce(sum(${paymentOperations.amount}), 0)::bigint` }).from(paymentOperations)
        .where(and(eq(paymentOperations.parentId, parent.id), eq(paymentOperations.kind, "refund"), eq(paymentOperations.status, "succeeded"))) as [{ refunded: number }];
      if (Number(refunded) >= parent.amount) await end(parent.id, "refunded");
      return;
    }
    case "hold": {
      if (!operation.parentId) return;
      // A renewal (decision 50): the old hold ends, the new one takes its place, and the old money is let go.
      const [old] = await tx.select().from(paymentOperations).where(eq(paymentOperations.id, operation.parentId));
      const stillHeld = old && old.endedAt === null && old.status === "succeeded";
      await end(operation.parentId, "replaced");
      await tx.update(paymentOperations).set({ slot: "live" }).where(eq(paymentOperations.id, operation.id));
      if (!stillHeld) return;
      // The release is written in this same transaction, so it survives a crash before it's sent (reconcile sends it then).
      const allocations = await tx.select().from(paymentAllocations).where(eq(paymentAllocations.operationId, old.id));
      const release = await insertOperation(tx, {
        studioId: old.studioId, projectId: old.projectId, kind: "release", provider: old.provider, methodId: old.methodId, parentId: old.id,
        amount: old.amount, currency: old.currency, reason: "renewed", requestedBy: operation.requestedBy,
      }, allocations.map(({ itemId, nodeKey, itemName, itemType, nodeLabel, method, amount, versionNumber, basisAmount }) => ({ itemId, nodeKey, itemName, itemType, nodeLabel, method, amount, versionNumber, basisAmount })));
      followUps.push(() => run(release.id));
      return;
    }
  }
}

/** Mark an open operation for a person to check, under the lock and only if nothing else settled it meanwhile. */
async function markForReview(id: string, message: string) {
  await db.transaction(async (tx) => {
    const [{ projectId }] = await tx.select({ projectId: paymentOperations.projectId }).from(paymentOperations).where(eq(paymentOperations.id, id)) as [{ projectId: string }];
    await lockProject(tx, projectId);
    await tx.update(paymentOperations).set({ status: "needs_review", failureMessage: message, updatedAt: new Date() })
      .where(and(eq(paymentOperations.id, id), inArray(paymentOperations.status, ["pending", "processing", "unknown", "needs_review"])));
  });
}

/**
 * The studio says an operation under review never happened (they checked the provider's dashboard).
 * It fails like a refusal: claimed requests are freed, a hold's place is free again.
 */
export async function resolveAsNotDone(projectId: string, id: string): Promise<boolean> {
  const [operation] = await db.select().from(paymentOperations).where(and(eq(paymentOperations.id, id), eq(paymentOperations.projectId, projectId)));
  if (!operation || operation.status !== "needs_review") return false;
  await db.update(paymentOperations).set({ status: "unknown" }).where(and(eq(paymentOperations.id, id), eq(paymentOperations.status, "needs_review")));
  await applyResult(id, { kind: "rejected", code: "MARKED_NOT_DONE", message: "Checked by the studio: this didn't happen at the payment provider." });
  return true;
}

// ── Finishing what the client approved ───────────────────────────────────────

/**
 * Whether the money an operation would take is still what the latest signed version owes (decision 47).
 * Asked again before finishing an approval, because a version can be signed while the client is away.
 */
async function stillOwed(operation: Operation, owes: OwedCheck): Promise<boolean> {
  if (operation.kind !== "hold" && operation.kind !== "charge") return true;
  const allocations = await db.select().from(paymentAllocations).where(eq(paymentAllocations.operationId, operation.id));
  return owes(operation.studioId, operation.projectId, allocations);
}

/** Supplied by the payment rules: is each of these parts still owed, at the amount it was booked against? */
export type OwedCheck = (studioId: string, projectId: string, allocations: Allocation[]) => Promise<boolean>;

/**
 * Finish an operation waiting for the client's approval. If what it would collect is no longer owed,
 * it's only looked up: money a provider already took at approval is recorded (and then shows as
 * changed), and an approval with no money behind it is called off without completing it.
 */
export async function finishApproval(operation: Operation, owes: OwedCheck): Promise<void> {
  // Take it: waiting → pending, only if still waiting. The client coming back and the page's own check
  // can arrive together; only the one that takes it calls the provider.
  const [taken] = await db.update(paymentOperations).set({ status: "pending", updatedAt: new Date() })
    .where(and(eq(paymentOperations.id, operation.id), eq(paymentOperations.status, "needs_buyer"))).returning({ id: paymentOperations.id });
  if (!taken) return;
  if (await stillOwed(operation, owes)) {
    await applyResult(operation.id, await callProvider(operation));
    return;
  }
  const now = await safely(() => providerNamed(operation.provider).lookup("checkout", operation.checkoutRef!));
  if (now.kind === "done" && now.reported.status === "succeeded") await applyResult(operation.id, now);
  else await applyResult(operation.id, { kind: "rejected", code: "PROJECT_CHANGED", message: "The project changed before this was approved, so it wasn't completed." });
}

/**
 * The client stopped approving (left the provider's page, closed the dialog). The provider is asked
 * first: an approval that went through anyway is recorded; otherwise it's called off and what it
 * claimed is free again.
 */
export async function cancelApproval(operation: Operation): Promise<void> {
  const [taken] = await db.update(paymentOperations).set({ status: "pending", updatedAt: new Date() })
    .where(and(eq(paymentOperations.id, operation.id), eq(paymentOperations.status, "needs_buyer"))).returning({ id: paymentOperations.id });
  if (!taken) return;
  const what = operation.kind === "save_method" ? "setup" : "checkout";
  const now = operation.checkoutRef ? await safely(() => providerNamed(operation.provider).lookup(what, operation.checkoutRef!)) : null;
  if (now?.kind === "done" && now.reported.status === "succeeded") await applyResult(operation.id, now);
  else await applyResult(operation.id, { kind: "rejected", code: "CANCELLED", message: "The client left without approving." });
}

/** A provider call that may throw (a network error in a lookup) as an outcome. */
async function safely(call: () => Promise<Outcome | null>): Promise<Outcome> {
  try {
    return (await call()) ?? { kind: "unknown", message: "The provider can't be asked about this." };
  } catch (error) {
    return { kind: "unknown", message: error instanceof Error ? error.message : String(error) };
  }
}

// ── Reconciling ──────────────────────────────────────────────────────────────

const LOOKUP: Record<string, Lookup> = { save_method: "setup", hold: "hold", charge: "payment", capture: "payment", refund: "refund", release: "hold" };


/**
 * Bring a project's open operations up to date with the provider (decisions 49–51): holds past their
 * days end; waiting approvals are finished or, after long enough, called off once the provider confirms
 * nothing was approved; processing payments are looked up; answers lost mid-call are asked again with
 * the same keys while the provider still honors them, and looked up after that. What can't be found is
 * marked for review and never guessed. One operation failing to check never stops the others.
 */
export async function reconcile(projectId: string, owes: OwedCheck): Promise<void> {
  await endExpiredHolds(db, projectId);

  const open = await db.select().from(paymentOperations)
    .where(and(eq(paymentOperations.projectId, projectId), inArray(paymentOperations.status, ["pending", "processing", "needs_buyer", "unknown", "needs_review"])));
  for (const operation of open) {
    try {
      await reconcileOne(operation, owes);
    } catch (error) {
      console.error(`payments: couldn't check operation ${operation.id}`, error);
    }
  }
}

async function reconcileOne(operation: Operation, owes: OwedCheck) {
  const now = Date.now();
  const quiet = now - operation.updatedAt.getTime();
  if (operation.status === "pending" && quiet < STALE_MS) return; // a call is still on its way
  const provider = providerNamed(operation.provider);

  if (operation.status === "needs_buyer") {
    if (!operation.checkoutRef || quiet < APPROVAL_GRACE_MS) return; // the client may be approving right now
    const before = await getOperation(operation.id);
    await finishApproval(before, owes);
    const after = await getOperation(operation.id);
    // Still waiting after hours: the provider confirms nothing was approved, so call it off and free what it claimed.
    if (after.status === "needs_buyer" && now - operation.createdAt.getTime() > ABANDONED_MS) {
      await applyResult(operation.id, { kind: "rejected", code: "ABANDONED", message: "The approval was never finished." });
    }
    return;
  }

  const withinWindow = now - operation.createdAt.getTime() < provider.capabilities.idempotencyHours * 3_600_000;
  let outcome: Outcome;
  if (operation.kind === "release") {
    // A release has no object of its own: ask about the hold it was letting go of.
    if (withinWindow && operation.status !== "needs_review") outcome = await callProvider(operation);
    else {
      const held = await safely(async () => provider.lookup("hold", await refOf(operation.parentId)));
      outcome = held.kind === "rejected" && held.code === ENDED ? { kind: "done", reported: { status: "succeeded" } }
        : held.kind === "done" ? { kind: "rejected", code: "NOT_RELEASED", message: "The hold is still in place at the provider." } : held;
    }
  } else if (operation.providerRef && !provider.capabilities.lookups) return; // this provider tells through notifications only
  else if (operation.providerRef) outcome = await safely(() => provider.lookup(LOOKUP[operation.kind]!, operation.providerRef!));
  else if (withinWindow && operation.status !== "needs_review") outcome = await callProvider(operation);
  else outcome = await safely(() => provider.findByReference(LOOKUP[operation.kind]!, operation.id));

  const notFound = outcome.kind === "unknown" || (outcome.kind === "rejected" && outcome.code === NOT_FOUND);
  if (notFound && !withinWindow) await markForReview(operation.id, "The payment provider has no record of this, and it's too late to send it again safely. Check the provider's dashboard.");
  else if (!(notFound && operation.status === "needs_review")) await applyResult(operation.id, outcome);
}

/** Projects with money still moving or holds that may have run out: what the background check visits. */
export async function projectsToReconcile(): Promise<Array<{ studioId: string; projectId: string }>> {
  return db.selectDistinct({ studioId: paymentOperations.studioId, projectId: paymentOperations.projectId }).from(paymentOperations)
    .where(sql`${paymentOperations.status} IN ('pending', 'processing', 'needs_buyer', 'unknown', 'needs_review') OR (${paymentOperations.kind} = 'hold' AND ${paymentOperations.endedAt} IS NULL AND ${paymentOperations.status} = 'succeeded' AND ${paymentOperations.expiresAt} < now())`);
}

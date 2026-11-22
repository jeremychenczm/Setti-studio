import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { z } from "zod";
import { DEFAULT_PAYMENT_TERMS, type SettlementPart, type SettlementPreview, type SettlementRecord, type SettleInput, type KeptReason, type CaptureInput, type CheckoutStart, type ClientPayments, type ItemType, type NodeRef, type PayWithSaved, type RefundInput, type RequestPayments, type StartCheckout, type ProjectPayments, type UpdateItem } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { AppError, badRequest, conflict, notFound } from "../../shared/errors.js";
import { latestSigned, type ClientViewer } from "../portal/index.js";
import { getProject } from "../projects/index.js";
import { cancelApproval, endExpiredHolds, finishApproval, getOperation, IN_FLIGHT, insertOperation, lockProject, reconcile, resolveAsNotDone, run, type NewAllocation, type Operation, type OwedCheck, type Tx } from "./operations.js";
import { currentProvider, providerNamed, type PaymentProvider } from "./providers/index.js";
import { paymentAllocations, paymentMethods, paymentOperations, paymentRequests, paymentSettlements, paymentSettlementSteps } from "./schema.js";
import type { SettlementStep } from "./settlement.js";
import { history, nodeId, projectState, type NodeFacts, type ProjectRecords, type StepRow } from "./state.js";

type Reader = Pick<Tx, "select">;

async function records(studioId: string, projectId: string, reader: Reader = db): Promise<ProjectRecords> {
  const [signed, operations, allocations, requests, methods, steps] = await Promise.all([
    latestSigned(studioId, projectId),
    reader.select().from(paymentOperations).where(and(eq(paymentOperations.studioId, studioId), eq(paymentOperations.projectId, projectId)))
      .orderBy(asc(paymentOperations.createdAt), asc(paymentOperations.id)),
    reader.select({ allocation: paymentAllocations }).from(paymentAllocations).innerJoin(paymentOperations, eq(paymentOperations.id, paymentAllocations.operationId))
      .where(and(eq(paymentAllocations.studioId, studioId), eq(paymentOperations.projectId, projectId))).then((rows) => rows.map((row) => row.allocation)),
    reader.select().from(paymentRequests).where(and(eq(paymentRequests.studioId, studioId), eq(paymentRequests.projectId, projectId))).orderBy(asc(paymentRequests.requestedAt)),
    reader.select().from(paymentMethods).where(and(eq(paymentMethods.studioId, studioId), eq(paymentMethods.projectId, projectId))).orderBy(asc(paymentMethods.createdAt)),
    reader.select({ step: paymentSettlementSteps, versionNumber: paymentSettlements.versionNumber, settlementStatus: paymentSettlements.status }).from(paymentSettlementSteps)
      .innerJoin(paymentSettlements, eq(paymentSettlements.id, paymentSettlementSteps.settlementId))
      .where(and(eq(paymentSettlements.studioId, studioId), eq(paymentSettlements.projectId, projectId))).orderBy(asc(paymentSettlementSteps.createdAt), asc(paymentSettlementSteps.id))
      .then((rows) => rows.map((row) => ({ ...row.step, versionNumber: row.versionNumber, settlementStatus: row.settlementStatus }))),
  ]);
  return { signed, operations, allocations, requests, methods, steps };
}

type State = ReturnType<typeof projectState>;

/** Run `work` holding the project's payment lock, against records read after taking it. */
const locked = <T>(studioId: string, projectId: string, work: (tx: Tx, state: State, data: ProjectRecords) => Promise<T>) =>
  db.transaction(async (tx) => {
    await lockProject(tx, projectId);
    await endExpiredHolds(tx, projectId);
    const data = await records(studioId, projectId, tx);
    return work(tx, projectState(data), data);
  });

function partOf(state: State, ref: NodeRef): NodeFacts {
  const fact = state.facts.get(nodeId(ref.itemId, ref.nodeKey));
  if (!fact) throw notFound("That payment isn't part of this project.");
  return fact;
}

const name = (fact: NodeFacts) => `${fact.node.label} for ${fact.node.itemName}`;
const changedSincePayment = (fact: NodeFacts) => conflict(`${name(fact)} changed after it was paid. Settle the changes from the latest signed version first.`);

/**
 * Money the studio moves by hand (a release, a refund) only on a part in line with the latest signed
 * version: one an unfinished settlement is working on, or whose amount a newer version changed, is
 * settled instead, or its basis would go stale (M5; S2 review #5). A part no longer owed may be let go
 * by hand: that's part of what settling it does.
 */
function notWhileSettling(data: ProjectRecords, fact: NodeFacts) {
  const finished = (step: StepRow) => step.doneAt !== null || data.operations.some((operation) => operation.id === step.operationId && operation.status === "succeeded");
  const settling = data.steps.some((step) => step.itemId === fact.node.itemId && step.nodeKey === fact.node.nodeKey && step.settlementStatus === "settling" && step.retriedAt === null && !finished(step));
  if (settling) throw conflict(`${name(fact)} is being settled. Retry the settlement's steps that didn't go through instead.`);
  if (fact.node.state === "changed" && fact.owed) throw changedSincePayment(fact);
}

/** Where a part's money is booked: against what the latest signed version owes, or what an earlier payment was based on. */
function allocation(fact: NodeFacts, amount: number, basedOn?: { versionNumber: number; basisAmount: number }): NewAllocation {
  const basis = basedOn ?? { versionNumber: fact.owed!.versionNumber, basisAmount: fact.owed!.amount };
  return { itemId: fact.node.itemId, nodeKey: fact.node.nodeKey, itemName: fact.node.itemName, itemType: fact.node.itemType, nodeLabel: fact.node.label, method: fact.node.method, amount, ...basis };
}

/**
 * What a release or refund by hand is booked against: the latest signed version's amount, so a part let
 * go in full stays let go in that version and is asked for again only in a newer one (S2 review #1, #2).
 * A part no longer owed keeps its basis.
 */
const bookedNow = (fact: NodeFacts) => (fact.owed
  ? { versionNumber: fact.owed.versionNumber, basisAmount: fact.owed.amount }
  : { versionNumber: fact.basis!.versionNumber, basisAmount: fact.basis!.amount });

/** The operation an Idempotency-Key already started (decision 45), if any. */
async function byClientKey(tx: Reader, studioId: string, key: string) {
  const [row] = await tx.select().from(paymentOperations).where(and(eq(paymentOperations.studioId, studioId), eq(paymentOperations.clientKey, key)));
  return row;
}

/** Each part still owed by the latest signed version, approved, at the amount the money was booked against (decision 47). */
const owes: OwedCheck = async (studioId, projectId, allocations) => {
  const signed = await latestSigned(studioId, projectId);
  if (!signed || signed.snapshot.format !== 2) return false;
  return allocations.every((part) => {
    const node = signed.snapshot.items.find((item) => item.itemId === part.itemId)?.payment?.nodes.find((entry) => entry.key === part.nodeKey);
    return signed.approved.has(part.itemId) && node?.amount === part.basisAmount;
  });
};

/** Check a project's open payments against their providers, then move its settlements on (the background check uses this too). */
export async function reconcileProject(projectId: string) {
  await reconcile(projectId, owes);
  await advanceSettlements(projectId);
}

/** Pages check at most this often per project; every open tab polling must not mean a provider call each time. */
const CHECK_EVERY_MS = Number(process.env.PAYMENTS_CHECK_EVERY_MS ?? 15_000);
const lastChecked = new Map<string, number>();
async function checkSoon(projectId: string) {
  const now = Date.now();
  if (now - (lastChecked.get(projectId) ?? 0) < CHECK_EVERY_MS) return;
  lastChecked.set(projectId, now);
  await reconcileProject(projectId);
}

/** A refusal from the provider, said plainly; the attempt is in the history either way. */
function refused(operation: Operation, who: "studio" | "client") {
  if (operation.status !== "failed") return;
  throw who === "client"
    ? new AppError(402, "payment_failed", "The payment provider didn't accept this. Try again, or use another way to pay.")
    : new AppError(502, "provider_refused", `The payment provider refused this: ${operation.failureMessage ?? "no reason given"}${operation.failureCode ? ` (${operation.failureCode})` : ""}.`);
}

// ── The studio's side ────────────────────────────────────────────────────────

export async function projectPayments(studioId: string, projectId: string): Promise<ProjectPayments> {
  const project = await getProject(studioId, projectId); // 404 unless it's this studio's project
  await checkSoon(projectId);
  const data = await records(studioId, projectId);
  const state = projectState(data);
  return {
    currency: data.signed?.snapshot.currency ?? project.currency,
    version: data.signed && { number: data.signed.number, collectable: state.collectable },
    nodes: state.nodes, summary: state.summary, operations: history(data, false),
    holds: currentProvider().capabilities.hold !== null,
  };
}

/** Ask the client to pay these parts of their schedules. */
export async function requestPayments(studioId: string, projectId: string, userId: string, { nodes }: RequestPayments): Promise<ProjectPayments> {
  await getProject(studioId, projectId);
  await locked(studioId, projectId, async (tx, state) => {
    for (const ref of nodes) {
      const fact = partOf(state, ref);
      if (fact.node.state === "requested") continue;
      if (fact.node.state !== "ready") {
        const why = fact.node.method === "hold" ? "is held when the client approves it, not requested" : fact.node.state === "not_due" ? "isn't approved in the latest signed version" : "isn't waiting to be requested";
        throw badRequest(`${name(fact)} ${why}.`);
      }
      // A ready part's open request asked for an amount that's no longer owed: the new one replaces it.
      if (fact.openRequest && !fact.openRequest.operationId) await tx.update(paymentRequests).set({ cancelledAt: new Date() }).where(eq(paymentRequests.id, fact.openRequest.id));
      await tx.insert(paymentRequests).values({
        studioId, projectId, itemId: fact.node.itemId, nodeKey: fact.node.nodeKey, itemName: fact.node.itemName, nodeLabel: fact.node.label,
        amount: fact.owed!.amount, versionNumber: fact.owed!.versionNumber, requestedBy: userId,
      });
    }
  });
  return projectPayments(studioId, projectId);
}

export async function cancelRequest(studioId: string, projectId: string, id: string): Promise<ProjectPayments> {
  await getProject(studioId, projectId);
  await locked(studioId, projectId, async (tx, state) => {
    const [request] = await tx.select().from(paymentRequests)
      .where(and(eq(paymentRequests.studioId, studioId), eq(paymentRequests.projectId, projectId), eq(paymentRequests.id, id), isNull(paymentRequests.paidAt), isNull(paymentRequests.cancelledAt)));
    if (!request) throw notFound("That request isn't open.");
    if (request.operationId) throw conflict("The client is paying this right now. Wait for it to finish.");
    // Settling counted the difference as asked for; withdrawing it would waive it with no record (S2 review #4).
    if (request.difference && request.versionNumber === state.versionNumber) throw conflict(`This asks for what version ${request.versionNumber} added, as part of settling it, so it can't be withdrawn.`);
    await tx.update(paymentRequests).set({ cancelledAt: new Date() }).where(eq(paymentRequests.id, id));
  });
  return projectPayments(studioId, projectId);
}

/**
 * Write the operation for a request, or find the one its Idempotency-Key already wrote. Only the request
 * that wrote it calls the provider: a repeat of the key (a double click, a retry while the first is
 * still on its way) just reports where it stands, so the provider is never called twice at once.
 */
async function startOnce(studioId: string, projectId: string, key: string, plan: (tx: Tx, state: State, data: ProjectRecords) => Promise<Operation | Operation[]>) {
  const { operations, created } = await locked(studioId, projectId, async (tx, state, data) => {
    const existing = await byClientKey(tx, studioId, key);
    if (existing) return { operations: [existing], created: false };
    const planned = await plan(tx, state, data);
    return { operations: Array.isArray(planned) ? planned : [planned], created: true };
  });
  if (!created) return getOperation(operations[0]!.id);
  const results: Operation[] = [];
  for (const operation of operations) results.push(await run(operation.id));
  return results.find((result) => result.status === "failed") ?? results[0]!;
}

/** Start one money move for the studio, or report the one this Idempotency-Key already started. */
async function studioMove(studioId: string, projectId: string, key: string, plan: (tx: Tx, state: State, data: ProjectRecords) => Promise<Operation | Operation[]>) {
  await getProject(studioId, projectId);
  refused(await startOnce(studioId, projectId, key, plan), "studio");
  return projectPayments(studioId, projectId);
}

/** The product was ordered: charge its hold, all or less; the rest of the hold is released (decisions 43, 53). */
export function capture(studioId: string, projectId: string, userId: string, input: z.output<typeof CaptureInput>, key: string) {
  return studioMove(studioId, projectId, key, async (tx, state) => {
    const fact = partOf(state, input);
    if (fact.node.state === "changed") throw changedSincePayment(fact);
    if (fact.node.state !== "held" || !fact.liveHold) throw badRequest(`${name(fact)} isn't held, so there's nothing to charge.`);
    if (input.amount > fact.node.chargeable) throw badRequest(`You can charge at most ${fact.node.chargeable < fact.node.held ? "what the latest signed version owes" : "the amount held"} for ${name(fact)}.`);
    if (input.amount < fact.node.chargeable && input.reason === "full") throw badRequest("Say why you're charging less than the hold: the rest is released and can't be charged later.");
    const hold = fact.liveHold;
    return insertOperation(tx, {
      studioId, projectId, kind: "capture", provider: hold.provider, methodId: hold.methodId, parentId: hold.id, amount: input.amount, currency: hold.currency,
      reason: input.reason, clientKey: key, requestedBy: userId,
    }, [allocation(fact, input.amount)]);
  });
}

/** Let go of a hold. With a provider that charged instead of holding, that's a refund of the whole part. */
export function release(studioId: string, projectId: string, userId: string, ref: NodeRef, key: string) {
  return studioMove(studioId, projectId, key, async (tx, state, data) => {
    const fact = partOf(state, ref);
    notWhileSettling(data, fact);
    if (fact.node.state === "in_progress") throw conflict(`Money on ${name(fact)} is still moving. Wait for it to finish, then release.`);
    const hold = fact.liveHold;
    if (hold) {
      return insertOperation(tx, {
        studioId, projectId, kind: "release", provider: hold.provider, methodId: hold.methodId, parentId: hold.id, amount: fact.node.held, currency: hold.currency,
        reason: "studio", clientKey: key, requestedBy: userId,
      }, [allocation(fact, fact.node.held, bookedNow(fact))]);
    }
    // Charged in place of a hold: everything paid on the part comes back, a difference paid later too (S2 review #2).
    if (!fact.payments.some((payment) => payment.operation.itemId !== null && payment.refundable > 0)) throw badRequest(`Nothing is held for ${name(fact)}.`);
    const refunds: Operation[] = [];
    for (const [index, piece] of refundPieces(fact, fact.node.refundable).entries()) {
      refunds.push(await insertOperation(tx, {
        studioId, projectId, kind: "refund", provider: piece.operation.provider, methodId: piece.operation.methodId, parentId: piece.operation.id,
        amount: piece.amount, currency: piece.operation.currency, reason: "cancelled", clientKey: index ? `${key}:${index}` : key, requestedBy: userId,
      }, [allocation(fact, piece.amount, bookedNow(fact))]));
    }
    return refunds;
  });
}

/**
 * Hold the part again with the same payment method: before the hold runs out, or after (decisions 46,
 * 50). The new hold goes in first; only when it's in place does the old one end and get released.
 */
export function renew(studioId: string, projectId: string, userId: string, ref: NodeRef, key: string) {
  return studioMove(studioId, projectId, key, async (tx, state) => {
    const fact = partOf(state, ref);
    if (fact.node.state === "changed") throw changedSincePayment(fact);
    const source = fact.liveHold ?? fact.expiredHold;
    if (!source || !fact.owed || !["held", "due"].includes(fact.node.state)) throw badRequest(`There's no hold to renew for ${name(fact)}.`);
    const provider = providerNamed(source.provider);
    if (!provider.capabilities.hold) throw badRequest("This payment provider can't hold money.");
    const [method] = source.methodId ? await tx.select().from(paymentMethods).where(eq(paymentMethods.id, source.methodId)) : [];
    if (!method || method.removedAt) throw badRequest(`The payment method that held ${name(fact)} was removed. Ask the client to authorize the hold again.`);
    return insertOperation(tx, {
      studioId, projectId, kind: "hold", provider: source.provider, methodId: method.id, parentId: source.id, amount: fact.owed.amount, currency: source.currency,
      itemId: fact.node.itemId, nodeKey: fact.node.nodeKey, slot: fact.liveHold ? "renewing" : "live", reason: "renewal", clientKey: key, requestedBy: userId,
    }, [allocation(fact, fact.owed.amount)]);
  });
}

/** Give money back from what a part was charged; never more than is left to refund, counting refunds still moving (decision 45). */
export function refund(studioId: string, projectId: string, userId: string, input: z.output<typeof RefundInput>, key: string) {
  return studioMove(studioId, projectId, key, async (tx, state, data) => {
    const fact = partOf(state, input);
    notWhileSettling(data, fact);
    if (input.amount > fact.node.refundable) throw badRequest(fact.node.refundable === 0 ? `There's nothing left to refund for ${name(fact)}.` : `You can refund at most what's left for ${name(fact)}.`);
    const from = [...fact.payments].sort((a, b) => b.refundable - a.refundable)[0]!;
    if (input.amount > from.refundable) throw badRequest(`${name(fact)} was paid in parts; refund at most one payment's worth at a time.`);
    return insertOperation(tx, {
      studioId, projectId, kind: "refund", provider: from.operation.provider, methodId: from.operation.methodId, parentId: from.operation.id,
      amount: input.amount, currency: from.operation.currency, reason: input.reason, clientKey: key, requestedBy: userId,
    }, [allocation(fact, input.amount, bookedNow(fact))]);
  });
}

// ── The client's side ────────────────────────────────────────────────────────

export async function clientPayments(client: ClientViewer): Promise<ClientPayments> {
  const project = await getProject(client.studioId, client.projectId);
  await checkSoon(client.projectId);
  const data = await records(client.studioId, client.projectId);
  const state = projectState(data);
  const provider = currentProvider();
  const own = (userId: string) => userId === client.userId;
  return {
    currency: data.signed?.snapshot.currency ?? project.currency,
    version: data.signed && { number: data.signed.number, collectable: state.collectable },
    toHold: [...state.facts.values()].filter((fact) => fact.node.state === "due" || confirmsHold(fact))
      .map(({ node }) => ({ itemId: node.itemId, nodeKey: node.nodeKey, itemName: node.itemName, amount: node.amount!, replaces: node.state === "due" ? null : node.held })),
    requested: data.requests.filter((request) => !request.paidAt && !request.cancelledAt && !request.operationId && state.facts.get(nodeId(request.itemId, request.nodeKey))?.node.state === "requested")
      .map((request) => ({ id: request.id, itemId: request.itemId, nodeKey: request.nodeKey, itemName: request.itemName, label: request.nodeLabel, amount: request.amount, requestedAt: request.requestedAt.toISOString() })),
    open: data.operations.filter((operation) => (own(operation.requestedBy) || data.methods.some((method) => method.id === operation.methodId && own(method.userId))) && ["needs_buyer", "processing", "unknown", "needs_review"].includes(operation.status))
      .map((operation) => ({ operationId: operation.id, provider: operation.provider, kind: operation.kind as ClientPayments["open"][number]["kind"], status: operation.status as ClientPayments["open"][number]["status"], amount: operation.amount, checkout: (operation.buyerData as Record<string, unknown> | null) ?? null })),
    nodes: state.nodes.map((node) => ({ ...node, note: null })),
    methods: data.methods.filter((method) => own(method.userId) && !method.removedAt)
      .map((method) => ({ id: method.id, kind: method.kind as "wallet" | "card" | "bank", label: method.label, createdAt: method.createdAt.toISOString() })),
    operations: history({
      ...data,
      operations: data.operations.filter((operation) => operation.kind !== "save_method" || own(operation.requestedBy)),
      methods: data.methods.filter((method) => own(method.userId)),
    }, true),
    checkout: { provider: provider.name, settings: provider.checkoutSettings() },
    savesMethods: provider.capabilities.savedMethods,
    holds: provider.capabilities.hold !== null,
    settlements: settlementRecords(data, state, await settlementsOf(client.studioId, client.projectId), true),
  };
}

/** A hold a settlement couldn't move to the new amount: the client holds the new amount, and the old one is then let go (decision 57). */
const confirmsHold = (fact: NodeFacts) => fact.node.state === "changed" && fact.reholdFailed && fact.owed !== null;

const started = (operation: Operation): CheckoutStart => ({ operationId: operation.id, provider: operation.provider, data: (operation.buyerData as Record<string, unknown> | null) ?? {} });

/** Begin something the client approves with the provider; the same Idempotency-Key returns the same start. */
async function clientStart(client: ClientViewer, key: string, plan: (tx: Tx, state: State, currency: string) => Promise<Operation>): Promise<CheckoutStart> {
  const project = await getProject(client.studioId, client.projectId);
  const now = await startOnce(client.studioId, client.projectId, key, (tx, state) => plan(tx, state, project.currency));
  refused(now, "client");
  if (now.status === "pending") throw conflict("This is still starting. Try again in a moment.");
  if (now.status !== "needs_buyer") throw new AppError(502, "provider_unavailable", "The payment provider didn't answer. Try again in a moment.");
  return started(now);
}

/** The provider takes this currency, or nothing starts. */
function takes(provider: PaymentProvider, currency: string) {
  if (!provider.capabilities.currencies.includes(currency)) throw badRequest(`The payment provider doesn't take ${currency}.`);
}

/** Save a payment method for this project (decision 44). No money moves until it's used. */
export async function startSaveMethod(client: ClientViewer, key: string) {
  const provider = currentProvider();
  takes(provider, (await getProject(client.studioId, client.projectId)).currency);
  if (!provider.capabilities.savedMethods) throw badRequest("Payment methods can't be saved with this payment provider. Pay each item as it comes up instead.");
  return clientStart(client, key, (tx, _state, currency) => insertOperation(tx, {
    studioId: client.studioId, projectId: client.projectId, kind: "save_method", provider: provider.name, viaCheckout: true, amount: 0, currency,
    clientKey: key, requestedBy: client.userId,
  }, []));
}

/** Pay requested parts, or hold one product, through the provider's checkout. */
export async function startCheckout(client: ClientViewer, input: z.output<typeof StartCheckout>, key: string) {
  const provider = currentProvider();
  takes(provider, (await getProject(client.studioId, client.projectId)).currency);
  const saveMethod = input.saveMethod && provider.capabilities.savedMethods;
  return clientStart(client, key, async (tx, state, currency) => {
    if (input.target.kind === "requests") {
      const { amount, allocations } = await claimable(tx, client, state, input.target.requestIds);
      const operation = await insertOperation(tx, {
        studioId: client.studioId, projectId: client.projectId, kind: "charge", provider: provider.name, viaCheckout: true, saveMethod, amount, currency,
        clientKey: key, requestedBy: client.userId,
      }, allocations);
      await claim(tx, operation.id, input.target.requestIds);
      return operation;
    }
    const fact = partOf(state, input.target);
    const replacing = confirmsHold(fact) ? fact.liveHold : null;
    if (fact.node.state !== "due" && !replacing) throw badRequest(`${name(fact)} isn't waiting to be held.`);
    if (replacing && !provider.capabilities.hold) throw badRequest("This payment provider can't hold money.");
    return insertOperation(tx, {
      studioId: client.studioId, projectId: client.projectId, kind: provider.capabilities.hold ? "hold" : "charge", provider: provider.name, viaCheckout: true, saveMethod,
      amount: fact.owed!.amount, currency, itemId: fact.node.itemId, nodeKey: fact.node.nodeKey, clientKey: key, requestedBy: client.userId,
      // In place of a hold a settlement couldn't move: the old one ends once this one is in (a renewal).
      ...(replacing ? { slot: "renewing", parentId: replacing.id, reason: "settlement" } : { slot: "live" }),
    }, [allocation(fact, fact.owed!.amount)]);
  });
}

/** Finish what the client approved with the provider. A newly saved method then holds every product that's due. */
export async function finish(client: ClientViewer, operationId: string): Promise<ClientPayments> {
  const [operation] = await db.select().from(paymentOperations).where(and(eq(paymentOperations.id, operationId), eq(paymentOperations.projectId, client.projectId)));
  if (!operation || !(await isClients(client, operation))) throw notFound("That payment wasn't found.");
  if (operation.checkoutRef && operation.status === "needs_buyer") await finishApproval(operation, owes);
  const now = await getOperation(operation.id);
  refused(now, "client");
  if (now.kind === "save_method" && now.status === "succeeded" && now.methodId) await holdDue(client, now.methodId);
  return clientPayments(client);
}

/** The client started it, or it uses their saved method (a renewal the studio started that needs their approval). */
async function isClients(client: ClientViewer, operation: Operation) {
  if (operation.requestedBy === client.userId) return true;
  if (!operation.methodId) return false;
  const [method] = await db.select({ userId: paymentMethods.userId }).from(paymentMethods).where(eq(paymentMethods.id, operation.methodId));
  return method?.userId === client.userId;
}

/** The client left the provider's page or closed the dialog without approving. */
export async function cancelCheckout(client: ClientViewer, operationId: string): Promise<ClientPayments> {
  const [operation] = await db.select().from(paymentOperations).where(and(eq(paymentOperations.id, operationId), eq(paymentOperations.projectId, client.projectId)));
  if (!operation || !(await isClients(client, operation))) throw notFound("That payment wasn't found.");
  if (operation.status === "needs_buyer") await cancelApproval(operation);
  return clientPayments(client);
}

async function ownMethod(client: ClientViewer, methodId: string) {
  const [method] = await db.select().from(paymentMethods)
    .where(and(eq(paymentMethods.id, methodId), eq(paymentMethods.projectId, client.projectId), eq(paymentMethods.userId, client.userId), isNull(paymentMethods.removedAt)));
  if (!method) throw notFound("That payment method wasn't found.");
  return method;
}

/** Hold every product that's due with one of the client's saved methods; a provider that can't hold charges instead. */
async function holdDue(client: ClientViewer, methodId: string) {
  const method = await ownMethod(client, methodId);
  const provider: PaymentProvider = providerNamed(method.provider);
  const operations = await locked(client.studioId, client.projectId, async (tx, state, data) => {
    const due = [...state.facts.values()].filter((fact) => fact.node.state === "due");
    const created: Operation[] = [];
    for (const fact of due) created.push(await insertOperation(tx, {
      studioId: client.studioId, projectId: client.projectId, kind: provider.capabilities.hold ? "hold" : "charge", provider: method.provider, methodId: method.id,
      amount: fact.owed!.amount, currency: data.signed!.snapshot.currency,
      itemId: fact.node.itemId, nodeKey: fact.node.nodeKey, slot: "live", requestedBy: client.userId,
    }, [allocation(fact, fact.owed!.amount)]));
    return created;
  });
  for (const operation of operations) await run(operation.id);
}

export async function placeHolds(client: ClientViewer, methodId: string): Promise<ClientPayments> {
  await holdDue(client, methodId);
  return clientPayments(client);
}

/** Requests the client may pay now: open, nobody paying them, still owed at the amount asked (decision 48). */
async function claimable(tx: Tx, client: ClientViewer, state: State, ids: string[]) {
  const requests = await tx.select().from(paymentRequests)
    .where(and(eq(paymentRequests.projectId, client.projectId), inArray(paymentRequests.id, ids), isNull(paymentRequests.paidAt), isNull(paymentRequests.cancelledAt), isNull(paymentRequests.operationId)));
  if (requests.length !== new Set(ids).size) throw conflict("Some of these payments were already made or withdrawn. Reload to see where they stand.");
  const allocations = requests.map((request) => {
    const fact = state.facts.get(nodeId(request.itemId, request.nodeKey));
    const stillAsked = request.difference ? fact?.owed?.versionNumber === request.versionNumber : fact?.owed?.amount === request.amount;
    if (!fact || fact.node.state !== "requested" || !stillAsked) throw conflict(`The amount for ${request.nodeLabel} of ${request.itemName} changed since it was requested. Ask the studio to request it again.`);
    return allocation(fact, request.amount);
  });
  return { amount: allocations.reduce((sum, part) => sum + part.amount, 0), allocations };
}

async function claim(tx: Tx, operationId: string, ids: string[]) {
  const claimed = await tx.update(paymentRequests).set({ operationId }).where(and(inArray(paymentRequests.id, ids), isNull(paymentRequests.operationId), isNull(paymentRequests.paidAt))).returning({ id: paymentRequests.id });
  if (claimed.length !== new Set(ids).size) throw conflict("Some of these payments are already being paid. Reload to see where they stand.");
}

/** Pay requested parts with a saved method, no provider page. */
export async function payWithSaved(client: ClientViewer, { requestIds, methodId }: PayWithSaved, key: string): Promise<ClientPayments> {
  const method = await ownMethod(client, methodId);
  const project = await getProject(client.studioId, client.projectId);
  const operation = await startOnce(client.studioId, client.projectId, key, async (tx, state) => {
    const { amount, allocations } = await claimable(tx, client, state, requestIds);
    const created = await insertOperation(tx, {
      studioId: client.studioId, projectId: client.projectId, kind: "charge", provider: method.provider, methodId: method.id, amount, currency: project.currency,
      clientKey: key, requestedBy: client.userId,
    }, allocations);
    await claim(tx, created.id, requestIds);
    return created;
  });
  refused(operation, "client");
  return clientPayments(client);
}

/** Stop using a saved method. Holds already placed with it stay; renewing them will need the client again (decision 52). */
export async function removeMethod(client: ClientViewer, methodId: string): Promise<ClientPayments> {
  const method = await ownMethod(client, methodId);
  await db.update(paymentMethods).set({ removedAt: new Date() }).where(eq(paymentMethods.id, method.id));
  await providerNamed(method.provider).deleteMethod(method.providerRef); // Setti stops using it whatever the provider answers
  return clientPayments(client);
}

/** The studio checked the provider's dashboard: an operation under review never happened there. */
export async function markNotDone(studioId: string, projectId: string, operationId: string): Promise<ProjectPayments> {
  await getProject(studioId, projectId);
  if (!(await resolveAsNotDone(projectId, operationId))) throw notFound("That payment isn't waiting to be checked.");
  return projectPayments(studioId, projectId);
}

// ── Settling changes after payment (M5) ─────────────────────────────────────

type Settlement = typeof paymentSettlements.$inferSelect;
type StepStatus = SettlementRecord["parts"][number]["steps"][number]["status"];

/** Money still moving anywhere in the project, refunds included: settling waits until it's done (decision 63, review #3). */
const moneyMoving = (data: ProjectRecords) => data.operations.some((operation) => operation.kind !== "save_method" && IN_FLIGHT.includes(operation.status));

const settlementsOf = (studioId: string, projectId: string) =>
  db.select().from(paymentSettlements).where(and(eq(paymentSettlements.studioId, studioId), eq(paymentSettlements.projectId, projectId)))
    .orderBy(desc(paymentSettlements.versionNumber));

/**
 * What settling the latest signed version would do: every part with money on it that the version changed
 * (or no longer owes) and that settling acts on, its steps (settlement.ts), and the totals. Nothing moves here.
 */
function preview(state: State, data: ProjectRecords): Omit<SettlementPreview, "settlements"> {
  const parts: SettlementPart[] = [...state.facts.values()].flatMap((fact) => {
    if (!fact.toSettle) return [];
    const { money, steps, dueAfter } = fact.toSettle;
    return [{
      itemId: fact.node.itemId, nodeKey: fact.node.nodeKey, itemName: fact.node.itemName, label: fact.node.label,
      before: { version: fact.basis!.versionNumber, amount: money.basis }, target: money.target, held: money.held, paid: money.paid,
      steps: steps.map((step) => ({ kind: step.kind, amount: step.amount })), dueAfter,
    }];
  });
  const total = (kind: SettlementStep["kind"]) => parts.flatMap((part) => part.steps).filter((step) => step.kind === kind).reduce((sum, step) => sum + step.amount, 0);
  const version = data.signed?.number ?? null;
  return {
    version,
    parts,
    totals: { refund: total("refund"), release: total("release"), collect: total("collect") },
    blocked: parts.length && moneyMoving(data) ? "Some payments are still moving. Settle once they've finished, so the amounts are right." : null,
    // Everything the steps were worked out from (decision 63): settling works them out again and compares.
    fingerprint: createHash("sha256").update(JSON.stringify([version, parts])).digest("hex").slice(0, 32),
  };
}

/**
 * Where a step stands, from its operation (or its request). A step with no provider call (a limit, a kept
 * part) is done when written. A refused step stops counting as failed once it isn't needed: its part got
 * there another way, or a newer version replaced the settlement; a withdrawn request likewise (final review #1, #3).
 */
function stepStatus(step: StepRow, byId: Map<string, Operation>, state: State, requests: ProjectRecords["requests"]): StepStatus {
  if (step.retriedAt) return "retried";
  if (step.kind === "collect") {
    const request = requests.find((entry) => entry.id === step.requestId);
    return request?.cancelledAt && !request.paidAt ? "not_needed" : "done";
  }
  if (!step.operationId) return "done";
  const status = byId.get(step.operationId)!.status;
  if (status === "succeeded") return "done";
  if (status === "needs_buyer") return "waiting";
  if (status !== "failed") return "moving";
  const fact = state.facts.get(nodeId(step.itemId, step.nodeKey));
  const inLine = !fact?.toSettle && fact?.node.state !== "in_progress";
  return step.settlementStatus === "superseded" || inLine ? "not_needed" : "failed";
}

/** Settlements as recorded, part by part. Clients see what happened, not the provider's reasons for a refusal. */
function settlementRecords(data: ProjectRecords, state: State, settlements: Settlement[], forClient: boolean): SettlementRecord[] {
  const byId = new Map(data.operations.map((operation) => [operation.id, operation]));
  return settlements.map((settlement) => {
    const parts = new Map<string, SettlementRecord["parts"][number]>();
    for (const step of data.steps.filter((entry) => entry.settlementId === settlement.id)) {
      const key = nodeId(step.itemId, step.nodeKey);
      if (!parts.has(key)) {
        parts.set(key, {
          itemId: step.itemId, nodeKey: step.nodeKey, itemName: step.itemName, label: step.nodeLabel,
          before: { version: step.basisVersion, amount: step.basisAmount }, target: step.target, held: step.held, paid: step.paid, steps: [],
        });
      }
      const status = stepStatus(step, byId, state, data.requests);
      const operation = step.operationId ? byId.get(step.operationId) : undefined;
      parts.get(key)!.steps.push({
        kind: step.kind as SettlementStep["kind"], amount: step.amount, kept: step.kept, keptReason: step.keptReason as KeptReason | null, status,
        failure: status === "failed" && !forClient ? `${operation!.failureMessage ?? "Refused"}${operation!.failureCode ? ` (${operation!.failureCode})` : ""}` : null,
        paid: step.kind === "collect" ? !!data.requests.find((request) => request.id === step.requestId)?.paidAt : null,
      });
    }
    return {
      id: settlement.id, version: settlement.versionNumber, status: settlement.status as SettlementRecord["status"],
      createdAt: settlement.createdAt.toISOString(), settledAt: settlement.settledAt?.toISOString() ?? null, parts: [...parts.values()],
    };
  });
}

/** The settlement preview for the latest signed version, with the settlements so far. */
export async function settlementPreview(studioId: string, projectId: string): Promise<SettlementPreview> {
  await getProject(studioId, projectId);
  await checkSoon(projectId);
  await advanceSettlements(projectId);
  const data = await records(studioId, projectId);
  const state = projectState(data);
  return { ...preview(state, data), settlements: settlementRecords(data, state, await settlementsOf(studioId, projectId), false) };
}

/**
 * A newer signed version replaces older unfinished settlements (decision 64): their failed steps aren't
 * tried again, and differences they asked for that nobody is paying are withdrawn.
 */
async function supersedeOlder(tx: Tx, projectId: string, version: number) {
  await tx.update(paymentSettlements).set({ status: "superseded" })
    .where(and(eq(paymentSettlements.projectId, projectId), eq(paymentSettlements.status, "settling"), lt(paymentSettlements.versionNumber, version)));
  await tx.update(paymentRequests).set({ cancelledAt: new Date() })
    .where(and(eq(paymentRequests.projectId, projectId), eq(paymentRequests.difference, true), lt(paymentRequests.versionNumber, version),
      isNull(paymentRequests.paidAt), isNull(paymentRequests.cancelledAt), isNull(paymentRequests.operationId)));
}

/**
 * Move a project's unfinished settlements on, and withdraw difference requests a newer version made
 * stale: superseded once a newer version is signed; settled once
 * nothing of theirs is moving and every part they cover is in line (a step that failed but whose part
 * got there another way, like the client holding the new amount, doesn't hold it up).
 */
async function advanceSettlements(projectId: string) {
  const [open] = await db.select({ studioId: paymentSettlements.studioId }).from(paymentSettlements)
    .where(and(eq(paymentSettlements.projectId, projectId), eq(paymentSettlements.status, "settling"))).limit(1);
  // An open difference request may have been made stale by a newer version even with nothing settling (S2 review #6).
  const [asking] = open ? [open] : await db.select({ studioId: paymentRequests.studioId }).from(paymentRequests)
    .where(and(eq(paymentRequests.projectId, projectId), eq(paymentRequests.difference, true), isNull(paymentRequests.paidAt), isNull(paymentRequests.cancelledAt))).limit(1);
  if (!asking) return;
  await locked(asking.studioId, projectId, async (tx, state, data) => {
    await supersedeOlder(tx, projectId, data.signed?.number ?? 0);
    const byId = new Map(data.operations.map((operation) => [operation.id, operation]));
    const settling = await tx.select().from(paymentSettlements).where(and(eq(paymentSettlements.projectId, projectId), eq(paymentSettlements.status, "settling")));
    for (const settlement of settling) {
      const steps = data.steps.filter((step) => step.settlementId === settlement.id && !step.retriedAt);
      const unfinished = steps.some((step) => ["moving", "waiting"].includes(stepStatus(step, byId, state, data.requests)) || state.facts.get(nodeId(step.itemId, step.nodeKey))?.toSettle);
      if (!unfinished) await tx.update(paymentSettlements).set({ status: "settled", settledAt: new Date() }).where(eq(paymentSettlements.id, settlement.id));
    }
  });
}

type Kept = { amount: number; reason: KeptReason };

/** Parts of refunds the studio keeps (decision 59): only on a part with a refund, never more than it, always with a reason. */
function keptRefunds(state: State, keep: z.output<typeof SettleInput>["keep"]) {
  const kept = new Map<string, Kept>();
  for (const entry of keep) {
    const fact = partOf(state, entry);
    const refund = fact.toSettle?.steps.find((step) => step.kind === "refund");
    if (!refund) throw badRequest(`${name(fact)} has no refund to keep part of.`);
    if (entry.amount > refund.amount) throw badRequest(`You can keep at most the refund for ${name(fact)}.`);
    const key = nodeId(entry.itemId, entry.nodeKey);
    if (kept.has(key)) throw badRequest(`${name(fact)} is listed twice.`);
    kept.set(key, { amount: entry.amount, reason: entry.reason });
  }
  return kept;
}

/** What a part's steps were worked out from, kept with every step row (decision 63: the record says why). */
type PartRecord = Pick<StepRow, "basisVersion" | "basisAmount" | "target" | "held" | "paid">;

interface StepWriter {
  tx: Tx;
  settlement: Settlement;
  userId: string;
  data: ProjectRecords;
  /** Each operation gets its own key from the request's (decision 63), so a repeat can't move money twice. */
  nextKey: () => string;
}

/** Where an earlier payment on this part was booked: its refunds are booked the same way. */
function bookedOn(data: ProjectRecords, operationId: string, fact: NodeFacts) {
  const booked = data.allocations.find((entry) => entry.operationId === operationId && entry.itemId === fact.node.itemId && entry.nodeKey === fact.node.nodeKey)!;
  return { versionNumber: booked.versionNumber, basisAmount: booked.basisAmount };
}

/** A refund paid back from the part's payments, largest first, each no more than it has left (decision 63). */
function refundPieces(fact: NodeFacts, amount: number) {
  const pieces: Array<{ operation: Operation; amount: number }> = [];
  let left = amount;
  for (const payment of [...fact.payments].sort((a, b) => b.refundable - a.refundable)) {
    const piece = Math.min(left, Math.max(payment.refundable, 0));
    if (piece > 0) pieces.push({ operation: payment.operation, amount: piece });
    left -= piece;
  }
  return pieces;
}

/**
 * Write one part's steps under the lock: the operations to call once it's released, the difference
 * request, and a row recording each. Returns the operations to call.
 */
async function writeSteps(writer: StepWriter, fact: NodeFacts, steps: SettlementStep[], part: PartRecord, kept?: Kept): Promise<Operation[]> {
  const { tx, settlement, userId } = writer;
  const { studioId, projectId } = settlement;
  const record = (step: { kind: SettlementStep["kind"]; amount: number } & Partial<typeof paymentSettlementSteps.$inferInsert>) => tx.insert(paymentSettlementSteps).values({
    studioId, settlementId: settlement.id, itemId: fact.node.itemId, nodeKey: fact.node.nodeKey, itemName: fact.node.itemName, nodeLabel: fact.node.label,
    basisVersion: part.basisVersion, basisAmount: part.basisAmount, target: part.target, held: part.held, paid: part.paid, ...step,
    // The record reads in the order it was written, though one transaction writes it all.
    createdAt: sql`clock_timestamp()`,
  });
  const operations: Operation[] = [];
  const move = async (operation: Omit<Parameters<typeof insertOperation>[1], "studioId" | "projectId" | "reason" | "clientKey" | "requestedBy">, allocations: NewAllocation[]) => {
    const created = await insertOperation(tx, { ...operation, studioId, projectId, reason: "settlement", clientKey: writer.nextKey(), requestedBy: userId }, allocations);
    operations.push(created);
    return created;
  };

  for (const step of steps) {
    if (step.kind === "limit") await record({ kind: "limit", amount: step.amount, doneAt: new Date() });
    if (step.kind === "release" || step.kind === "rehold") {
      const hold = fact.liveHold!;
      const created = step.kind === "release"
        // Booked against what it was held for: a part still owed then reads as due, for the client to hold again.
        ? await move({ kind: "release", provider: hold.provider, methodId: hold.methodId, parentId: hold.id, amount: step.amount, currency: hold.currency },
          [allocation(fact, step.amount, { versionNumber: part.basisVersion, basisAmount: part.basisAmount })])
        // Like a renewal: the new hold takes the other slot, and the old one goes only once it's in (decision 57).
        : await move({ kind: "hold", provider: hold.provider, methodId: hold.methodId, parentId: hold.id, amount: step.amount, currency: hold.currency, itemId: fact.node.itemId, nodeKey: fact.node.nodeKey, slot: "renewing" },
          [allocation(fact, step.amount)]);
      await record({ kind: step.kind, amount: step.amount, operationId: created.id });
    }
    if (step.kind === "refund") {
      const keep = kept?.amount ?? 0;
      for (const piece of refundPieces(fact, step.amount - keep)) {
        const created = await move({ kind: "refund", provider: piece.operation.provider, methodId: piece.operation.methodId, parentId: piece.operation.id, amount: piece.amount, currency: piece.operation.currency },
          [allocation(fact, piece.amount, bookedOn(writer.data, piece.operation.id, fact))]);
        await record({ kind: "refund", amount: piece.amount, operationId: created.id });
      }
      if (keep) await record({ kind: "refund", amount: keep, kept: keep, keptReason: kept!.reason, doneAt: new Date() });
    }
    if (step.kind === "collect") {
      // An open request on the part (a difference an older version asked for) gives way to this one.
      if (fact.openRequest) await tx.update(paymentRequests).set({ cancelledAt: new Date() }).where(and(eq(paymentRequests.id, fact.openRequest.id), isNull(paymentRequests.cancelledAt)));
      const [request] = await tx.insert(paymentRequests).values({
        studioId, projectId, itemId: fact.node.itemId, nodeKey: fact.node.nodeKey, itemName: fact.node.itemName, nodeLabel: fact.node.label,
        amount: step.amount, versionNumber: settlement.versionNumber, difference: true, requestedBy: userId,
      }).returning();
      await record({ kind: "collect", amount: step.amount, requestId: request!.id, doneAt: new Date() });
    }
  }
  return operations;
}

/** Call what the steps wrote, one after another; a refusal is recorded on its step and the others go on. */
async function callAll(operations: Operation[], projectId: string) {
  for (const operation of operations) await run(operation.id);
  await advanceSettlements(projectId);
}

/**
 * Settle the latest signed version (decisions 56–65). Worked out again under the project's lock from the
 * records as they are now, and refused if that isn't what the studio looked at or money is still moving.
 * Every step is written, with its own key, before any provider is called. The same Idempotency-Key
 * reports the settlement it started instead of starting another.
 */
export async function settleChanges(studioId: string, projectId: string, userId: string, input: z.output<typeof SettleInput>, key: string): Promise<SettlementPreview> {
  await getProject(studioId, projectId);
  const operations = await locked(studioId, projectId, async (tx, state, data) => {
    const [repeat] = await tx.select({ id: paymentSettlements.id }).from(paymentSettlements).where(and(eq(paymentSettlements.studioId, studioId), eq(paymentSettlements.clientKey, key)));
    if (repeat) return [];
    const version = data.signed?.number;
    if (!version || !state.collectable) throw badRequest("There's no signed version to settle.");
    const [existing] = await tx.select({ status: paymentSettlements.status }).from(paymentSettlements)
      .where(and(eq(paymentSettlements.projectId, projectId), eq(paymentSettlements.versionNumber, version)));
    if (existing) throw conflict(existing.status === "settling" ? `V${version} is already being settled. Retry the steps that didn't go through instead.` : `V${version} is already settled.`);
    const now = preview(state, data);
    if (now.fingerprint !== input.fingerprint) throw conflict("The payments changed since you looked. Review the settlement again before settling.");
    if (now.blocked) throw conflict(now.blocked);
    if (!now.parts.length) throw badRequest("There's nothing to settle.");
    const kept = keptRefunds(state, input.keep);

    await supersedeOlder(tx, projectId, version);
    const [settlement] = await tx.insert(paymentSettlements).values({ studioId, projectId, versionNumber: version, clientKey: key, createdBy: userId }).returning();
    let count = 0;
    const writer: StepWriter = { tx, settlement: settlement!, userId, data, nextKey: () => `${key}:${count++}` };
    const created: Operation[] = [];
    for (const fact of state.facts.values()) {
      if (!fact.toSettle) continue;
      const { money, steps } = fact.toSettle;
      const part = { basisVersion: fact.basis!.versionNumber, basisAmount: money.basis, target: money.target, held: money.held, paid: money.paid };
      created.push(...await writeSteps(writer, fact, steps, part, kept.get(nodeId(fact.node.itemId, fact.node.nodeKey))));
    }
    return created;
  });
  await callAll(operations, projectId);
  return settlementPreview(studioId, projectId);
}

/** The same step again, against the money as it is now: the hold it acted on may have ended meanwhile. */
function retryOf(step: StepRow, fact: NodeFacts, failed: Operation): SettlementStep[] {
  const hold = fact.liveHold?.id === failed.parentId ? fact.liveHold : null;
  if (!hold) return []; // nothing held any more: the part is due again, or no longer owed
  if (step.kind === "rehold" && fact.canRehold) return [{ kind: "rehold", amount: step.amount, replacing: fact.node.held }];
  return [{ kind: "release", amount: fact.node.held }]; // a release, or a hold that can't be moved now (decision 57)
}

/**
 * Try again the steps of the latest version's settlement that were refused (decision 63); steps still
 * moving are left to reconcile. The failed step is marked retried and its replacement written next to it,
 * so the record keeps both. The same Idempotency-Key tries them once.
 */
export async function retrySettlement(studioId: string, projectId: string, userId: string, key: string): Promise<SettlementPreview> {
  await getProject(studioId, projectId);
  const operations = await locked(studioId, projectId, async (tx, state, data) => {
    if (await byClientKey(tx, studioId, `${key}:0`)) return [];
    const version = data.signed?.number ?? 0;
    await supersedeOlder(tx, projectId, version);
    const [settlement] = await tx.select().from(paymentSettlements)
      .where(and(eq(paymentSettlements.projectId, projectId), eq(paymentSettlements.versionNumber, version), eq(paymentSettlements.status, "settling")));
    if (!settlement) throw badRequest("There's no settlement of the latest signed version waiting to be retried.");
    if (moneyMoving(data)) throw conflict("Some payments are still moving. Retry once they've finished.");
    const byId = new Map(data.operations.map((operation) => [operation.id, operation]));
    let count = 0;
    const writer: StepWriter = { tx, settlement, userId, data, nextKey: () => `${key}:${count++}` };
    const failed = data.steps.filter((entry) => entry.settlementId === settlement.id && stepStatus(entry, byId, state, data.requests) === "failed");
    const created: Operation[] = [];
    for (const part of new Set(failed.map((step) => nodeId(step.itemId, step.nodeKey)))) {
      const mine = failed.filter((step) => nodeId(step.itemId, step.nodeKey) === part);
      const fact = partOf(state, mine[0]!);
      // A part's refused refunds go out again as one refund, split over what its payments have left.
      const refunded = mine.filter((step) => step.kind === "refund").reduce((sum, step) => sum + step.amount, 0);
      const steps = [
        ...mine.filter((step) => step.kind !== "refund").flatMap((step) => retryOf(step, fact, byId.get(step.operationId!)!)),
        ...(refunded ? [{ kind: "refund" as const, amount: refunded }] : []),
      ];
      // Nothing to do again (the hold it acted on is gone): the step stays as it was, so the record says why (final review #1).
      if (!steps.length) continue;
      await tx.update(paymentSettlementSteps).set({ retriedAt: new Date() }).where(inArray(paymentSettlementSteps.id, mine.map((step) => step.id)));
      created.push(...await writeSteps(writer, fact, steps, mine[0]!));
    }
    return created;
  });
  await callAll(operations, projectId);
  return settlementPreview(studioId, projectId);
}

// ── Checks on other modules ──────────────────────────────────────────────────

/** Registered with items (decision 53): a schedule part money moved on can be renamed or re-weighted, never dropped. */
export async function keepPartsWithMoney(_studioId: string, item: { id: string; type: ItemType }, changes: z.output<typeof UpdateItem>) {
  if (changes.paymentTerms === undefined) return;
  const kept = new Set((changes.paymentTerms ?? DEFAULT_PAYMENT_TERMS[item.type]).flatMap((node) => (node.key ? [node.key] : [])));
  const moved = await db.selectDistinct({ nodeKey: paymentAllocations.nodeKey, nodeLabel: paymentAllocations.nodeLabel }).from(paymentAllocations)
    .innerJoin(paymentOperations, eq(paymentOperations.id, paymentAllocations.operationId))
    .where(and(eq(paymentAllocations.itemId, item.id), ne(paymentOperations.status, "failed")));
  const dropped = moved.find((part) => !kept.has(part.nodeKey));
  if (dropped) throw badRequest(`Money has moved on "${dropped.nodeLabel}", so that part has to stay in the schedule. You can rename it or change its percentage.`);
}

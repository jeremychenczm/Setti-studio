import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import type { z } from "zod";
import { DEFAULT_PAYMENT_TERMS, type CaptureInput, type CheckoutStart, type ClientPayments, type ItemType, type NodeRef, type PayWithSaved, type RefundInput, type RequestPayments, type StartCheckout, type ProjectPayments, type UpdateItem } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { AppError, badRequest, conflict, notFound } from "../../shared/errors.js";
import { latestSigned, type ClientViewer } from "../portal/index.js";
import { getProject } from "../projects/index.js";
import { cancelApproval, endExpiredHolds, finishApproval, getOperation, insertOperation, lockProject, reconcile, resolveAsNotDone, run, type NewAllocation, type Operation, type OwedCheck, type Tx } from "./operations.js";
import { currentProvider, providerNamed, type PaymentProvider } from "./providers/index.js";
import { paymentAllocations, paymentMethods, paymentOperations, paymentRequests } from "./schema.js";
import { history, nodeId, projectState, type NodeFacts, type ProjectRecords } from "./state.js";

type Reader = Pick<Tx, "select">;

async function records(studioId: string, projectId: string, reader: Reader = db): Promise<ProjectRecords> {
  const [signed, operations, allocations, requests, methods] = await Promise.all([
    latestSigned(studioId, projectId),
    reader.select().from(paymentOperations).where(and(eq(paymentOperations.studioId, studioId), eq(paymentOperations.projectId, projectId)))
      .orderBy(asc(paymentOperations.createdAt), asc(paymentOperations.id)),
    reader.select({ allocation: paymentAllocations }).from(paymentAllocations).innerJoin(paymentOperations, eq(paymentOperations.id, paymentAllocations.operationId))
      .where(and(eq(paymentAllocations.studioId, studioId), eq(paymentOperations.projectId, projectId))).then((rows) => rows.map((row) => row.allocation)),
    reader.select().from(paymentRequests).where(and(eq(paymentRequests.studioId, studioId), eq(paymentRequests.projectId, projectId))).orderBy(asc(paymentRequests.requestedAt)),
    reader.select().from(paymentMethods).where(and(eq(paymentMethods.studioId, studioId), eq(paymentMethods.projectId, projectId))).orderBy(asc(paymentMethods.createdAt)),
  ]);
  return { signed, operations, allocations, requests, methods };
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
const changedSincePayment = (fact: NodeFacts) => conflict(`${name(fact)} changed after it was paid. Release or refund it for now; settling the difference isn't in Setti yet.`);

/** Where a part's money is booked: against what the latest signed version owes, or what an earlier payment was based on. */
function allocation(fact: NodeFacts, amount: number, basedOn?: { versionNumber: number; basisAmount: number }): NewAllocation {
  const basis = basedOn ?? { versionNumber: fact.owed!.versionNumber, basisAmount: fact.owed!.amount };
  return { itemId: fact.node.itemId, nodeKey: fact.node.nodeKey, itemName: fact.node.itemName, itemType: fact.node.itemType, nodeLabel: fact.node.label, method: fact.node.method, amount, ...basis };
}

async function basisOf(operationId: string, fact: NodeFacts) {
  const [row] = await db.select({ versionNumber: paymentAllocations.versionNumber, basisAmount: paymentAllocations.basisAmount }).from(paymentAllocations)
    .where(and(eq(paymentAllocations.operationId, operationId), eq(paymentAllocations.itemId, fact.node.itemId), eq(paymentAllocations.nodeKey, fact.node.nodeKey)));
  return row!;
}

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

/** Check a project's open payments against their providers (the background check uses this too). */
export const reconcileProject = (projectId: string) => reconcile(projectId, owes);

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
      const stale = fact.openRequest && !fact.openRequest.operationId && fact.owed && fact.openRequest.amount !== fact.owed.amount;
      if (fact.node.state === "requested") continue;
      if (stale) await tx.update(paymentRequests).set({ cancelledAt: new Date() }).where(eq(paymentRequests.id, fact.openRequest!.id));
      else if (fact.node.state !== "ready") {
        const why = fact.node.method === "hold" ? "is held when the client approves it, not requested" : fact.node.state === "not_due" ? "isn't approved in the latest signed version" : "isn't waiting to be requested";
        throw badRequest(`${name(fact)} ${why}.`);
      }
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
  await locked(studioId, projectId, async (tx) => {
    const [request] = await tx.select().from(paymentRequests)
      .where(and(eq(paymentRequests.studioId, studioId), eq(paymentRequests.projectId, projectId), eq(paymentRequests.id, id), isNull(paymentRequests.paidAt), isNull(paymentRequests.cancelledAt)));
    if (!request) throw notFound("That request isn't open.");
    if (request.operationId) throw conflict("The client is paying this right now. Wait for it to finish.");
    await tx.update(paymentRequests).set({ cancelledAt: new Date() }).where(eq(paymentRequests.id, id));
  });
  return projectPayments(studioId, projectId);
}

/**
 * Write the operation for a request, or find the one its Idempotency-Key already wrote. Only the request
 * that wrote it calls the provider: a repeat of the key (a double click, a retry while the first is
 * still on its way) just reports where it stands, so the provider is never called twice at once.
 */
async function startOnce(studioId: string, projectId: string, key: string, plan: (tx: Tx, state: State) => Promise<Operation>) {
  const { operation, created } = await locked(studioId, projectId, async (tx, state) => {
    const existing = await byClientKey(tx, studioId, key);
    return existing ? { operation: existing, created: false } : { operation: await plan(tx, state), created: true };
  });
  return created ? run(operation.id) : getOperation(operation.id);
}

/** Start one money move for the studio, or report the one this Idempotency-Key already started. */
async function studioMove(studioId: string, projectId: string, key: string, plan: (tx: Tx, state: State) => Promise<Operation>) {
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
    if (input.amount > fact.node.held) throw badRequest(`You can charge at most the amount held for ${name(fact)}.`);
    if (input.amount < fact.node.held && input.reason === "full") throw badRequest("Say why you're charging less than the hold: the rest is released and can't be charged later.");
    const hold = fact.liveHold;
    return insertOperation(tx, {
      studioId, projectId, kind: "capture", provider: hold.provider, methodId: hold.methodId, parentId: hold.id, amount: input.amount, currency: hold.currency,
      reason: input.reason, clientKey: key, requestedBy: userId,
    }, [allocation(fact, input.amount)]);
  });
}

/** Let go of a hold. With a provider that charged instead of holding, that's a refund of the whole part. */
export function release(studioId: string, projectId: string, userId: string, ref: NodeRef, key: string) {
  return studioMove(studioId, projectId, key, async (tx, state) => {
    const fact = partOf(state, ref);
    if (fact.node.state === "in_progress") throw conflict(`Money on ${name(fact)} is still moving. Wait for it to finish, then release.`);
    const hold = fact.liveHold;
    if (hold) {
      return insertOperation(tx, {
        studioId, projectId, kind: "release", provider: hold.provider, methodId: hold.methodId, parentId: hold.id, amount: fact.node.held, currency: hold.currency,
        reason: "studio", clientKey: key, requestedBy: userId,
      }, [allocation(fact, fact.node.held, { versionNumber: state.versionNumber!, basisAmount: (await basisOf(hold.id, fact)).basisAmount })]);
    }
    const instead = fact.payments.find((payment) => payment.operation.itemId !== null && payment.refundable > 0);
    if (!instead) throw badRequest(`Nothing is held for ${name(fact)}.`);
    return insertOperation(tx, {
      studioId, projectId, kind: "refund", provider: instead.operation.provider, methodId: instead.operation.methodId, parentId: instead.operation.id,
      amount: instead.refundable, currency: instead.operation.currency, reason: "cancelled", clientKey: key, requestedBy: userId,
    }, [allocation(fact, instead.refundable, { versionNumber: state.versionNumber!, basisAmount: (await basisOf(instead.operation.id, fact)).basisAmount })]);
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
  return studioMove(studioId, projectId, key, async (tx, state) => {
    const fact = partOf(state, input);
    if (input.amount > fact.node.refundable) throw badRequest(fact.node.refundable === 0 ? `There's nothing left to refund for ${name(fact)}.` : `You can refund at most what's left for ${name(fact)}.`);
    const from = [...fact.payments].sort((a, b) => b.refundable - a.refundable)[0]!;
    if (input.amount > from.refundable) throw badRequest(`${name(fact)} was paid in parts; refund at most one payment's worth at a time.`);
    return insertOperation(tx, {
      studioId, projectId, kind: "refund", provider: from.operation.provider, methodId: from.operation.methodId, parentId: from.operation.id,
      amount: input.amount, currency: from.operation.currency, reason: input.reason, clientKey: key, requestedBy: userId,
    }, [allocation(fact, input.amount, await basisOf(from.operation.id, fact))]);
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
    toHold: state.nodes.filter((node) => node.state === "due").map((node) => ({ itemId: node.itemId, nodeKey: node.nodeKey, itemName: node.itemName, amount: node.amount! })),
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
  };
}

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
    if (fact.node.state !== "due") throw badRequest(`${name(fact)} isn't waiting to be held.`);
    return insertOperation(tx, {
      studioId: client.studioId, projectId: client.projectId, kind: provider.capabilities.hold ? "hold" : "charge", provider: provider.name, viaCheckout: true, saveMethod,
      amount: fact.owed!.amount, currency, itemId: fact.node.itemId, nodeKey: fact.node.nodeKey, slot: "live", clientKey: key, requestedBy: client.userId,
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
    if (!fact || fact.node.state !== "requested" || fact.owed?.amount !== request.amount) throw conflict(`The amount for ${request.nodeLabel} of ${request.itemName} changed since it was requested. Ask the studio to request it again.`);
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

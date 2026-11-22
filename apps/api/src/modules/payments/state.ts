import type { NodeState, PaymentNode, PaymentOperation, SnapshotItem } from "@setti/contracts";
import type { SignedVersion } from "../portal/index.js";
import { IN_FLIGHT, type Allocation, type Operation } from "./operations.js";
import { providerNamed } from "./providers/index.js";
import type { paymentMethods, paymentRequests, paymentSettlementSteps } from "./schema.js";
import { settlePart, type PartMoney, type PartSettlement } from "./settlement.js";

/*
 * Where each schedule part's money stands, worked out from the records every time (T3): nothing about
 * payments is stored on items. The latest signed version says what is owed; operations say what moved.
 */

type Request = typeof paymentRequests.$inferSelect;
type Method = typeof paymentMethods.$inferSelect;
/** A settlement step's row, with the signed version its settlement brings the money to, and where that settlement stands. */
export type StepRow = typeof paymentSettlementSteps.$inferSelect & { versionNumber: number; settlementStatus: string };

export const nodeId = (itemId: string, nodeKey: string) => `${itemId}:${nodeKey}`;

/** One part, with the records behind its numbers, for the actions that need them. */
export interface NodeFacts {
  node: PaymentNode;
  /** Item type and the part's amount as signed; null when it isn't in the latest signed version as approved. */
  owed: { amount: number; versionNumber: number } | null;
  liveHold: Operation | null;
  /** The last hold that ran out, when nothing replaced it: renewing uses its payment method. */
  expiredHold: Operation | null;
  /** Payments (captures and charges) that reached this part, with how much of each. */
  payments: Array<{ operation: Operation; amount: number; refundable: number }>;
  openRequest: Request | null;
  /**
   * What the money on the part was last booked against (decisions 60, 61): the latest of its live hold's
   * and payments' bookings, and of settlements whose every step for this part is done.
   */
  basis: { versionNumber: number; amount: number } | null;
  /** The live hold can move to a new amount without the client (M5 decision 57): its saved method is there and the provider holds. */
  canRehold: boolean;
  /**
   * Settling the latest signed version couldn't move the live hold to the new amount (refused, or the
   * client didn't approve): the old hold stays, and the client is asked to hold the new amount (decision 57).
   */
  reholdFailed: boolean;
  /** What settling the latest signed version would do to the part (settlement.ts); null when there's nothing to do. */
  toSettle: (PartSettlement & { money: PartMoney }) | null;
}

export interface ProjectRecords {
  signed: SignedVersion | null;
  operations: Operation[];
  allocations: Allocation[];
  requests: Request[];
  methods: Method[];
  steps: StepRow[];
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** Can this provider hold money (a provider no longer configured can't renew anything). */
const canHold = (provider: string) => {
  try {
    return providerNamed(provider).capabilities.hold !== null;
  } catch {
    return false;
  }
};

export function projectState({ signed, operations, allocations, requests, methods, steps }: ProjectRecords) {
  const byId = new Map(operations.map((operation) => [operation.id, operation]));
  const collectable = signed !== null && signed.snapshot.format === 2;
  const entries = new Map<string, { itemId: string; nodeKey: string; itemName: string; itemType: SnapshotItem["type"]; label: string; method: "hold" | "request"; owed: NodeFacts["owed"] }>();

  // What the latest signed version owes, approved items first in its order; then parts with money but no longer owed.
  for (const item of signed?.snapshot.items ?? []) {
    for (const node of item.payment?.nodes ?? []) {
      entries.set(nodeId(item.itemId, node.key), {
        itemId: item.itemId, nodeKey: node.key, itemName: item.name, itemType: item.type, label: node.label, method: item.payment!.method,
        // A part worth $0 (a free item, or cents split thin) has nothing to collect.
        owed: collectable && signed!.approved.has(item.itemId) && node.amount > 0 ? { amount: node.amount, versionNumber: signed!.number } : null,
      });
    }
  }
  for (const allocation of allocations) {
    const key = nodeId(allocation.itemId, allocation.nodeKey);
    if (entries.has(key)) continue;
    entries.set(key, {
      itemId: allocation.itemId, nodeKey: allocation.nodeKey, itemName: allocation.itemName, label: allocation.nodeLabel, owed: null,
      itemType: allocation.itemType as SnapshotItem["type"], method: allocation.method as "hold" | "request",
    });
  }

  const facts = new Map<string, NodeFacts>();
  for (const [key, entry] of entries) {
    const mine = allocations.filter((allocation) => nodeId(allocation.itemId, allocation.nodeKey) === key)
      .map((allocation) => ({ allocation, operation: byId.get(allocation.operationId)! }));
    const ok = (kinds: string[]) => mine.filter(({ operation }) => kinds.includes(operation.kind) && operation.status === "succeeded");
    const holds = operations.filter((operation) => operation.itemId === entry.itemId && operation.nodeKey === entry.nodeKey && operation.kind === "hold");
    const liveHold = holds.find((operation) => operation.slot === "live" && operation.endedAt === null && operation.status === "succeeded") ?? null;
    const lastHold = holds.filter((operation) => operation.status === "succeeded").at(-1);
    const expiredHold = !liveHold && lastHold?.endReason === "expired" ? lastHold : null;

    const refundsOf = (paymentId: string, statuses: string[]) => sum(mine.filter(({ operation }) => operation.kind === "refund" && operation.parentId === paymentId && statuses.includes(operation.status)).map(({ allocation }) => allocation.amount));
    const payments = ok(["capture", "charge"]).map(({ operation, allocation }) => ({
      operation, amount: allocation.amount, refundable: allocation.amount - refundsOf(operation.id, ["succeeded", ...IN_FLIGHT]),
    }));
    const held = liveHold ? sum(mine.filter(({ operation }) => operation.id === liveHold.id).map(({ allocation }) => allocation.amount)) : 0;
    const charged = sum(payments.map((payment) => payment.amount));
    const refunded = sum(ok(["refund"]).map(({ allocation }) => allocation.amount));
    const refundable = sum(payments.map((payment) => payment.refundable));
    const moving = mine.filter(({ operation }) => operation.kind !== "refund" && IN_FLIGHT.includes(operation.status));
    const openRequest = requests.find((request) => request.itemId === entry.itemId && request.nodeKey === entry.nodeKey && !request.paidAt && !request.cancelledAt) ?? null;
    const releasedNow = entry.owed !== null && ok(["release"]).some(({ allocation, operation }) =>
      allocation.versionNumber === entry.owed!.versionNumber && allocation.basisAmount === entry.owed!.amount && operation.reason !== "renewed");
    const emptiedNow = entry.owed !== null && ok(["refund"]).some(({ allocation }) => allocation.versionNumber === entry.owed!.versionNumber && allocation.basisAmount === entry.owed!.amount);
    // S4 #5: renewing needs the hold's own method, still saved, with a provider that holds.
    const renewFrom = liveHold ?? expiredHold;
    const renewMethod = renewFrom?.methodId ? methods.find((method) => method.id === renewFrom.methodId) : undefined;
    const canRenew = !!renewFrom && !!renewMethod && !renewMethod.removedAt && canHold(renewFrom.provider);

    // Money that moved against a different amount, or a part the latest signed version no longer owes (decision 47).
    const holding = liveHold !== null || charged - refunded > 0;
    const moneyBooked = mine.filter(({ operation }) => operation.id === liveHold?.id || payments.some((payment) => payment.operation.id === operation.id)).map(({ allocation }) => allocation);
    const latestBooking = moneyBooked.reduce<Allocation | null>((latest, allocation) => (!latest || allocation.versionNumber > latest.versionNumber ? allocation : latest), null);
    // A settlement rebases the part once all its steps for the part are done (a failed one leaves the old basis).
    // A difference request counts while it's paid or still for the latest signed version: one a newer version
    // made stale is withdrawn, so its difference is worked out again from the earlier basis (decision 64).
    const done = (step: StepRow) => {
      if (step.kind === "collect") {
        const request = requests.find((entryRequest) => entryRequest.id === step.requestId);
        return !!request && (request.paidAt !== null || request.versionNumber === signed?.number);
      }
      return step.doneAt !== null || (step.operationId !== null && byId.get(step.operationId)?.status === "succeeded");
    };
    const partSteps = steps.filter((step) => step.itemId === entry.itemId && step.nodeKey === entry.nodeKey && step.retriedAt === null);
    // Partly done (a refund split over payments, one piece refused): what was given back, or kept, already
    // counts, so a newer version settles from there and not from the old basis (S2 review #3).
    const settledVersions = [...new Set(partSteps.map((step) => step.settlementId))]
      .map((id) => partSteps.filter((step) => step.settlementId === id))
      .flatMap((mineSteps) => {
        const first = mineSteps[0]!;
        if (mineSteps.every(done)) return [{ versionNumber: first.versionNumber, amount: first.target }];
        const givenBack = sum(mineSteps.filter((step) => step.kind === "refund" && done(step)).map((step) => step.amount));
        return givenBack ? [{ versionNumber: first.versionNumber, amount: first.basisAmount - givenBack }] : [];
      });
    const latestSettled = settledVersions.reduce<{ versionNumber: number; amount: number } | null>((latest, entryBasis) => (!latest || entryBasis.versionNumber > latest.versionNumber ? entryBasis : latest), null);
    const booked = latestBooking && { versionNumber: latestBooking.versionNumber, amount: latestBooking.basisAmount };
    const basis = latestSettled && (!booked || latestSettled.versionNumber >= booked.versionNumber) ? latestSettled : booked;
    const holdMethod = liveHold?.methodId ? methods.find((method) => method.id === liveHold.methodId) : undefined;
    const canRehold = !!liveHold && !!holdMethod && !holdMethod.removedAt && canHold(liveHold.provider);
    const reholdFailed = !!liveHold && partSteps.some((step) => step.kind === "rehold" && step.versionNumber === signed?.number && byId.get(step.operationId!)?.status === "failed");
    // Money on the part, booked against something other than what's owed now, that settling would act on
    // (decisions 47, 60; review #5: a difference a waiver covers isn't a change).
    // Charged for less than the hold could take, for a lower price or another reason: given up, the client's for good
    // (Owner, 2026-11-22). Fewer units isn't given up; a newer version lowering the quantity settles it.
    const waived = sum(ok(["capture"]).filter(({ operation }) => operation.reason === "lower_price" || operation.reason === "other")
      .map(({ allocation }) => Math.max(allocation.basisAmount - allocation.amount, 0)));
    const money: PartMoney | null = holding && basis ? { basis: basis.amount, target: entry.owed?.amount ?? 0, held, paid: refundable, canRehold, waived } : null;
    const settled = money && settlePart(money);
    const toSettle = money && settled && (settled.steps.length > 0 || settled.dueAfter > 0) ? { ...settled, money } : null;
    const changed = toSettle !== null;
    // A request is for the amount owed now; a settlement's difference request is for what its version added (decision 65).
    const requestValid = !!openRequest && !!entry.owed && (openRequest.difference ? openRequest.versionNumber === entry.owed.versionNumber : openRequest.amount === entry.owed.amount);
    // The most a live hold can be charged: the hold, or less once a settlement lowered it (decision 57).
    const chargeable = liveHold ? Math.min(held, basis?.amount ?? held) : 0;

    let state: NodeState;
    let note: string | null = null;
    if (moving.length) {
      state = "in_progress";
      const status = moving.at(-1)!.operation.status;
      note = status === "needs_buyer" ? "Waiting for the client to approve with the payment provider."
        : status === "needs_review" ? "The payment provider's answer was lost and couldn't be found again. Check it in the provider's dashboard."
          : status === "processing" ? "The payment provider is still processing this." : "Checking the result with the payment provider.";
    } else if (changed) {
      state = "changed";
      note = reholdFailed ? "The hold couldn't be moved to the new amount, so the old one stays. Your client is asked to hold the new amount, or retry the settlement."
        : entry.owed ? "Changed after payment. Settle the changes to bring it in line with the latest signed version."
          : "No longer approved in the latest signed version. Settle the changes to release or refund it.";
    } else if (openRequest?.difference && requestValid) {
      state = "requested";
      note = "The latest signed version added to this part; the difference has been requested.";
    } else if (liveHold) state = "held";
    // Refunded in full under an earlier version (or by settling one that dropped it), a part is owed afresh
    // by a newer version, as a released hold is (decision 38; S2 review #1). Refunded in full under the
    // latest version's terms (a cancelled order), it stays refunded in this version.
    else if (charged > 0 && !(refunded >= charged && entry.owed && !emptiedNow)) {
      state = refunded >= charged ? "refunded" : "paid";
    }
    else if (entry.method === "hold") {
      state = releasedNow ? "released" : entry.owed ? "due" : "not_due";
      if (state === "due" && expiredHold) note = canRenew ? "The hold expired. Hold it again with the same payment method." : "The hold expired. Your client is asked to hold it again on their payments page.";
      if (state === "released") note = "Released. It isn't collected in this version; if a new version your client signs includes it, they're asked to hold it again.";
    } else if (openRequest && entry.owed && !requestValid) {
      state = "ready";
      note = "The amount changed since it was requested. Request it again to ask for the new amount.";
    } else state = openRequest ? "requested" : entry.owed ? "ready" : "not_due";

    facts.set(key, {
      node: {
        itemId: entry.itemId, itemName: entry.itemName, itemType: entry.itemType, nodeKey: entry.nodeKey, label: entry.label, method: entry.method,
        amount: entry.owed?.amount ?? null, state, held, charged, refunded, refundable,
        holdExpiresAt: liveHold?.expiresAt?.toISOString() ?? null, requestId: openRequest?.id ?? null, note,
        requestAmount: openRequest?.amount ?? null, requestFixed: !!openRequest?.difference && openRequest.versionNumber === signed?.number,
        canRenew: canRenew && (state === "held" || state === "due"),
        chargeable,
      },
      owed: entry.owed, liveHold, expiredHold, payments, openRequest, basis, canRehold, reholdFailed, toSettle,
    });
  }

  const nodes = [...facts.values()].map((fact) => fact.node);
  // Fees the provider kept, less what refunds gave back.
  const succeeded = operations.filter((operation) => operation.status === "succeeded");
  const fees = sum(succeeded.filter((operation) => operation.kind === "capture" || operation.kind === "charge").map((operation) => operation.fee ?? 0))
    - sum(succeeded.filter((operation) => operation.kind === "refund").map((operation) => operation.fee ?? 0));
  const charged = sum(nodes.map((node) => node.charged));
  const refunded = sum(nodes.map((node) => node.refunded));
  return {
    facts,
    nodes,
    collectable,
    /** The latest signed version's number: what a release made now is booked under. */
    versionNumber: signed?.number ?? null,
    summary: { held: sum(nodes.map((node) => node.held)), charged, refunded, fees, net: charged - refunded - fees },
  };
}

/** The payment history, newest first. Clients don't see fees or the provider's error codes. */
export function history({ operations, allocations, methods }: ProjectRecords, forClient: boolean): PaymentOperation[] {
  const methodLabel = new Map(methods.map((method) => [method.id, method.label]));
  return [...operations].reverse().map((operation) => ({
    id: operation.id, kind: operation.kind as PaymentOperation["kind"], status: operation.status as PaymentOperation["status"], reason: operation.reason, amount: operation.amount,
    fee: forClient ? null : operation.fee, net: forClient ? null : operation.net,
    parts: allocations.filter((allocation) => allocation.operationId === operation.id)
      .map((allocation) => ({ itemId: allocation.itemId, nodeKey: allocation.nodeKey, itemName: allocation.itemName, label: allocation.nodeLabel, amount: allocation.amount })),
    methodLabel: operation.methodId ? (methodLabel.get(operation.methodId) ?? null) : null,
    failure: operation.status === "failed" ? (forClient ? "This didn't go through." : `${operation.failureMessage ?? "Refused"}${operation.failureCode ? ` (${operation.failureCode})` : ""}`) : null,
    createdAt: operation.createdAt.toISOString(), completedAt: operation.completedAt?.toISOString() ?? null,
  }));
}

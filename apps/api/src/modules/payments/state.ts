import type { NodeState, PaymentNode, PaymentOperation, SnapshotItem } from "@setti/contracts";
import type { SignedVersion } from "../portal/index.js";
import { IN_FLIGHT, type Allocation, type Operation } from "./operations.js";
import { providerNamed } from "./providers/index.js";
import type { paymentMethods, paymentRequests } from "./schema.js";

/*
 * Where each schedule part's money stands, worked out from the records every time (T3): nothing about
 * payments is stored on items. The latest signed version says what is owed; operations say what moved.
 */

type Request = typeof paymentRequests.$inferSelect;
type Method = typeof paymentMethods.$inferSelect;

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
}

export interface ProjectRecords {
  signed: SignedVersion | null;
  operations: Operation[];
  allocations: Allocation[];
  requests: Request[];
  methods: Method[];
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

export function projectState({ signed, operations, allocations, requests, methods }: ProjectRecords) {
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
    // S4 #5: renewing needs the hold's own method, still saved, with a provider that holds.
    const renewFrom = liveHold ?? expiredHold;
    const renewMethod = renewFrom?.methodId ? methods.find((method) => method.id === renewFrom.methodId) : undefined;
    const canRenew = !!renewFrom && !!renewMethod && !renewMethod.removedAt && canHold(renewFrom.provider);

    // Money that moved against a different amount, or a part the latest signed version no longer owes (decision 47).
    const holding = liveHold !== null || charged - refunded > 0;
    const basisShifted = mine.some(({ operation, allocation }) => ((operation.id === liveHold?.id) || payments.some((payment) => payment.operation.id === operation.id)) && allocation.basisAmount !== entry.owed?.amount);
    const changed = holding && (entry.owed === null || basisShifted);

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
      note = entry.owed
        ? "Changed after payment. Settling the difference isn't in Setti yet: release or refund it for now, and collect the new amount once that's done."
        : "No longer approved in the latest signed version. Release or refund what was paid for it.";
    } else if (liveHold) state = "held";
    // A product charged in place of a hold and refunded in full under an earlier version is owed afresh
    // by a newer one, as a released hold would be (decision 38: both ways behave alike).
    else if (charged > 0 && !(entry.method === "hold" && refunded >= charged && entry.owed && !ok(["capture", "charge"]).some(({ allocation }) => allocation.versionNumber === entry.owed!.versionNumber))) {
      state = refunded >= charged ? "refunded" : "paid";
    }
    else if (entry.method === "hold") {
      state = releasedNow ? "released" : entry.owed ? "due" : "not_due";
      if (state === "due" && expiredHold) note = canRenew ? "The hold expired. Hold it again with the same payment method." : "The hold expired. Your client is asked to hold it again on their payments page.";
      if (state === "released") note = "Released. It isn't collected in this version; if a new version your client signs includes it, they're asked to hold it again.";
    } else if (openRequest && entry.owed && openRequest.amount !== entry.owed.amount) {
      state = "ready";
      note = "The amount changed since it was requested. Request it again to ask for the new amount.";
    } else state = openRequest ? "requested" : entry.owed ? "ready" : "not_due";

    facts.set(key, {
      node: {
        itemId: entry.itemId, itemName: entry.itemName, itemType: entry.itemType, nodeKey: entry.nodeKey, label: entry.label, method: entry.method,
        amount: entry.owed?.amount ?? null, state, held, charged, refunded, refundable,
        holdExpiresAt: liveHold?.expiresAt?.toISOString() ?? null, requestId: openRequest?.id ?? null, note,
        canRenew: canRenew && (state === "held" || state === "due"),
      },
      owed: entry.owed, liveHold, expiredHold, payments, openRequest,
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

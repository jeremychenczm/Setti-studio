import { z } from "zod";
import { PaymentMethod, PaymentNodeKey } from "./items.js";

/*
 * Payments (M4, DESIGN 6.9). Nothing here names a payment provider: the provider is a name the API
 * hands to the web app's checkout, together with data only that provider's checkout reads.
 */

// ── One part of an item's schedule, and where its money stands ───────────────

/**
 * - not_due: not approved in the latest signed version (or nothing signed yet), or a version sent before payments.
 * - due: a hold part that should be held now (the client authorizes it).
 * - ready: a request part the studio can ask for.
 * - requested: asked for; waiting for the client to pay.
 * - in_progress: money is moving (processing, waiting for the client's approval, or the result is being checked).
 * - held: held on the client's payment method, not yet charged.
 * - released: the hold was released and nothing was charged.
 * - paid: charged (refunds show separately).
 * - refunded: everything charged was refunded.
 * - changed: money moved on it, and a later signed version changed or dropped it; settling the changes
 *   brings it in line (decision 47, M5).
 */
export const NodeState = z.enum(["not_due", "due", "ready", "requested", "in_progress", "held", "released", "paid", "refunded", "changed"]);
export type NodeState = z.infer<typeof NodeState>;

export const PaymentNode = z.object({
  itemId: z.uuid(),
  itemName: z.string(),
  itemType: z.enum(["product", "work", "service", "allowance"]),
  nodeKey: PaymentNodeKey,
  label: z.string(),
  method: PaymentMethod,
  /** The part's amount in the latest signed version; null when it isn't in one. */
  amount: z.number().int().nullable(),
  state: NodeState,
  /** Live hold on it. */
  held: z.number().int(),
  /** Charged, before refunds. */
  charged: z.number().int(),
  refunded: z.number().int(),
  /** Charged − refunded − refunds still in progress. */
  refundable: z.number().int(),
  holdExpiresAt: z.iso.datetime().nullable(),
  /** The live payment request, if any, and what it asks for. */
  requestId: z.uuid().nullable(),
  requestAmount: z.number().int().nullable(),
  /** The request asks for what the latest signed version added, as part of settling it: it can't be withdrawn (M5). */
  requestFixed: z.boolean(),
  /** Something the studio should know: why it's blocked, or that a result needs checking by hand. */
  note: z.string().nullable(),
  /** The studio can renew (or hold again) with the hold's own saved method. */
  canRenew: z.boolean(),
  /** The most the live hold can be charged: the hold, or less once a settlement lowered it. */
  chargeable: z.number().int(),
});
export type PaymentNode = z.infer<typeof PaymentNode>;

export const OperationKind = z.enum(["save_method", "hold", "charge", "capture", "release", "refund"]);
export const OperationStatus = z.enum(["pending", "processing", "needs_buyer", "succeeded", "failed", "unknown", "needs_review"]);
export type OperationStatus = z.infer<typeof OperationStatus>;

/** One movement of money (or a try at one), as either side sees it in the payment history. */
export const PaymentOperation = z.object({
  id: z.uuid(),
  kind: OperationKind,
  status: OperationStatus,
  /** Why: "renewal" for a renewed hold, "renewed" for the hold it replaced, "settlement" for a step of settling changes, a capture's or refund's reason. */
  reason: z.string().nullable(),
  amount: z.number().int(),
  /** What the provider kept, when it has said; null until then. Studio side only (null for clients). */
  fee: z.number().int().nullable(),
  net: z.number().int().nullable(),
  parts: z.array(z.object({ itemId: z.uuid(), nodeKey: z.string(), itemName: z.string(), label: z.string(), amount: z.number().int() })),
  methodLabel: z.string().nullable(),
  failure: z.string().nullable(),
  createdAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});
export type PaymentOperation = z.infer<typeof PaymentOperation>;

// ── The studio's view ────────────────────────────────────────────────────────

export const PaymentsSummary = z.object({
  held: z.number().int(),
  charged: z.number().int(),
  refunded: z.number().int(),
  fees: z.number().int(),
  /** Charged − refunded − fees. */
  net: z.number().int(),
});

export const ProjectPayments = z.object({
  currency: z.string(),
  /** The signed version payments follow; null before anything is signed. `collectable` is false for one sent before payments. */
  version: z.object({ number: z.number().int(), collectable: z.boolean() }).nullable(),
  nodes: z.array(PaymentNode),
  summary: PaymentsSummary,
  operations: z.array(PaymentOperation),
  /** Whether new products are held (false: the provider charges them at once). */
  holds: z.boolean(),
});
export type ProjectPayments = z.infer<typeof ProjectPayments>;

export const NodeRef = z.object({ itemId: z.uuid(), nodeKey: PaymentNodeKey });
export type NodeRef = z.infer<typeof NodeRef>;

/** POST …/payments/requests: ask the client to pay these parts. */
export const RequestPayments = z.object({ nodes: z.array(NodeRef).min(1).max(100) });
export type RequestPayments = z.infer<typeof RequestPayments>;

/** Why a product was charged less than its hold (decision 53). */
export const CaptureReason = z.enum(["full", "lower_price", "fewer_units", "other"]);
export type CaptureReason = z.infer<typeof CaptureReason>;

/** POST …/payments/capture: the product was ordered; charge its hold (all of it, or less). The rest of the hold is released. */
export const CaptureInput = NodeRef.extend({ amount: z.number().int().min(1), reason: CaptureReason.default("full") });
export type CaptureInput = z.input<typeof CaptureInput>;

export const RefundReason = z.enum(["cancelled", "price_change", "goodwill", "other"]);
export const RefundInput = NodeRef.extend({ amount: z.number().int().min(1), reason: RefundReason.default("other") });
export type RefundInput = z.input<typeof RefundInput>;

/**
 * Every money-moving request carries one, made when the dialog opens (decision 45): sending the same
 * request again returns the first one's result instead of moving money twice.
 */
export const IdempotencyHeaders = z.object({ "idempotency-key": z.string().min(8).max(100) });

export const RequestParams = z.object({ projectId: z.uuid(), id: z.uuid() });

// ── Settling changes after payment (M5) ─────────────────────────────────────

export const SettlementStepKind = z.enum(["release", "limit", "rehold", "refund", "collect"]);

/** One part with money on it whose amount the latest signed version changed, and what settling it does. */
export const SettlementPart = z.object({
  itemId: z.uuid(),
  nodeKey: z.string(),
  itemName: z.string(),
  label: z.string(),
  /** What the money was booked against: version and amount. */
  before: z.object({ version: z.number().int(), amount: z.number().int() }),
  /** What the latest signed version owes; 0 when the part was dropped or rejected. */
  target: z.number().int(),
  held: z.number().int(),
  /** Charged and not refunded. */
  paid: z.number().int(),
  steps: z.array(z.object({ kind: SettlementStepKind, amount: z.number().int() })),
  /** Left for the client to hold again in the portal (a hold that couldn't be moved). */
  dueAfter: z.number().int(),
});
export type SettlementPart = z.infer<typeof SettlementPart>;

/** Why the studio kept part of a refund (decision 59). */
export const KeptReason = z.enum(["restocking_fee", "non_refundable_deposit", "other"]);
export type KeptReason = z.infer<typeof KeptReason>;

/** One step as carried out. A refund paid back from several payments is one step per payment, plus one for what was kept. */
export const SettledStep = z.object({
  kind: SettlementStepKind,
  amount: z.number().int(),
  /** Of a refund, the part the studio kept, and why. */
  kept: z.number().int(),
  keptReason: KeptReason.nullable(),
  /**
   * done: it took effect (a collect step: the request was made). moving: the provider hasn't finished.
   * waiting: the client is asked to approve it. failed: refused; retry it. retried: refused, and tried
   * again in the step after it. not_needed: it didn't happen, and isn't needed any more (the part got
   * there another way, a newer version replaced this settlement, or a newer version withdrew the request).
   */
  status: z.enum(["done", "moving", "waiting", "failed", "retried", "not_needed"]),
  /** Why it failed, for the studio; null for clients. */
  failure: z.string().nullable(),
  /** A collect step: whether the client has paid the request. Null for other steps. */
  paid: z.boolean().nullable(),
});
export type SettledStep = z.infer<typeof SettledStep>;

/** A settlement as recorded: what each part was worked out from, and its steps (decision 63: written once, never changed). */
export const SettlementRecord = z.object({
  id: z.uuid(),
  version: z.number().int(),
  /** settling: steps still moving or failed. settled: all done. superseded: a newer signed version replaced it (decision 64). */
  status: z.enum(["settling", "settled", "superseded"]),
  createdAt: z.iso.datetime(),
  settledAt: z.iso.datetime().nullable(),
  parts: z.array(z.object({
    itemId: z.uuid(),
    nodeKey: z.string(),
    itemName: z.string(),
    label: z.string(),
    before: z.object({ version: z.number().int(), amount: z.number().int() }),
    target: z.number().int(),
    held: z.number().int(),
    paid: z.number().int(),
    steps: z.array(SettledStep),
  })),
});
export type SettlementRecord = z.infer<typeof SettlementRecord>;

export const SettlementPreview = z.object({
  /** The signed version the money would be brought in line with; null before anything is signed. */
  version: z.number().int().nullable(),
  parts: z.array(SettlementPart),
  /** Money that moves: refunded, released from holds, and asked for. New holds and limits show per part. */
  totals: z.object({ refund: z.number().int(), release: z.number().int(), collect: z.number().int() }),
  /** Why it can't be settled right now (money still moving), or null. */
  blocked: z.string().nullable(),
  /** Sent back with Settle: if the money moved since, the server says so instead of settling something else (decision 63). */
  fingerprint: z.string(),
  /** Settlements so far, newest first. */
  settlements: z.array(SettlementRecord),
});
export type SettlementPreview = z.infer<typeof SettlementPreview>;

/** POST …/payments/settlement: settle the latest signed version, keeping part of some refunds (decision 59). */
export const SettleInput = z.object({
  fingerprint: z.string().min(1).max(128),
  keep: z.array(NodeRef.extend({ amount: z.number().int().min(1), reason: KeptReason })).max(500).default([]),
});
export type SettleInput = z.input<typeof SettleInput>;

// ── The client's view ────────────────────────────────────────────────────────

export const SavedMethod = z.object({ id: z.uuid(), kind: z.enum(["wallet", "card", "bank"]), label: z.string(), createdAt: z.iso.datetime() });
export type SavedMethod = z.infer<typeof SavedMethod>;

/** What the web app needs to show a provider's checkout: its name and its public settings (never a secret). */
export const CheckoutConfig = z.object({ provider: z.string(), settings: z.record(z.string(), z.string()) });
export type CheckoutConfig = z.infer<typeof CheckoutConfig>;

export const ClientPayments = z.object({
  currency: z.string(),
  version: z.object({ number: z.number().int(), collectable: z.boolean() }).nullable(),
  /** Products to hold now, and the parts the studio has asked for. */
  toHold: z.array(z.object({
    itemId: z.uuid(), nodeKey: z.string(), itemName: z.string(), amount: z.number().int(),
    /** The hold this one replaces once it's in place: a settlement couldn't move it to the new amount (M5 decision 57). */
    replaces: z.number().int().nullable(),
  })),
  requested: z.array(z.object({ id: z.uuid(), itemId: z.uuid(), nodeKey: z.string(), itemName: z.string(), label: z.string(), amount: z.number().int(), requestedAt: z.iso.datetime() })),
  /** Started and waiting for this client (approve with the provider, or still processing). */
  open: z.array(z.object({ operationId: z.uuid(), provider: z.string(), kind: OperationKind, status: OperationStatus, amount: z.number().int(), checkout: z.record(z.string(), z.unknown()).nullable() })),
  nodes: z.array(PaymentNode),
  methods: z.array(SavedMethod),
  operations: z.array(PaymentOperation),
  checkout: CheckoutConfig,
  /** What the provider can do: whether payment methods can be saved, and whether products are held or charged at once. */
  savesMethods: z.boolean(),
  holds: z.boolean(),
  /** Settlements of changes after payment, newest first (M5). */
  settlements: z.array(SettlementRecord),
});
export type ClientPayments = z.infer<typeof ClientPayments>;

/** The start of something the client finishes with the provider: the operation to finish, and what that provider's checkout needs. */
export const CheckoutStart = z.object({ operationId: z.uuid(), provider: z.string(), data: z.record(z.string(), z.unknown()) });
export type CheckoutStart = z.infer<typeof CheckoutStart>;

/** Pay requested parts, or authorize one product's hold (only when payment methods can't be saved). */
export const StartCheckout = z.object({
  target: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("requests"), requestIds: z.array(z.uuid()).min(1).max(100) }),
    z.object({ kind: z.literal("hold"), itemId: z.uuid(), nodeKey: PaymentNodeKey }),
  ]),
  saveMethod: z.boolean().default(false),
});
export type StartCheckout = z.input<typeof StartCheckout>;

export const FinishInput = z.object({ operationId: z.uuid() });
export const PlaceHolds = z.object({ methodId: z.uuid() });
export const PayWithSaved = z.object({ requestIds: z.array(z.uuid()).min(1).max(100), methodId: z.uuid() });
export type PayWithSaved = z.infer<typeof PayWithSaved>;
export const MethodParams = z.object({ projectId: z.uuid(), id: z.uuid() });

/** Shown and stored word for word when a client saves a payment method (decision 52). */
export const SAVE_METHOD_STATEMENT = "I allow the studio to hold and charge this payment method for the items I approve in this project, and to renew holds before they expire.";

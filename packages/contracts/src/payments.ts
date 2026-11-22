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
 * - changed: money moved on it, and a later signed version changed or dropped it; only release and refund
 *   are open until changes are settled (decision 47).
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
  /** The live payment request, if any. */
  requestId: z.uuid().nullable(),
  /** Something the studio should know: why it's blocked, or that a result needs checking by hand. */
  note: z.string().nullable(),
  /** The studio can renew (or hold again) with the hold's own saved method. */
  canRenew: z.boolean(),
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
  /** Why: "renewal" for a renewed hold, "renewed" for the hold it replaced, a capture's or refund's reason. */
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
  toHold: z.array(z.object({ itemId: z.uuid(), nodeKey: z.string(), itemName: z.string(), amount: z.number().int() })),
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

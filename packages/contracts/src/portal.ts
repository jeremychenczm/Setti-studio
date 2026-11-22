import { z } from "zod";

// ── Inviting a client (designer side) ─────────────────────────────────────────

/** POST /api/projects/:projectId/invitations */
export const InviteClient = z.object({ name: z.string().trim().min(1).max(120), email: z.email().max(200) });
export type InviteClient = z.infer<typeof InviteClient>;

/** The link to send the client. The token in it is shown this once; only its hash is stored. */
export const Invitation = z.object({ id: z.uuid(), url: z.string() });
export type Invitation = z.infer<typeof Invitation>;

/** Someone invited to a project, or who has accepted and can open it. `id` is the invitation's or the access's. */
export const ProjectClient = z.object({
  id: z.uuid(),
  status: z.enum(["invited", "active"]),
  name: z.string(),
  email: z.string(),
  /** For active clients: the email of the account that accepted, which may differ from the invited one. */
  accountEmail: z.string().nullable(),
  since: z.iso.datetime(),
});
export type ProjectClient = z.infer<typeof ProjectClient>;

export const InvitationParams = z.object({ projectId: z.uuid(), id: z.uuid() });
export const AccessParams = z.object({ projectId: z.uuid(), accessId: z.uuid() });

// ── Accepting (client side) ──────────────────────────────────────────────────

export const TokenParams = z.object({ token: z.string().min(20).max(100) });

/** GET /api/invitations/:token: enough to show who invited whom, before signing in. */
export const InvitationInfo = z.object({
  projectName: z.string(),
  studioName: z.string(),
  email: z.string(),
  /** False once accepted or revoked. */
  usable: z.boolean(),
});
export type InvitationInfo = z.infer<typeof InvitationInfo>;

/** A project a client can open in the portal. */
export const PortalProject = z.object({
  id: z.uuid(),
  name: z.string(),
  studioName: z.string(),
  /** Items in the version waiting for this client that have no decision yet. */
  toReview: z.number().int(),
});
export type PortalProject = z.infer<typeof PortalProject>;

// ── Versions: what the client is asked to approve (decisions 24–28) ───────────

/**
 * One item as the client sees it in a version: a whitelist, so nothing the studio keeps private
 * (cost, markup, profit, supplier links, SKUs, contractors) can slip in when items gain fields.
 */
const snapshotItemFields = {
  itemId: z.uuid(),
  /** The item's version when sent: a later change shows as "Changed since Vn". */
  itemVersion: z.number().int(),
  type: z.enum(["product", "work", "service", "allowance"]),
  name: z.string(),
  description: z.string(),
  unit: z.string(),
  quantity: z.number(),
  unitPrice: z.number().int(),
  lineTotal: z.number().int(),
  rooms: z.array(z.strictObject({ name: z.string().nullable(), quantity: z.number(), amount: z.number().int() })),
  specs: z.array(z.strictObject({ label: z.string(), value: z.string() })),
  /** Products: brand, dimensions, finish. Work packages: trade. */
  details: z.record(z.string(), z.string()),
  /** The version's own copies of the pictures: where to fetch each, and the SHA-256 of its bytes. */
  images: z.array(z.strictObject({ position: z.number().int(), sha256: z.string() })),
  /** Against the last signed version (`basedOn`): new, changed or the same; null when there is none. */
  change: z.enum(["new", "changed", "same"]).nullable(),
};

/** One part of an item's payment schedule as agreed: its share of the item's total, to the cent. */
export const SnapshotPaymentNode = z.strictObject({ key: z.string(), label: z.string(), percentBps: z.number().int(), amount: z.number().int() });
export type SnapshotPaymentNode = z.infer<typeof SnapshotPaymentNode>;

export const SnapshotItem = z.strictObject({
  ...snapshotItemFields,
  tax: z.number().int(),
  /** Line total + tax. */
  total: z.number().int(),
  /** How the item is paid and its schedule (decision 41). Null in versions sent before payments existed (format 1). */
  payment: z.strictObject({ method: z.enum(["hold", "request"]), nodes: z.array(SnapshotPaymentNode) }).nullable(),
});
export type SnapshotItem = z.infer<typeof SnapshotItem>;

const snapshotFields = {
  projectName: z.string(),
  currency: z.string(),
  number: z.number().int(),
  sentAt: z.iso.datetime(),
  /** The signed version this one was compared with (decision 28). */
  basedOn: z.number().int().nullable(),
};
const removedFormat1 = z.strictObject({ itemId: z.uuid(), name: z.string(), lineTotal: z.number().int() });

/**
 * The whole version as sent. Stored as canonical JSON text; its SHA-256 is the version's hash.
 * Format 2 (M4) adds tax and payment schedules; `total` includes tax.
 */
export const Snapshot = z.strictObject({
  format: z.union([z.literal(1), z.literal(2)]),
  ...snapshotFields,
  /** Line totals before tax. */
  subtotal: z.number().int(),
  tax: z.number().int(),
  total: z.number().int(),
  items: z.array(SnapshotItem),
  /** Items in `basedOn` that this version no longer has, with the total the client saw. */
  removed: z.array(removedFormat1.extend({ total: z.number().int() })),
});
export type Snapshot = z.infer<typeof Snapshot>;

/** How versions sent before M4 were stored: no tax, no schedule, `total` before tax. */
const SnapshotFormat1 = z.strictObject({
  format: z.literal(1),
  ...snapshotFields,
  total: z.number().int(),
  items: z.array(z.strictObject(snapshotItemFields)),
  removed: z.array(removedFormat1),
});

/**
 * Read a stored snapshot (the text that was hashed). A format-1 one reads as untaxed with no payment
 * schedule, so it can be shown and compared but never collected (decision 47).
 */
export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as { format?: unknown };
  if (raw.format !== 1) return Snapshot.parse(raw);
  const old = SnapshotFormat1.parse(raw);
  return {
    ...old,
    subtotal: old.total,
    tax: 0,
    items: old.items.map((item) => ({ ...item, tax: 0, total: item.lineTotal, payment: null })),
    removed: old.removed.map((item) => ({ ...item, total: item.lineTotal })),
  };
}

export const VersionStatus = z.enum(["pending", "signed", "withdrawn"]);
export type VersionStatus = z.infer<typeof VersionStatus>;

export const VersionSummary = z.object({
  number: z.number().int(),
  status: VersionStatus,
  sentAt: z.iso.datetime(),
  signedAt: z.iso.datetime().nullable(),
  withdrawnAt: z.iso.datetime().nullable(),
  itemCount: z.number().int(),
  total: z.number().int(),
  snapshotHash: z.string(),
});
export type VersionSummary = z.infer<typeof VersionSummary>;

// ── Decisions and signatures ─────────────────────────────────────────────────

export const DecisionKind = z.enum(["approved", "rejected"]);

/** A client's decision on one item of a version. A rejection says why. */
export const DecisionInput = z.object({ decision: DecisionKind, comment: z.string().trim().max(1000).default("") })
  .refine((input) => input.decision === "approved" || input.comment.length > 0, { message: "Say why you're rejecting this item.", path: ["comment"] });
export type DecisionInput = z.input<typeof DecisionInput>;

export const Decision = z.object({
  itemId: z.uuid(),
  decision: DecisionKind,
  comment: z.string(),
  decidedByName: z.string(),
  decidedAt: z.iso.datetime(),
  /** Set when the decision came over unchanged from that signed version; the client can still change it. */
  carriedFrom: z.number().int().nullable(),
});
export type Decision = z.infer<typeof Decision>;

/** What the client agrees to when signing; stored word for word with each signature. */
export const SIGN_STATEMENT = "I have reviewed the items and prices in this version and approve the items marked Approved.";

/** POST …/sign: the full name as typed, the revision the client saw, and the agreement. */
export const SignInput = z.object({ name: z.string().trim().min(1).max(120), revision: z.number().int(), agree: z.literal(true) });
export type SignInput = z.infer<typeof SignInput>;

/** The receipt: who signed, what they saw (the snapshot hash) and what they decided, sealed by one more hash. */
export const Signature = z.object({
  name: z.string(),
  accountEmail: z.string(),
  invitedEmail: z.string(),
  statement: z.string(),
  signedAt: z.iso.datetime(),
  ip: z.string(),
  userAgent: z.string(),
  snapshotHash: z.string(),
  decisions: z.array(Decision),
  receiptHash: z.string(),
});
export type Signature = z.infer<typeof Signature>;

export const Version = VersionSummary.extend({
  snapshot: Snapshot,
  /** Goes up with every client decision; signing must name the revision the client saw. */
  revision: z.number().int(),
  decisions: z.array(Decision),
  signature: Signature.nullable(),
});
export type Version = z.infer<typeof Version>;

export const DecisionParams = z.object({ projectId: z.uuid(), number: z.coerce.number().int().min(1).max(1_000_000), itemId: z.uuid() });

export const VersionParams = z.object({ projectId: z.uuid(), number: z.coerce.number().int().min(1).max(1_000_000) });
export const VersionImageParams = VersionParams.extend({ index: z.coerce.number().int().min(0).max(100_000) });

/** Where an item stands with the client: its state in the latest version that holds it, and whether it changed since. */
export const ItemStatus = z.object({
  itemId: z.uuid(),
  versionNumber: z.number().int().nullable(),
  state: z.enum(["not_sent", "waiting", "approved", "rejected"]),
  /** The item was edited after that version was sent: "Changed since Vn". */
  changed: z.boolean(),
});
export type ItemStatus = z.infer<typeof ItemStatus>;

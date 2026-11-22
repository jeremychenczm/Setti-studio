import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { studios, users } from "../../shared/auth/schema.js";
import { items } from "../items/schema.js";
import { projects } from "../projects/schema.js";

const at = (name: string) => timestamp(name, { withTimezone: true });
const money = (name: string) => bigint(name, { mode: "number" });

/*
 * Payments (DESIGN 6.9). No table is shaped after a provider: `provider` is a name, the `*_ref` columns
 * hold that provider's ids, and everything else is Setti's own idea of money.
 */

/** A payment method a client saved for one project; it belongs to that client alone (decision 52). */
export const paymentMethods = pgTable("payment_methods", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id),
  provider: text("provider").notNull(),
  /** The provider's token for it. */
  providerRef: text("provider_ref").notNull(),
  kind: text("kind").notNull(),
  label: text("label").notNull(),
  /** What the client agreed to when saving it, word for word. */
  statement: text("statement").notNull(),
  /** The save_method operation it came from, so finishing that operation twice saves it once. */
  operationId: uuid("operation_id").notNull().unique(),
  createdAt: at("created_at").notNull().defaultNow(),
  removedAt: at("removed_at"),
}, (t) => [check("payment_methods_kind_valid", sql`${t.kind} IN ('wallet', 'card', 'bank')`)]);

/**
 * One intended call to a provider, written before the call and completed from its result (applyResult).
 * The row's id is the reference the provider keeps with it, so a lost answer can be looked up.
 */
export const paymentOperations = pgTable("payment_operations", {
  id: uuid("id").primaryKey(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  provider: text("provider").notNull(),
  methodId: uuid("method_id").references(() => paymentMethods.id),
  /** A capture or release points at its hold; a refund at the payment it returns; a renewal at the hold it replaces. */
  parentId: uuid("parent_id"),
  /** The client approves it with the provider (a checkout), rather than a saved method or the studio starting it. */
  viaCheckout: boolean("via_checkout").notNull().default(false),
  /** A checkout that also saves the client's payment method. */
  saveMethod: boolean("save_method").notNull().default(false),
  amount: money("amount").notNull(),
  currency: text("currency").notNull(),
  status: text("status").notNull().default("pending"),
  /** The checkout or setup the client approves (an order, a setup token); `providerRef` is what it became. */
  checkoutRef: text("checkout_ref"),
  providerRef: text("provider_ref"),
  /** What the provider's checkout needs to carry on (an approval link, an order id). */
  buyerData: jsonb("buyer_data"),
  /** For a hold, or a product charged in place of a hold: its one schedule part (decision 50 keeps one live per part). */
  itemId: uuid("item_id"),
  nodeKey: text("node_key"),
  slot: text("slot"),
  expiresAt: at("expires_at"),
  endedAt: at("ended_at"),
  endReason: text("end_reason"),
  fee: money("fee"),
  net: money("net"),
  reason: text("reason"),
  failureCode: text("failure_code"),
  failureMessage: text("failure_message"),
  /** The Idempotency-Key of the request that started it (decision 45). */
  clientKey: text("client_key"),
  requestedBy: uuid("requested_by").notNull().references(() => users.id),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
  completedAt: at("completed_at"),
}, (t) => [
  index("payment_operations_project_idx").on(t.projectId, t.createdAt),
  unique("payment_operations_client_key_unique").on(t.studioId, t.clientKey),
  // One hold (or a charge in its place) at a time per part and slot; a renewal takes the other slot until it wins.
  uniqueIndex("payment_operations_one_live_hold").on(t.itemId, t.nodeKey, t.slot).where(sql`${t.itemId} IS NOT NULL AND ${t.endedAt} IS NULL`),
  check("payment_operations_kind_valid", sql`${t.kind} IN ('save_method', 'hold', 'charge', 'capture', 'release', 'refund')`),
  check("payment_operations_status_valid", sql`${t.status} IN ('pending', 'processing', 'needs_buyer', 'succeeded', 'failed', 'unknown', 'needs_review')`),
  check("payment_operations_slot_valid", sql`${t.slot} IS NULL OR ${t.slot} IN ('live', 'renewing')`),
  check("payment_operations_amount_not_negative", sql`${t.amount} >= 0`),
]);

/** How an operation's amount splits over schedule parts, and what each part was worth when the money moved (decision 47). */
export const paymentAllocations = pgTable("payment_allocations", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  operationId: uuid("operation_id").notNull().references(() => paymentOperations.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id),
  nodeKey: text("node_key").notNull(),
  /** The item's name and the part's label when the money moved, so the history reads the same after renames. */
  itemName: text("item_name").notNull(),
  itemType: text("item_type").notNull(),
  nodeLabel: text("node_label").notNull(),
  /** How the part is paid: held then charged, or collected on request. */
  method: text("method").notNull(),
  amount: money("amount").notNull(),
  versionNumber: integer("version_number").notNull(),
  basisAmount: money("basis_amount").notNull(),
}, (t) => [
  index("payment_allocations_item_idx").on(t.itemId, t.nodeKey),
  check("payment_allocations_amount_positive", sql`${t.amount} > 0`),
]);

/** The studio asking the client to pay one schedule part; a payment claims it (decision 48). */
export const paymentRequests = pgTable("payment_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id),
  nodeKey: text("node_key").notNull(),
  itemName: text("item_name").notNull(),
  nodeLabel: text("node_label").notNull(),
  amount: money("amount").notNull(),
  versionNumber: integer("version_number").notNull(),
  /** Asks for what a settlement found the new version adds to the part (M5 decision 65), not the part's whole amount. */
  difference: boolean("difference").notNull().default(false),
  /** The payment working on it now; cleared again if that payment fails. */
  operationId: uuid("operation_id").references(() => paymentOperations.id),
  requestedBy: uuid("requested_by").notNull().references(() => users.id),
  requestedAt: at("requested_at").notNull().defaultNow(),
  paidAt: at("paid_at"),
  cancelledAt: at("cancelled_at"),
}, (t) => [
  uniqueIndex("payment_requests_one_open").on(t.itemId, t.nodeKey).where(sql`${t.paidAt} IS NULL AND ${t.cancelledAt} IS NULL`),
]);

/**
 * Settling one signed version's changes after payment (M5): one per project and version. "settled" means
 * every provider step has ended and every difference request exists; whether those are paid shows apart.
 */
export const paymentSettlements = pgTable("payment_settlements", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  versionNumber: integer("version_number").notNull(),
  status: text("status").notNull().default("settling"),
  /** The Idempotency-Key of the request that started it: the same key gets this settlement back. */
  clientKey: text("client_key").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: at("created_at").notNull().defaultNow(),
  settledAt: at("settled_at"),
}, (t) => [
  unique("payment_settlements_version_unique").on(t.projectId, t.versionNumber),
  check("payment_settlements_status_valid", sql`${t.status} IN ('settling', 'settled', 'superseded')`),
]);

/**
 * One step of a settlement for one part, with the facts it was worked out from (for the record) and how
 * it was carried out: a provider operation, a difference request, or nothing to call (a lower charge limit).
 * A part's basis moves to the settlement's version once all its steps are done (decision 61).
 */
export const paymentSettlementSteps = pgTable("payment_settlement_steps", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  settlementId: uuid("settlement_id").notNull().references(() => paymentSettlements.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id),
  nodeKey: text("node_key").notNull(),
  itemName: text("item_name").notNull(),
  nodeLabel: text("node_label").notNull(),
  basisVersion: integer("basis_version").notNull(),
  basisAmount: money("basis_amount").notNull(),
  target: money("target").notNull(),
  held: money("held").notNull(),
  paid: money("paid").notNull(),
  kind: text("kind").notNull(),
  amount: money("amount").notNull(),
  /** Part of a refund the studio kept (decision 59), and why. */
  kept: money("kept").notNull().default(0),
  keptReason: text("kept_reason"),
  operationId: uuid("operation_id").references(() => paymentOperations.id),
  requestId: uuid("request_id").references(() => paymentRequests.id),
  /** For a step with no provider call: when it took effect. A step with an operation is done when that succeeds. */
  doneAt: at("done_at"),
  /** A failed step that was tried again (a new step row took its place): it no longer counts. */
  retriedAt: at("retried_at"),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [
  index("payment_settlement_steps_part_idx").on(t.itemId, t.nodeKey),
  check("payment_settlement_steps_kind_valid", sql`${t.kind} IN ('release', 'limit', 'rehold', 'refund', 'collect')`),
  check("payment_settlement_steps_amounts", sql`${t.amount} >= 0 AND ${t.kept} >= 0 AND ${t.kept} <= ${t.amount}`),
]);

/** Every HTTP call to a provider, for the record; the money logic never reads it. Secrets are left out. */
export const providerCalls = pgTable("provider_calls", {
  id: uuid("id").primaryKey().defaultRandom(),
  operationId: uuid("operation_id"),
  provider: text("provider").notNull(),
  call: text("call").notNull(),
  httpStatus: integer("http_status"),
  requestId: text("request_id"),
  debugId: text("debug_id"),
  request: jsonb("request"),
  response: jsonb("response"),
  durationMs: integer("duration_ms"),
  createdAt: at("created_at").notNull().defaultNow(),
});

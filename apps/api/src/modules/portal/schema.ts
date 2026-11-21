import { sql } from "drizzle-orm";
import { bigint, check, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { studios, users } from "../../shared/auth/schema.js";
import { contacts } from "../contacts/schema.js";
import { projects } from "../projects/schema.js";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** A one-time link that lets a client into one project. Only the token's SHA-256 is kept. */
export const portalInvitations = pgTable("portal_invitations", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id").notNull().references(() => contacts.id),
  tokenHash: text("token_hash").notNull().unique(),
  invitedBy: uuid("invited_by").notNull().references(() => users.id),
  createdAt: at("created_at").notNull().defaultNow(),
  acceptedAt: at("accepted_at"),
  acceptedBy: uuid("accepted_by").references(() => users.id),
  revokedAt: at("revoked_at"),
});

/**
 * Who may open a project in the portal: the account that accepted an invitation (decision 23), never
 * anyone matched by email. Revoking keeps the row for the record.
 */
export const portalAccess = pgTable("portal_access", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id").notNull().references(() => contacts.id),
  invitationId: uuid("invitation_id").notNull().references(() => portalInvitations.id),
  createdAt: at("created_at").notNull().defaultNow(),
  revokedAt: at("revoked_at"),
}, (t) => [
  // One live access per person per project; accepting a second invitation for it just reuses the first.
  uniqueIndex("portal_access_live_unique").on(t.projectId, t.userId).where(sql`${t.revokedAt} IS NULL`),
]);

/**
 * A version sent to the client: the snapshot is canonical JSON text, stored exactly as hashed, so the
 * hash can always be recomputed from what is stored (jsonb would reorder keys). Never edited once sent.
 */
export const portalVersions = pgTable("portal_versions", {
  id: uuid("id").primaryKey(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  number: integer("number").notNull(),
  status: text("status").notNull().default("pending"),
  snapshot: text("snapshot").notNull(),
  snapshotHash: text("snapshot_hash").notNull(),
  itemCount: integer("item_count").notNull(),
  total: bigint("total", { mode: "number" }).notNull(),
  /** Goes up with every client decision; signing names the revision the client saw (decision 27). */
  revision: integer("revision").notNull().default(0),
  sentBy: uuid("sent_by").notNull().references(() => users.id),
  sentAt: at("sent_at").notNull(),
  signedAt: at("signed_at"),
  withdrawnAt: at("withdrawn_at"),
}, (t) => [
  unique("portal_versions_number_unique").on(t.projectId, t.number),
  // One version waiting for the client per project (decision 26).
  uniqueIndex("portal_versions_one_pending").on(t.projectId).where(sql`${t.status} = 'pending'`),
  check("portal_versions_status_valid", sql`${t.status} IN ('pending', 'signed', 'withdrawn')`),
]);

/** The version's own copies of its items' pictures, so later edits to the items can't change it. */
export const portalVersionImages = pgTable("portal_version_images", {
  id: uuid("id").primaryKey().defaultRandom(),
  versionId: uuid("version_id").notNull().references(() => portalVersions.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  storageKey: text("storage_key").notNull(),
  contentType: text("content_type").notNull(),
  /** The item image this was copied from, so the studio can see when an item's pictures change. */
  sourceImageId: uuid("source_image_id"),
}, (t) => [unique("portal_version_images_position_unique").on(t.versionId, t.position)]);

/** A client's current decision on one item of a pending version; frozen into the signature when signed. */
export const portalDecisions = pgTable("portal_decisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  versionId: uuid("version_id").notNull().references(() => portalVersions.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull(),
  decision: text("decision").notNull(),
  comment: text("comment").notNull().default(""),
  decidedBy: uuid("decided_by").notNull().references(() => users.id),
  decidedByName: text("decided_by_name").notNull(),
  decidedAt: at("decided_at").notNull(),
  /** The signed version this decision came over from unchanged (decision 28); cleared when the client changes it. */
  carriedFrom: integer("carried_from"),
}, (t) => [
  unique("portal_decisions_item_unique").on(t.versionId, t.itemId),
  check("portal_decisions_kind_valid", sql`${t.decision} IN ('approved', 'rejected')`),
]);

/**
 * The signed receipt. Decisions are copied in as canonical JSON text, so the receipt never depends on
 * rows that could change; receipt_hash seals the snapshot hash, the decisions, the signer and the time.
 */
export const portalSignatures = pgTable("portal_signatures", {
  id: uuid("id").primaryKey().defaultRandom(),
  versionId: uuid("version_id").notNull().unique().references(() => portalVersions.id, { onDelete: "cascade" }),
  signerId: uuid("signer_id").notNull().references(() => users.id),
  name: text("name").notNull(),
  accountEmail: text("account_email").notNull(),
  invitedEmail: text("invited_email").notNull(),
  statement: text("statement").notNull(),
  signedAt: at("signed_at").notNull(),
  ip: text("ip").notNull(),
  userAgent: text("user_agent").notNull(),
  snapshotHash: text("snapshot_hash").notNull(),
  decisions: text("decisions").notNull(),
  receiptHash: text("receipt_hash").notNull(),
});

import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { studios } from "../../shared/auth/schema.js";
import { projects } from "../projects/schema.js";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** Rooms or areas of one project ("Living room", "Kitchen"). */
export const areas = pgTable("areas", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [
  // "Kitchen" and "kitchen" are the same room.
  uniqueIndex("areas_project_name_unique").on(t.projectId, sql`lower(${t.name})`),
  // The target of placements' (project_id, area_id) key: a placement can only use a room of its own project.
  unique("areas_project_id_unique").on(t.projectId, t.id),
]);

/** The working draft of every item; versions (M3) snapshot it. Removal is soft. */
export const items = pgTable("items", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  unit: text("unit").notNull().default("ea"),
  // bigint: a price set from a cost and a large markup can pass 2^31 cents.
  unitCostCents: bigint("unit_cost_cents", { mode: "number" }),
  unitPriceCents: bigint("unit_price_cents", { mode: "number" }),
  /** Type-specific fields, checked against the type's schema in contracts. */
  details: jsonb("details").notNull().default({}),
  specs: jsonb("specs").notNull().default([]),
  /** Whether the project's tax rate applies (decision 40). */
  taxable: boolean("taxable").notNull(),
  /** The payment schedule (contracts PaymentTerms, every part with its key; decision 41). A product has none: it's paid in full with a hold. */
  paymentTerms: jsonb("payment_terms"),
  removedAt: at("removed_at"),
  version: integer("version").notNull().default(1),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
}, (t) => [
  index("items_project_idx").on(t.projectId, t.createdAt),
  check("items_type_valid", sql`${t.type} IN ('product', 'work', 'service', 'allowance')`),
  check("items_cost_only_for_goods", sql`${t.type} IN ('product', 'work') OR ${t.unitCostCents} IS NULL`),
  // A product is paid in full with a hold; its schedule is fixed.
  check("items_product_terms_fixed", sql`${t.type} <> 'product' OR ${t.paymentTerms} IS NULL`),
  check("items_terms_stored", sql`${t.type} = 'product' OR ${t.paymentTerms} IS NOT NULL`),
  check("items_amounts_not_negative", sql`coalesce(${t.unitCostCents}, 0) >= 0 AND coalesce(${t.unitPriceCents}, 0) >= 0`),
]);

/** Pictures of an item; the file sits in storage under `storage_key`. The lowest position is the cover. */
export const itemImages = pgTable("item_images", {
  id: uuid("id").primaryKey(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  storageKey: text("storage_key").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  position: integer("position").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [index("item_images_item_idx").on(t.itemId, t.position)]);

/** How many of an item go into each room; the item's quantity is their sum. A null room means "no room". */
export const itemPlacements = pgTable("item_placements", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull(),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  areaId: uuid("area_id"),
  quantityMilli: integer("quantity_milli").notNull(),
}, (t) => [
  unique("item_placements_item_area_unique").on(t.itemId, t.areaId).nullsNotDistinct(),
  foreignKey({ name: "item_placements_area_in_project_fk", columns: [t.projectId, t.areaId], foreignColumns: [areas.projectId, areas.id] }).onDelete("restrict"),
  check("item_placements_quantity_positive", sql`${t.quantityMilli} > 0`),
]);

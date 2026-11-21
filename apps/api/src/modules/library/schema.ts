import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { studios } from "../../shared/auth/schema.js";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** The studio's own catalogue of products it uses again and again. No prices: those belong to a project (decision 30). */
export const libraryProducts = pgTable("library_products", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  brand: text("brand").notNull().default(""),
  sku: text("sku").notNull().default(""),
  url: text("url").notNull().default(""),
  dimensions: text("dimensions").notNull().default(""),
  finish: text("finish").notNull().default(""),
  description: text("description").notNull().default(""),
  unit: text("unit").notNull().default("ea"),
  /** A key of CATEGORIES in contracts; the pair is checked there. */
  category: text("category").notNull(),
  subcategory: text("subcategory").notNull(),
  specs: jsonb("specs").notNull().default([]),
  archivedAt: at("archived_at"),
  version: integer("version").notNull().default(1),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
}, (t) => [index("library_products_studio_idx").on(t.studioId, t.updatedAt)]);

/** Pictures of a library product; the lowest position is the cover. */
export const libraryImages = pgTable("library_images", {
  id: uuid("id").primaryKey(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => libraryProducts.id, { onDelete: "cascade" }),
  storageKey: text("storage_key").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  position: integer("position").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [index("library_images_product_idx").on(t.productId, t.position)]);

/** Every "Add from a web page" attempt: the daily limit counts these, and they show what reading pages costs. */
export const libraryExtractions = pgTable("library_extractions", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  /** "ok", or the error code the designer saw ("unreadable", "blocked_address", ...). */
  outcome: text("outcome").notNull().default("pending"),
  /** Why it failed, for the operator; never shown to the designer. */
  detail: text("detail").notNull().default(""),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  createdAt: at("created_at").notNull().defaultNow(),
  finishedAt: at("finished_at"),
}, (t) => [index("library_extractions_studio_idx").on(t.studioId, t.createdAt)]);

import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { studios } from "../../shared/auth/schema.js";

const at = (name: string) => timestamp(name, { withTimezone: true });

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  clientName: text("client_name").notNull().default(""),
  scope: text("scope").notNull().default(""),
  status: text("status").notNull().default("planned"),
  startsOn: date("starts_on"),
  endsOn: date("ends_on"),
  /** Locked once the project has priced items (items registers that check). */
  currency: text("currency").notNull().default("USD"),
  /** Markup applied when an item gets a cost but no price, in basis points (3000 = 30%). */
  defaultMarkupBps: integer("default_markup_bps").notNull().default(0),
  /** Sales tax on taxable items, in basis points (decision 40). */
  taxRateBps: integer("tax_rate_bps").notNull().default(0),
  archivedAt: at("archived_at"),
  version: integer("version").notNull().default(1),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
}, (t) => [
  index("projects_studio_updated_idx").on(t.studioId, t.updatedAt),
  check("projects_status_valid", sql`${t.status} IN ('planned', 'active', 'on_hold', 'completed', 'cancelled')`),
  check("projects_currency_valid", sql`${t.currency} IN ('USD', 'EUR', 'GBP', 'CAD', 'AUD')`),
  check("projects_tax_rate_range", sql`${t.taxRateBps} BETWEEN 0 AND 5000`),
  check("projects_dates_in_order", sql`${t.startsOn} IS NULL OR ${t.endsOn} IS NULL OR ${t.endsOn} >= ${t.startsOn}`),
]);

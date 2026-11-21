/** The tables Better Auth reads and writes. A studio is Better Auth's organization; ids are uuids. */
import { boolean, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { withTimezone: true });

export const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: at("created_at").defaultNow().notNull(),
  updatedAt: at("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
});

export const authSessions = pgTable("auth_sessions", {
  id: uuid("id").primaryKey(),
  expiresAt: at("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: at("created_at").defaultNow().notNull(),
  updatedAt: at("updated_at").$onUpdate(() => new Date()).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** The studio this session works in, set from the user's memberships when the session starts. */
  activeOrganizationId: uuid("active_organization_id"),
}, (t) => [index("auth_sessions_user_idx").on(t.userId)]);

export const authAccounts = pgTable("auth_accounts", {
  id: uuid("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: at("access_token_expires_at"),
  refreshTokenExpiresAt: at("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: at("created_at").defaultNow().notNull(),
  updatedAt: at("updated_at").$onUpdate(() => new Date()).notNull(),
}, (t) => [index("auth_accounts_user_idx").on(t.userId)]);

export const authVerifications = pgTable("auth_verifications", {
  id: uuid("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: at("expires_at").notNull(),
  createdAt: at("created_at").defaultNow().notNull(),
  updatedAt: at("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
}, (t) => [index("auth_verifications_identifier_idx").on(t.identifier)]);

export const studios = pgTable("studios", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  /** Random, so two studios may share a name. */
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  createdAt: at("created_at").notNull(),
  metadata: text("metadata"),
});

export const studioMembers = pgTable("studio_members", {
  id: uuid("id").primaryKey(),
  organizationId: uuid("organization_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** owner, admin or member */
  role: text("role").default("member").notNull(),
  createdAt: at("created_at").notNull(),
}, (t) => [
  index("studio_members_user_idx").on(t.userId),
  unique("studio_members_one_per_user").on(t.organizationId, t.userId),
]);

export const studioInvitations = pgTable("studio_invitations", {
  id: uuid("id").primaryKey(),
  organizationId: uuid("organization_id").notNull().references(() => studios.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role"),
  status: text("status").default("pending").notNull(),
  expiresAt: at("expires_at").notNull(),
  createdAt: at("created_at").defaultNow().notNull(),
  inviterId: uuid("inviter_id").notNull().references(() => users.id, { onDelete: "cascade" }),
}, (t) => [index("studio_invitations_studio_idx").on(t.organizationId)]);

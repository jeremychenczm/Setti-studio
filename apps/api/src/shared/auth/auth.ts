/**
 * Sign-up, sign-in and sessions through Better Auth: email and password, an httpOnly cookie for the
 * web app and a bearer token for other clients (the future iPad app). A studio is an organization.
 */
import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, organization } from "better-auth/plugins";
import { asc, eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { authAccounts, authSessions, authVerifications, studioInvitations, studioMembers, studios, users } from "./schema.js";

export const auth = betterAuth({
  appName: "Setti",
  basePath: "/api/auth",
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  trustedOrigins: [process.env.WEB_ORIGIN ?? "http://localhost:5173"],
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: users, session: authSessions, account: authAccounts, verification: authVerifications,
      organization: studios, member: studioMembers, invitation: studioInvitations,
    },
  }),
  emailAndPassword: { enabled: true, autoSignIn: true },
  rateLimit: { enabled: process.env.NODE_ENV !== "test" },
  telemetry: { enabled: false },
  advanced: { database: { generateId: () => randomUUID() } },
  databaseHooks: {
    session: {
      create: {
        // A new session (a fresh sign-in, a bearer login) works in the user's first studio.
        before: async (session) => {
          const [first] = await db.select({ studioId: studioMembers.organizationId }).from(studioMembers)
            .where(eq(studioMembers.userId, session.userId)).orderBy(asc(studioMembers.createdAt)).limit(1);
          return { data: { ...session, activeOrganizationId: first?.studioId ?? null } };
        },
      },
    },
  },
  plugins: [organization({ allowUserToCreateOrganization: true, creatorRole: "owner", disableOrganizationDeletion: true }), bearer({ requireSignature: true })],
});

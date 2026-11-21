import type { FastifyReply, FastifyRequest } from "fastify";
import { fromNodeHeaders } from "better-auth/node";
import { and, eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { forbidden, unauthorized } from "../errors.js";
import { auth } from "./auth.js";
import { studioMembers } from "./schema.js";

export interface Viewer {
  userId: string;
  name: string;
  email: string;
}

export interface StudioViewer extends Viewer {
  studioId: string;
  role: string;
}

/**
 * Who sent the request (cookie or bearer token), or null when nobody is signed in. Pass the reply
 * where the web app checks in (GET /api/me) so a renewed session cookie reaches the browser.
 */
export async function currentUser(request: FastifyRequest, reply?: FastifyReply): Promise<(Viewer & { activeStudioId: string | null }) | null> {
  const { headers, response: session } = await auth.api.getSession({ headers: fromNodeHeaders(request.headers), returnHeaders: true });
  const renewed = headers.getSetCookie();
  if (reply && renewed.length) reply.header("set-cookie", renewed);
  if (!session) return null;
  const { user } = session;
  return { userId: user.id, name: user.name, email: user.email, activeStudioId: session.session.activeOrganizationId ?? null };
}

/**
 * The studio the request works in: the session's studio, confirmed by a membership row. The only way
 * route code reads the current studio. Null when signed in without a studio.
 */
export async function currentStudio(request: FastifyRequest): Promise<StudioViewer | null> {
  const viewer = await currentUser(request);
  if (!viewer?.activeStudioId) return null;
  const [membership] = await db.select({ role: studioMembers.role }).from(studioMembers)
    .where(and(eq(studioMembers.userId, viewer.userId), eq(studioMembers.organizationId, viewer.activeStudioId)));
  if (!membership) return null;
  return { userId: viewer.userId, name: viewer.name, email: viewer.email, studioId: viewer.activeStudioId, role: membership.role };
}

/** Like currentStudio, for routes that need one: 401 when signed out, 403 when signed in without a studio. */
export async function requireStudio(request: FastifyRequest): Promise<StudioViewer> {
  const studio = await currentStudio(request);
  if (studio) return studio;
  throw (await currentUser(request)) ? forbidden("no_studio", "Create a studio first.") : unauthorized();
}

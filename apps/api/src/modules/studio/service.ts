import { randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { fromNodeHeaders } from "better-auth/node";
import { eq } from "drizzle-orm";
import type { Me, Studio, StudioRole } from "@setti/contracts";
import { db } from "../../shared/db/client.js";
import { auth, currentStudio, currentUser, studios } from "../../shared/auth/index.js";
import { unauthorized } from "../../shared/errors.js";

/** Create a studio owned by the signed-in user; this session switches to it. */
export async function createStudio(request: FastifyRequest, name: string): Promise<Studio> {
  if (!(await currentUser(request))) throw unauthorized();
  const organization = await auth.api.createOrganization({
    body: { name, slug: randomUUID() },
    headers: fromNodeHeaders(request.headers),
  });
  if (!organization) throw unauthorized();
  return { id: organization.id, name: organization.name, role: "owner" };
}

export async function me(request: FastifyRequest, reply: FastifyReply): Promise<Me> {
  const user = await currentUser(request, reply);
  if (!user) throw unauthorized();
  const studio = await currentStudio(request);
  const [row] = studio ? await db.select({ name: studios.name }).from(studios).where(eq(studios.id, studio.studioId)) : [];
  return {
    user: { id: user.userId, name: user.name, email: user.email },
    studio: studio && row ? { id: studio.studioId, name: row.name, role: studio.role as StudioRole } : null,
  };
}

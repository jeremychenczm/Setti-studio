import { createHash, randomBytes } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import type { Invitation, InvitationInfo, InviteClient, PortalProject, ProjectClient } from "@setti/contracts";
import { currentUser, studioMembers, studios, users, type StudioViewer } from "../../shared/auth/index.js";
import { db } from "../../shared/db/client.js";
import { conflict, forbidden, notFound, unauthorized } from "../../shared/errors.js";
import { contactsByIds, findOrCreateContact } from "../contacts/index.js";
import { getProject } from "../projects/index.js";
import { portalAccess, portalDecisions, portalInvitations, portalVersions } from "./schema.js";

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

// ── Designer side ────────────────────────────────────────────────────────────

/** A one-time link for one person and one project. The token leaves the server only in this answer. */
export async function createInvitation(studio: StudioViewer, projectId: string, input: InviteClient): Promise<Invitation> {
  await getProject(studio.studioId, projectId); // 404 unless it is this studio's project
  const contact = await findOrCreateContact(studio.studioId, input.name, input.email);
  const token = randomBytes(32).toString("base64url");
  const [row] = await db.insert(portalInvitations)
    .values({ studioId: studio.studioId, projectId, contactId: contact.id, tokenHash: hashOf(token), invitedBy: studio.userId })
    .returning({ id: portalInvitations.id });
  return { id: row!.id, url: `/invite/${token}` };
}

/** People with live access first, then invitations still waiting. */
export async function listClients(studioId: string, projectId: string): Promise<ProjectClient[]> {
  await getProject(studioId, projectId);
  const active = await db.select({ id: portalAccess.id, contactId: portalAccess.contactId, accountEmail: users.email, since: portalAccess.createdAt })
    .from(portalAccess).innerJoin(users, eq(users.id, portalAccess.userId))
    .where(and(eq(portalAccess.studioId, studioId), eq(portalAccess.projectId, projectId), isNull(portalAccess.revokedAt)));
  const waiting = await db.select({ id: portalInvitations.id, contactId: portalInvitations.contactId, since: portalInvitations.createdAt })
    .from(portalInvitations)
    .where(and(eq(portalInvitations.studioId, studioId), eq(portalInvitations.projectId, projectId), isNull(portalInvitations.acceptedAt), isNull(portalInvitations.revokedAt)));
  const people = await contactsByIds(studioId, [...active, ...waiting].map((row) => row.contactId));
  const person = (contactId: string) => ({ name: people.get(contactId)!.name, email: people.get(contactId)!.email });
  return [
    ...active.map((row) => ({ id: row.id, status: "active" as const, ...person(row.contactId), accountEmail: row.accountEmail, since: row.since.toISOString() })),
    ...waiting.map((row) => ({ id: row.id, status: "invited" as const, ...person(row.contactId), accountEmail: null, since: row.since.toISOString() })),
  ];
}

export async function revokeInvitation(studioId: string, projectId: string, id: string) {
  const [row] = await db.update(portalInvitations).set({ revokedAt: sql`now()` })
    .where(and(eq(portalInvitations.studioId, studioId), eq(portalInvitations.projectId, projectId), eq(portalInvitations.id, id), isNull(portalInvitations.acceptedAt), isNull(portalInvitations.revokedAt)))
    .returning({ id: portalInvitations.id });
  if (!row) throw notFound("Invitation not found.");
}

export async function revokeAccess(studioId: string, projectId: string, accessId: string) {
  const [row] = await db.update(portalAccess).set({ revokedAt: sql`now()` })
    .where(and(eq(portalAccess.studioId, studioId), eq(portalAccess.projectId, projectId), eq(portalAccess.id, accessId), isNull(portalAccess.revokedAt)))
    .returning({ id: portalAccess.id });
  if (!row) throw notFound("Client not found.");
}

// ── Client side ──────────────────────────────────────────────────────────────

async function invitationByToken(token: string) {
  const [row] = await db.select().from(portalInvitations).where(eq(portalInvitations.tokenHash, hashOf(token)));
  if (!row) throw notFound("This invite link isn't valid.");
  return row;
}

async function portalProject(studioId: string, projectId: string): Promise<PortalProject> {
  const project = await getProject(studioId, projectId);
  const [studio] = await db.select({ name: studios.name }).from(studios).where(eq(studios.id, studioId));
  // What's waiting: items in the pending version without a decision yet.
  const [pending] = await db.select({ id: portalVersions.id, itemCount: portalVersions.itemCount }).from(portalVersions)
    .where(and(eq(portalVersions.studioId, studioId), eq(portalVersions.projectId, projectId), eq(portalVersions.status, "pending")));
  const [decided] = pending ? await db.select({ value: count() }).from(portalDecisions).where(eq(portalDecisions.versionId, pending.id)) : [];
  return { id: project.id, name: project.name, studioName: studio!.name, toReview: pending ? pending.itemCount - decided!.value : 0 };
}

/** Public: who sent the invite and to whom, so the page can say "this invite was sent to …" before sign-in. */
export async function invitationInfo(token: string): Promise<InvitationInfo> {
  const invitation = await invitationByToken(token);
  const contact = (await contactsByIds(invitation.studioId, [invitation.contactId])).get(invitation.contactId)!;
  const project = await portalProject(invitation.studioId, invitation.projectId);
  const usable = !invitation.acceptedAt && !invitation.revokedAt;
  return { projectName: project.name, studioName: project.studioName, email: usable ? contact.email : "", usable };
}

/**
 * The signed-in account takes the invitation (decision 23). A member of the project's own studio can't:
 * a designer testing the link must not turn into the client who approves their own work, and the
 * token stays usable for the real client.
 */
export async function acceptInvitation(request: FastifyRequest, token: string): Promise<PortalProject> {
  const user = await currentUser(request);
  if (!user) throw unauthorized();
  const invitation = await invitationByToken(token);
  const [member] = await db.select({ id: studioMembers.id }).from(studioMembers)
    .where(and(eq(studioMembers.userId, user.userId), eq(studioMembers.organizationId, invitation.studioId)));
  if (member) throw forbidden("studio_member", "You're on this studio's team, so you can't accept its client invites. Send the link to your client instead.");

  // Taking it is conditional, so a used, withdrawn or simultaneously accepted invitation fails here.
  await db.transaction(async (tx) => {
    const [taken] = await tx.update(portalInvitations).set({ acceptedAt: sql`now()`, acceptedBy: user.userId })
      .where(and(eq(portalInvitations.id, invitation.id), isNull(portalInvitations.acceptedAt), isNull(portalInvitations.revokedAt)))
      .returning({ id: portalInvitations.id });
    if (!taken) throw conflict("This invite has already been used or was withdrawn. Ask for a new link.");
    await tx.insert(portalAccess)
      .values({ studioId: invitation.studioId, projectId: invitation.projectId, userId: user.userId, contactId: invitation.contactId, invitationId: invitation.id })
      .onConflictDoNothing(); // already a client of this project: the existing access stands
  });
  return portalProject(invitation.studioId, invitation.projectId);
}

/** The projects the signed-in person can open as a client. */
export async function portalProjects(request: FastifyRequest): Promise<PortalProject[]> {
  const user = await currentUser(request);
  if (!user) throw unauthorized();
  const rows = await db.select({ studioId: portalAccess.studioId, projectId: portalAccess.projectId }).from(portalAccess)
    .where(and(eq(portalAccess.userId, user.userId), isNull(portalAccess.revokedAt)));
  return Promise.all(rows.map((row) => portalProject(row.studioId, row.projectId)));
}

export interface ClientViewer {
  userId: string;
  email: string;
  studioId: string;
  projectId: string;
  accessId: string;
  contactId: string;
}

/** The studio's own team never acts as its client: deciding, signing or paying (decisions 23, 52). */
export async function refuseStudioMembers(client: ClientViewer) {
  const [member] = await db.select({ id: studioMembers.id }).from(studioMembers)
    .where(and(eq(studioMembers.userId, client.userId), eq(studioMembers.organizationId, client.studioId)));
  if (member) throw forbidden("studio_member", "You're on this studio's team, so you can't act as its client here.");
}

/** For what only the client may do (pay, save a payment method): requireClient, and never a studio member. */
export async function requireActingClient(request: FastifyRequest, projectId: string): Promise<ClientViewer> {
  const client = await requireClient(request, projectId);
  await refuseStudioMembers(client);
  return client;
}

/** The only way portal routes learn who the client is: live access to this project, or 404. */
export async function requireClient(request: FastifyRequest, projectId: string): Promise<ClientViewer> {
  const user = await currentUser(request);
  if (!user) throw unauthorized();
  const [access] = await db.select().from(portalAccess)
    .where(and(eq(portalAccess.userId, user.userId), eq(portalAccess.projectId, projectId), isNull(portalAccess.revokedAt)));
  if (!access) throw notFound("Project not found.");
  return { userId: user.userId, email: user.email, studioId: access.studioId, projectId, accessId: access.id, contactId: access.contactId };
}

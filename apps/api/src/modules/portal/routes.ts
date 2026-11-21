import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { AccessParams, DecisionInput, DecisionParams, Invitation, ItemStatus, InvitationInfo, InvitationParams, InviteClient, PortalProject, ProjectClient, ProjectScopedParams, SignInput, TokenParams, Version, VersionImageParams, VersionParams, VersionSummary } from "@setti/contracts";
import { requireStudio } from "../../shared/auth/index.js";
import { acceptInvitation, createInvitation, invitationInfo, listClients, portalProjects, requireClient, revokeAccess, revokeInvitation } from "./access.js";
import { clientVersionRow, clientVersions, decide, sign, versionDetail } from "./signing.js";
import { itemStatuses } from "./status.js";
import { listVersions, sendVersion, versionImage, versionRow, withdrawVersion } from "./versions.js";

/**
 * Two kinds of routes, each with one guard: /api/projects/… for the studio (requireStudio), and
 * /api/invitations/… and /api/portal/… for clients (signed in; project routes use requireClient).
 */
export const portalRoutes: FastifyPluginAsyncZod = async (app) => {
  // Studio side
  app.post("/api/projects/:projectId/invitations", { schema: { params: ProjectScopedParams, body: InviteClient, response: { 201: Invitation } } }, async (request, reply) => {
    const studio = await requireStudio(request);
    reply.status(201);
    return createInvitation(studio, request.params.projectId, request.body);
  });

  app.get("/api/projects/:projectId/clients", { schema: { params: ProjectScopedParams, response: { 200: z.array(ProjectClient) } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return listClients(studioId, request.params.projectId);
  });

  app.post("/api/projects/:projectId/invitations/:id/revoke", { schema: { params: InvitationParams } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    await revokeInvitation(studioId, request.params.projectId, request.params.id);
    return reply.status(204).send();
  });

  app.delete("/api/projects/:projectId/access/:accessId", { schema: { params: AccessParams } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    await revokeAccess(studioId, request.params.projectId, request.params.accessId);
    return reply.status(204).send();
  });

  app.post("/api/projects/:projectId/versions", { schema: { params: ProjectScopedParams, response: { 201: VersionSummary } } }, async (request, reply) => {
    const studio = await requireStudio(request);
    reply.status(201);
    return sendVersion(studio.studioId, request.params.projectId, studio.userId);
  });

  app.get("/api/projects/:projectId/versions", { schema: { params: ProjectScopedParams, response: { 200: z.array(VersionSummary) } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return listVersions(studioId, request.params.projectId);
  });

  app.get("/api/projects/:projectId/versions/:number", { schema: { params: VersionParams, response: { 200: Version } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return versionDetail(await versionRow(studioId, request.params.projectId, request.params.number));
  });

  app.post("/api/projects/:projectId/versions/:number/withdraw", { schema: { params: VersionParams, response: { 200: VersionSummary } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return withdrawVersion(studioId, request.params.projectId, request.params.number);
  });

  app.get("/api/projects/:projectId/versions/:number/images/:index", { schema: { params: VersionImageParams } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    const image = await versionImage(studioId, request.params.projectId, request.params.number, request.params.index);
    return reply.type(image.contentType).header("cache-control", "private, max-age=31536000, immutable").header("x-content-type-options", "nosniff").send(image.stream);
  });

  app.get("/api/projects/:projectId/item-status", { schema: { params: ProjectScopedParams, response: { 200: z.array(ItemStatus) } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return itemStatuses(studioId, request.params.projectId);
  });

  // Client side
  app.get("/api/invitations/:token", { schema: { params: TokenParams, response: { 200: InvitationInfo } } }, (request) => invitationInfo(request.params.token));

  app.post("/api/invitations/:token/accept", { schema: { params: TokenParams, response: { 200: PortalProject } } }, (request) => acceptInvitation(request, request.params.token));

  app.get("/api/portal/projects", { schema: { response: { 200: z.array(PortalProject) } } }, (request) => portalProjects(request));

  app.get("/api/portal/projects/:projectId/versions", { schema: { params: ProjectScopedParams, response: { 200: z.array(VersionSummary) } } }, async (request) =>
    clientVersions(await requireClient(request, request.params.projectId)));

  app.get("/api/portal/projects/:projectId/versions/:number", { schema: { params: VersionParams, response: { 200: Version } } }, async (request) => {
    const client = await requireClient(request, request.params.projectId);
    return versionDetail(await clientVersionRow(client, request.params.number));
  });

  app.put("/api/portal/projects/:projectId/versions/:number/items/:itemId/decision", { schema: { params: DecisionParams, body: DecisionInput, response: { 200: Version } } }, async (request) => {
    const client = await requireClient(request, request.params.projectId);
    return decide(client, request.params.number, request.params.itemId, request.body);
  });

  app.post("/api/portal/projects/:projectId/versions/:number/sign", { schema: { params: VersionParams, body: SignInput, response: { 200: Version } } }, async (request) => {
    const client = await requireClient(request, request.params.projectId);
    return sign(request, client, request.params.number, request.body);
  });

  app.get("/api/portal/projects/:projectId/versions/:number/images/:index", { schema: { params: VersionImageParams } }, async (request, reply) => {
    const client = await requireClient(request, request.params.projectId);
    await clientVersionRow(client, request.params.number);
    const image = await versionImage(client.studioId, client.projectId, request.params.number, request.params.index);
    return reply.type(image.contentType).header("cache-control", "private, max-age=31536000, immutable").header("x-content-type-options", "nosniff").send(image.stream);
  });
};

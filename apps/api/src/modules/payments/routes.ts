import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { CaptureInput, CheckoutStart, ClientPayments, FinishInput, IdempotencyHeaders, MethodParams, NodeRef, PayWithSaved, PlaceHolds, ProjectScopedParams, RefundInput, RequestParams, RequestPayments, StartCheckout, ProjectPayments, SettlementPreview, SettleInput } from "@setti/contracts";
import { z } from "zod";
import { currentUser, requireStudio } from "../../shared/auth/index.js";
import { notFound, unauthorized } from "../../shared/errors.js";
import { approveTestCheckout, testProviderOn } from "./providers/index.js";
import { requireActingClient, requireClient } from "../portal/index.js";
import {
  cancelCheckout, cancelRequest, capture, clientPayments, finish, markNotDone, retrySettlement, settleChanges, settlementPreview, payWithSaved, placeHolds, refund, release, removeMethod, renew, requestPayments, startCheckout, startSaveMethod, projectPayments,
} from "./service.js";

const TestApproval = z.object({ ref: z.string().min(1).max(200) });

/** Approving with the test provider only needs someone signed in; the checkout itself was started by its client. */
async function requireSignedIn(request: Parameters<typeof currentUser>[0]) {
  if (!(await currentUser(request))) throw unauthorized();
}

/**
 * Studio routes under /api/projects/…/payments (requireStudio); client routes under /api/portal/…
 * (requireClient to look, requireActingClient to pay, which also turns away the studio's own team).
 * Requests that move money carry an Idempotency-Key header (decision 45).
 */
export const paymentRoutes: FastifyPluginAsyncZod = async (app) => {
  const studioReply = { response: { 200: ProjectPayments } };
  const clientReply = { response: { 200: ClientPayments } };
  const started = { response: { 200: CheckoutStart } };

  // Studio side
  app.get("/api/projects/:projectId/payments", { schema: { params: ProjectScopedParams, ...studioReply } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return projectPayments(studioId, request.params.projectId);
  });

  app.post("/api/projects/:projectId/payments/requests", { schema: { params: ProjectScopedParams, body: RequestPayments, ...studioReply } }, async (request) => {
    const studio = await requireStudio(request);
    return requestPayments(studio.studioId, request.params.projectId, studio.userId, request.body);
  });

  app.post("/api/projects/:projectId/payments/requests/:id/cancel", { schema: { params: RequestParams, ...studioReply } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return cancelRequest(studioId, request.params.projectId, request.params.id);
  });

  app.post("/api/projects/:projectId/payments/capture", { schema: { params: ProjectScopedParams, headers: IdempotencyHeaders, body: CaptureInput, ...studioReply } }, async (request) => {
    const studio = await requireStudio(request);
    return capture(studio.studioId, request.params.projectId, studio.userId, request.body, request.headers["idempotency-key"]);
  });

  app.post("/api/projects/:projectId/payments/release", { schema: { params: ProjectScopedParams, headers: IdempotencyHeaders, body: NodeRef, ...studioReply } }, async (request) => {
    const studio = await requireStudio(request);
    return release(studio.studioId, request.params.projectId, studio.userId, request.body, request.headers["idempotency-key"]);
  });

  app.post("/api/projects/:projectId/payments/renew", { schema: { params: ProjectScopedParams, headers: IdempotencyHeaders, body: NodeRef, ...studioReply } }, async (request) => {
    const studio = await requireStudio(request);
    return renew(studio.studioId, request.params.projectId, studio.userId, request.body, request.headers["idempotency-key"]);
  });

  app.post("/api/projects/:projectId/payments/refund", { schema: { params: ProjectScopedParams, headers: IdempotencyHeaders, body: RefundInput, ...studioReply } }, async (request) => {
    const studio = await requireStudio(request);
    return refund(studio.studioId, request.params.projectId, studio.userId, request.body, request.headers["idempotency-key"]);
  });

  // M5: what settling the latest signed version would do (nothing moves).
  app.get("/api/projects/:projectId/payments/settlement", { schema: { params: ProjectScopedParams, response: { 200: SettlementPreview } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return settlementPreview(studioId, request.params.projectId);
  });

  // M5: settle it (decisions 56-65), and try again the steps the provider refused.
  app.post("/api/projects/:projectId/payments/settlement", { schema: { params: ProjectScopedParams, headers: IdempotencyHeaders, body: SettleInput, response: { 200: SettlementPreview } } }, async (request) => {
    const studio = await requireStudio(request);
    return settleChanges(studio.studioId, request.params.projectId, studio.userId, request.body, request.headers["idempotency-key"]);
  });

  app.post("/api/projects/:projectId/payments/settlement/retry", { schema: { params: ProjectScopedParams, headers: IdempotencyHeaders, response: { 200: SettlementPreview } } }, async (request) => {
    const studio = await requireStudio(request);
    return retrySettlement(studio.studioId, request.params.projectId, studio.userId, request.headers["idempotency-key"]);
  });

  // After checking the provider's dashboard: an operation marked for review never happened there.
  app.post("/api/projects/:projectId/payments/operations/:id/not-done", { schema: { params: RequestParams, ...studioReply } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return markNotDone(studioId, request.params.projectId, request.params.id);
  });

  // Client side
  app.get("/api/portal/projects/:projectId/payments", { schema: { params: ProjectScopedParams, ...clientReply } }, async (request) => {
    return clientPayments(await requireClient(request, request.params.projectId));
  });

  app.post("/api/portal/projects/:projectId/payment-methods/start", { schema: { params: ProjectScopedParams, headers: IdempotencyHeaders, ...started } }, async (request) => {
    return startSaveMethod(await requireActingClient(request, request.params.projectId), request.headers["idempotency-key"]);
  });

  app.post("/api/portal/projects/:projectId/payment-methods/finish", { schema: { params: ProjectScopedParams, body: FinishInput, ...clientReply } }, async (request) => {
    return finish(await requireActingClient(request, request.params.projectId), request.body.operationId);
  });

  app.delete("/api/portal/projects/:projectId/payment-methods/:id", { schema: { params: MethodParams, ...clientReply } }, async (request) => {
    return removeMethod(await requireActingClient(request, request.params.projectId), request.params.id);
  });

  app.post("/api/portal/projects/:projectId/payments/holds", { schema: { params: ProjectScopedParams, body: PlaceHolds, ...clientReply } }, async (request) => {
    return placeHolds(await requireActingClient(request, request.params.projectId), request.body.methodId);
  });

  app.post("/api/portal/projects/:projectId/payments/checkout/start", { schema: { params: ProjectScopedParams, headers: IdempotencyHeaders, body: StartCheckout, ...started } }, async (request) => {
    return startCheckout(await requireActingClient(request, request.params.projectId), request.body, request.headers["idempotency-key"]);
  });

  app.post("/api/portal/projects/:projectId/payments/checkout/finish", { schema: { params: ProjectScopedParams, body: FinishInput, ...clientReply } }, async (request) => {
    return finish(await requireActingClient(request, request.params.projectId), request.body.operationId);
  });

  app.post("/api/portal/projects/:projectId/payments/checkout/cancel", { schema: { params: ProjectScopedParams, body: FinishInput, ...clientReply } }, async (request) => {
    return cancelCheckout(await requireActingClient(request, request.params.projectId), request.body.operationId);
  });

  // The test provider's stand-in for a provider's approval page: the route doesn't exist in production.
  if (testProviderOn()) {
    app.post("/api/payments/test-provider/approve", { schema: { body: TestApproval } }, async (request, reply) => {
      await requireSignedIn(request);
      if (!approveTestCheckout(request.body.ref)) throw notFound("No test checkout with that reference.");
      return reply.status(204).send();
    });
  }

  app.post("/api/portal/projects/:projectId/payments/pay", { schema: { params: ProjectScopedParams, headers: IdempotencyHeaders, body: PayWithSaved, ...clientReply } }, async (request) => {
    return payWithSaved(await requireActingClient(request, request.params.projectId), request.body, request.headers["idempotency-key"]);
  });
};

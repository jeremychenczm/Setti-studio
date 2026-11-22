import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { CheckoutStart, ClientPayments, ProjectPayments, SettlementPreview, type CaptureInput, type NodeRef, type RefundInput, type SettleInput, type StartCheckout } from "@setti/contracts";
import { api, ApiRequestError } from "../../shared/api/client";

/*
 * Payments over HTTP. Every request that moves money carries an Idempotency-Key made when the action
 * starts (decision 45): a retry after a lost answer sends the same key, so the server answers with the
 * first result instead of moving money twice.
 */

/** A definite answer (refused, not allowed, gone): this attempt is over, so the next try is a new one. */
const definite = (error: unknown) => error instanceof ApiRequestError && [400, 402, 404, 409, 422].includes(error.status);

/**
 * A key for one action: the same across retries of it, a new one once it went through or was answered
 * with a definite no. A lost answer (network, 5xx) keeps the key, so trying again can't move money twice.
 */
export function useActionKey() {
  const [key, setKey] = useState(() => crypto.randomUUID());
  const renew = () => setKey(crypto.randomUUID());
  return { key, renew, settle: (error: unknown) => (definite(error) ? renew() : undefined) };
}

const withKey = (key: string) => ({ "idempotency-key": key });
/** While money is moving, look again every few seconds: results arrive without anyone clicking. */
const MOVING = ["pending", "processing", "unknown"];
const POLL_MS = 8000;

// ── Client side ──────────────────────────────────────────────────────────────

const clientKey = (projectId: string) => ["client-payments", projectId];

/** `enabled` false holds the first load back (coming back from a provider: finish first, then read). */
export const useClientPayments = (projectId: string, enabled = true) =>
  useQuery({
    queryKey: clientKey(projectId),
    queryFn: () => api(`/portal/projects/${projectId}/payments`, ClientPayments),
    enabled,
    refetchInterval: (query) => (query.state.data?.open.some((open) => MOVING.includes(open.status)) ? POLL_MS : false),
  });

function useClientRefresh(projectId: string) {
  const queryClient = useQueryClient();
  return {
    update: (payments: ClientPayments) => queryClient.setQueryData(clientKey(projectId), payments),
    reload: () => queryClient.invalidateQueries({ queryKey: clientKey(projectId) }),
  };
}

const portal = (projectId: string) => `/portal/projects/${projectId}`;

/** Start saving a payment method; the provider's checkout takes it from there. */
export function useStartSaveMethod(projectId: string) {
  const { reload } = useClientRefresh(projectId);
  return useMutation({ mutationFn: (key: string) => api(`${portal(projectId)}/payment-methods/start`, CheckoutStart, { method: "POST", headers: withKey(key) }), onError: reload });
}

/** Pay requested parts, or hold one product, through the provider's checkout. */
export function useStartCheckout(projectId: string) {
  const { reload } = useClientRefresh(projectId);
  return useMutation({
    mutationFn: ({ input, key }: { input: StartCheckout; key: string }) => api(`${portal(projectId)}/payments/checkout/start`, CheckoutStart, { method: "POST", body: input, headers: withKey(key) }),
    onError: reload,
  });
}

/** Finish what the client approved with the provider (a saved method then holds every product that's due). */
export function useFinish(projectId: string) {
  const { update, reload } = useClientRefresh(projectId);
  return useMutation({
    mutationFn: (operationId: string) => api(`${portal(projectId)}/payments/checkout/finish`, ClientPayments, { method: "POST", body: { operationId } }),
    onSuccess: update,
    onError: reload,
  });
}

/** The client left without approving: call it off, so what it claimed can be paid another way. */
export function useCancelCheckout(projectId: string) {
  const { update, reload } = useClientRefresh(projectId);
  return useMutation({
    mutationFn: (operationId: string) => api(`${portal(projectId)}/payments/checkout/cancel`, ClientPayments, { method: "POST", body: { operationId } }),
    onSuccess: update,
    onError: reload,
  });
}

/** The test provider's "the buyer approved" (development only). */
export const approveTest = (ref: string) => api("/payments/test-provider/approve", z.undefined(), { method: "POST", body: { ref } });

export function usePlaceHolds(projectId: string) {
  const { update, reload } = useClientRefresh(projectId);
  return useMutation({ mutationFn: (methodId: string) => api(`${portal(projectId)}/payments/holds`, ClientPayments, { method: "POST", body: { methodId } }), onSuccess: update, onError: reload });
}

export function usePayWithSaved(projectId: string) {
  const { update, reload } = useClientRefresh(projectId);
  return useMutation({
    mutationFn: ({ requestIds, methodId, key }: { requestIds: string[]; methodId: string; key: string }) =>
      api(`${portal(projectId)}/payments/pay`, ClientPayments, { method: "POST", body: { requestIds, methodId }, headers: withKey(key) }),
    onSuccess: update,
    onError: reload,
  });
}

export function useRemoveMethod(projectId: string) {
  const { update, reload } = useClientRefresh(projectId);
  return useMutation({ mutationFn: (methodId: string) => api(`${portal(projectId)}/payment-methods/${methodId}`, ClientPayments, { method: "DELETE" }), onSuccess: update, onError: reload });
}

// ── Studio side ──────────────────────────────────────────────────────────────

const studioKey = (projectId: string) => ["studio-payments", projectId];

export const useProjectPayments = (projectId: string) =>
  useQuery({
    queryKey: studioKey(projectId),
    queryFn: () => api(`/projects/${projectId}/payments`, ProjectPayments),
    refetchInterval: (query) => (query.state.data?.operations.some((operation) => MOVING.includes(operation.status)) ? POLL_MS : false),
  });

function useStudioMove<T>(projectId: string, path: string, keyed: boolean) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, key }: { body: T; key?: string }) => api(`/projects/${projectId}/payments/${path}`, ProjectPayments, { method: "POST", body, headers: keyed && key ? withKey(key) : undefined }),
    onSuccess: (payments) => {
      queryClient.setQueryData(studioKey(projectId), payments);
      return queryClient.invalidateQueries({ queryKey: settlementKey(projectId) });
    },
    onError: () => queryClient.invalidateQueries({ queryKey: studioKey(projectId) }),
  });
}

export const useRequestPayments = (projectId: string) => useStudioMove<{ nodes: NodeRef[] }>(projectId, "requests", false);
export const useCapture = (projectId: string) => useStudioMove<CaptureInput>(projectId, "capture", true);
export const useRelease = (projectId: string) => useStudioMove<NodeRef>(projectId, "release", true);
export const useRenew = (projectId: string) => useStudioMove<NodeRef>(projectId, "renew", true);
export const useRefund = (projectId: string) => useStudioMove<RefundInput>(projectId, "refund", true);

/** After checking the provider's dashboard: an operation under review never happened there. */
export function useMarkNotDone(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (operationId: string) => api(`/projects/${projectId}/payments/operations/${operationId}/not-done`, ProjectPayments, { method: "POST" }),
    onSuccess: (payments) => queryClient.setQueryData(studioKey(projectId), payments),
  });
}

export function useCancelRequest(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) => api(`/projects/${projectId}/payments/requests/${requestId}/cancel`, ProjectPayments, { method: "POST" }),
    onSuccess: (payments) => queryClient.setQueryData(studioKey(projectId), payments),
  });
}

// ── Settling changes after payment (M5) ─────────────────────────────────────

const settlementKey = (projectId: string) => ["settlement", projectId];
const stepsMoving = (data: SettlementPreview | undefined) => !!data?.settlements.some((settlement) => settlement.parts.some((part) => part.steps.some((step) => step.status === "moving")));

/** What settling the latest signed version would do, and the settlements so far. */
export const useSettlement = (projectId: string) =>
  useQuery({
    queryKey: settlementKey(projectId),
    queryFn: () => api(`/projects/${projectId}/payments/settlement`, SettlementPreview),
    // Look again while money moves: a settlement waiting on it, or its own steps still out with the provider.
    refetchInterval: (query) => (stepsMoving(query.state.data) || query.state.data?.blocked ? POLL_MS : false),
  });

/** Settling moves money on every part at once: the parts list reloads with it. */
function useSettlementMove<T>(projectId: string, path: string) {
  const queryClient = useQueryClient();
  const reloadParts = () => queryClient.invalidateQueries({ queryKey: studioKey(projectId) });
  return useMutation({
    mutationFn: ({ body, key }: { body?: T; key: string }) => api(`/projects/${projectId}/payments/${path}`, SettlementPreview, { method: "POST", body, headers: withKey(key) }),
    onSuccess: (settlement) => {
      queryClient.setQueryData(settlementKey(projectId), settlement);
      return reloadParts();
    },
    onError: () => Promise.all([queryClient.invalidateQueries({ queryKey: settlementKey(projectId) }), reloadParts()]),
  });
}

export const useSettle = (projectId: string) => useSettlementMove<SettleInput>(projectId, "settlement");
export const useRetrySettlement = (projectId: string) => useSettlementMove<never>(projectId, "settlement/retry");

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { Invitation, InvitationInfo, ItemStatus, PortalProject, ProjectClient, Version, VersionSummary, type DecisionInput, type InviteClient, type SignInput } from "@setti/contracts";
import { api } from "../../shared/api/client";

// ── Studio side ──────────────────────────────────────────────────────────────

const clientsKey = (projectId: string) => ["clients", projectId];

export const useClients = (projectId: string) =>
  useQuery({ queryKey: clientsKey(projectId), queryFn: () => api(`/projects/${projectId}/clients`, z.array(ProjectClient)) });

function useRefreshClients(projectId: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: clientsKey(projectId) });
}

export function useInvite(projectId: string) {
  const refresh = useRefreshClients(projectId);
  return useMutation({
    mutationFn: (input: InviteClient) => api(`/projects/${projectId}/invitations`, Invitation, { method: "POST", body: input }),
    onSuccess: refresh,
  });
}

/** Withdraw an invitation, or take away access someone already has. */
export function useRevoke(projectId: string) {
  const refresh = useRefreshClients(projectId);
  return useMutation({
    mutationFn: (client: ProjectClient) => client.status === "invited"
      ? api(`/projects/${projectId}/invitations/${client.id}/revoke`, z.undefined(), { method: "POST" })
      : api(`/projects/${projectId}/access/${client.id}`, z.undefined(), { method: "DELETE" }),
    onSuccess: refresh,
  });
}

// ── Client side ──────────────────────────────────────────────────────────────

export const portalProjectsQuery = { queryKey: ["portal-projects"], queryFn: () => api("/portal/projects", z.array(PortalProject)) };
/** Projects the signed-in person can open as a client; `enabled` lets the app ask only when it matters. */
export const usePortalProjects = (enabled = true) => useQuery({ ...portalProjectsQuery, enabled });

export const useInvitation = (token: string) =>
  useQuery({ queryKey: ["invitation", token], queryFn: () => api(`/invitations/${token}`, InvitationInfo) });

export function useAcceptInvitation(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api(`/invitations/${token}/accept`, PortalProject, { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: portalProjectsQuery.queryKey }),
  });
}

// ── Versions (client side) ───────────────────────────────────────────────────

const clientVersionKey = (projectId: string, number: number) => ["portal-version", projectId, number];

export const useClientVersions = (projectId: string) =>
  useQuery({ queryKey: ["portal-versions", projectId], queryFn: () => api(`/portal/projects/${projectId}/versions`, z.array(VersionSummary)) });

export const useClientVersion = (projectId: string, number: number) =>
  useQuery({ queryKey: clientVersionKey(projectId, number), queryFn: () => api(`/portal/projects/${projectId}/versions/${number}`, Version) });

/** Every change answers with the whole version (new revision, decisions), which replaces the cached one. */
function useVersionUpdate<I>(projectId: string, number: number, request: (input: I) => Promise<Version>, onDone?: (version: Version) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: (version) => {
      queryClient.setQueryData(clientVersionKey(projectId, number), version);
      void queryClient.invalidateQueries({ queryKey: ["portal-versions", projectId] });
      onDone?.(version);
    },
    // A stale view (409), or a version the studio withdrew (404): load the latest of both.
    onError: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: clientVersionKey(projectId, number) }),
      queryClient.invalidateQueries({ queryKey: ["portal-versions", projectId] }),
      queryClient.invalidateQueries({ queryKey: portalProjectsQuery.queryKey }),
    ]),
  });
}

export const useDecide = (projectId: string, number: number) =>
  useVersionUpdate(projectId, number, ({ itemId, ...input }: DecisionInput & { itemId: string }) =>
    api(`/portal/projects/${projectId}/versions/${number}/items/${itemId}/decision`, Version, { method: "PUT", body: input }));

/** `onSigned` lives on the mutation, not on one call, so it runs even when a double click sent a second request. */
export const useSign = (projectId: string, number: number, onSigned: (version: Version) => void) =>
  useVersionUpdate(projectId, number, (input: SignInput) => api(`/portal/projects/${projectId}/versions/${number}/sign`, Version, { method: "POST", body: input }), onSigned);

// ── Versions (studio side) ───────────────────────────────────────────────────

const versionsKey = (projectId: string) => ["versions", projectId];

export const useVersions = (projectId: string) =>
  useQuery({ queryKey: versionsKey(projectId), queryFn: () => api(`/projects/${projectId}/versions`, z.array(VersionSummary)) });

export const useVersion = (projectId: string, number: number) =>
  useQuery({ queryKey: [...versionsKey(projectId), number], queryFn: () => api(`/projects/${projectId}/versions/${number}`, Version) });

/** Each item's standing with the client, for the Items page. */
export const useItemStatuses = (projectId: string) =>
  useQuery({ queryKey: ["item-status", projectId], queryFn: () => api(`/projects/${projectId}/item-status`, z.array(ItemStatus)) });

function useRefreshVersions(projectId: string) {
  const queryClient = useQueryClient();
  return () => Promise.all([
    queryClient.invalidateQueries({ queryKey: versionsKey(projectId) }),
    queryClient.invalidateQueries({ queryKey: ["item-status", projectId] }),
  ]);
}

export function useSendVersion(projectId: string) {
  const refresh = useRefreshVersions(projectId);
  return useMutation({ mutationFn: () => api(`/projects/${projectId}/versions`, VersionSummary, { method: "POST" }), onSuccess: refresh });
}

export function useWithdrawVersion(projectId: string) {
  const refresh = useRefreshVersions(projectId);
  return useMutation({ mutationFn: (number: number) => api(`/projects/${projectId}/versions/${number}/withdraw`, VersionSummary, { method: "POST" }), onSuccess: refresh });
}

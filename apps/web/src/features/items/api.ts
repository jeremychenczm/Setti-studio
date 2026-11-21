import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { Area, Item, ItemList, LibraryProduct, type AddFromLibrary, type CreateItem, type SaveToLibrary, type UpdateItem } from "@setti/contracts";
import { api, ApiRequestError } from "../../shared/api/client";
import { libraryKey } from "../library/api";

const itemsKey = (projectId: string) => ["items", projectId];
const areasKey = (projectId: string) => ["areas", projectId];

/** A project's items (or its removed ones), with the project-wide summary. */
export const useItems = (projectId: string, removed: boolean) =>
  useQuery({ queryKey: [...itemsKey(projectId), removed], queryFn: () => api(`/projects/${projectId}/items?removed=${removed}`, ItemList) });

export const useAreas = (projectId: string) =>
  useQuery({ queryKey: areasKey(projectId), queryFn: () => api(`/projects/${projectId}/areas`, z.array(Area)) });

/** After any change, re-read the project's items and rooms (amounts, room names and totals all move together). */
function useRefresh(projectId: string) {
  const queryClient = useQueryClient();
  return () => Promise.all([
    queryClient.invalidateQueries({ queryKey: itemsKey(projectId) }),
    queryClient.invalidateQueries({ queryKey: areasKey(projectId) }),
    queryClient.invalidateQueries({ queryKey: ["item-status", projectId] }), // "Changed since Vn" follows every edit
  ]);
}

export function useCreateItem(projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: (input: CreateItem) => api(`/projects/${projectId}/items`, Item, { method: "POST", body: input }),
    onSuccess: refresh,
  });
}

/** `changes` carries the version the dialog opened with, so a stale dialog gets 409; then the list reloads so reopening shows the latest. */
export function useUpdateItem(projectId: string, id: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: (changes: UpdateItem) => api(`/items/${id}`, Item, { method: "PATCH", body: changes }),
    onSuccess: refresh,
    onError: (error) => (error instanceof ApiRequestError && error.status === 409 ? refresh() : undefined),
  });
}

export function useSetRemoved(projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: ({ id, removed }: { id: string; removed: boolean }) => api(`/items/${id}/${removed ? "remove" : "restore"}`, Item, { method: "POST" }),
    onSuccess: refresh,
  });
}

/** A library product copied into the project as a product item with no price. */
export function useAddFromLibrary(projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: (input: AddFromLibrary) => api(`/projects/${projectId}/items/from-library`, Item, { method: "POST", body: input }),
    onSuccess: refresh,
  });
}

/** A product item copied into the studio's library. */
export function useSaveToLibrary() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, ...input }: SaveToLibrary & { itemId: string }) => api(`/items/${itemId}/save-to-library`, LibraryProduct, { method: "POST", body: input }),
    // Refetch even the library lists nobody is looking at, so opening the Library right after shows the new product.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKey, refetchType: "all" }),
  });
}

export function useCreateArea(projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: (name: string) => api(`/projects/${projectId}/areas`, Area, { method: "POST", body: { name } }),
    onSuccess: refresh,
  });
}

export function useRenameArea(projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api(`/areas/${id}`, Area, { method: "PATCH", body: { name } }),
    onSuccess: refresh,
  });
}

export function useDeleteArea(projectId: string) {
  const refresh = useRefresh(projectId);
  return useMutation({
    mutationFn: (id: string) => api(`/areas/${id}`, z.undefined(), { method: "DELETE" }),
    onSuccess: refresh,
  });
}

import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ExtractedProduct, LibraryPage, LibraryProduct, type Category, type CreateLibraryProduct, type ListLibraryQuery, type UpdateLibraryProduct } from "@setti/contracts";
import { api, ApiRequestError } from "../../shared/api/client";

export interface LibraryOptions {
  archived: boolean;
  search: string;
  category?: Category;
  subcategory?: string;
  sort: NonNullable<ListLibraryQuery["sort"]>;
}

export const libraryKey = ["library"];

/** The studio's library, a page at a time ("Show more" fetches the next one). */
export function useLibrary(options: LibraryOptions) {
  return useInfiniteQuery({
    queryKey: [...libraryKey, options.archived, options],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ archived: String(options.archived), sort: options.sort, offset: String(pageParam) });
      if (options.search) params.set("search", options.search);
      if (options.category) params.set("category", options.category);
      if (options.subcategory) params.set("subcategory", options.subcategory);
      return api(`/library?${params}`, LibraryPage);
    },
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
    // While a new search or filter loads, keep showing the old rows, but never the other tab's.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === options.archived ? previous : undefined),
  });
}

function useRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: libraryKey });
}

export const getProduct = (id: string) => api(`/library/${id}`, LibraryProduct);

export function useCreateProduct() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (input: CreateLibraryProduct) => api("/library", LibraryProduct, { method: "POST", body: input }),
    onSuccess: refresh,
  });
}

/** `changes` carries the version the dialog opened with, so a stale dialog gets 409; then the list reloads so reopening shows the latest. */
export function useUpdateProduct(id: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (changes: UpdateLibraryProduct) => api(`/library/${id}`, LibraryProduct, { method: "PATCH", body: changes }),
    onSuccess: refresh,
    onError: (error) => (error instanceof ApiRequestError && error.status === 409 ? refresh() : undefined),
  });
}

export function useSetArchived() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) => api(`/library/${id}/${archived ? "archive" : "restore"}`, LibraryProduct, { method: "POST" }),
    onSuccess: refresh,
  });
}

/** Reads a supplier's product page into a draft (nothing is saved). Takes a while: the page, then the model. */
export const useExtractProduct = () =>
  useMutation({ mutationFn: (url: string) => api("/library/extract", ExtractedProduct, { method: "POST", body: { url } }) });

/** The pictures a page read returned, as files the product or item form uploads once it has saved. */
export const filesFrom = (page: ExtractedProduct) =>
  page.images.map((image, index) => new File([Uint8Array.from(atob(image.data), (char) => char.charCodeAt(0))], `picture-${index + 1}.${image.contentType.split("/")[1]}`, { type: image.contentType }));

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Project, ProjectPage, type CreateProject, type ListProjectsQuery, type UpdateProject } from "@setti/contracts";
import { api } from "../../shared/api/client";

export interface ListOptions {
  archived: boolean;
  search: string;
  sort: NonNullable<ListProjectsQuery["sort"]>;
}

const listKey = ["projects"];
const projectKey = (id: string) => ["project", id];

/** The projects list, a page at a time ("Show more" fetches the next one). */
export function useProjects(options: ListOptions) {
  return useInfiniteQuery({
    queryKey: [...listKey, options.archived, options],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ archived: String(options.archived), sort: options.sort, offset: String(pageParam) });
      if (options.search) params.set("search", options.search);
      return api(`/projects?${params}`, ProjectPage);
    },
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
    // While a new search or sort loads, keep showing the old rows, but never the other tab's.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === options.archived ? previous : undefined),
  });
}

export const useProject = (id: string) => useQuery({ queryKey: projectKey(id), queryFn: () => api(`/projects/${id}`, Project) });

/** After any change: the project's own cache gets the server's answer, and every list refetches. */
function useSaved() {
  const queryClient = useQueryClient();
  return (project: Project) => {
    queryClient.setQueryData(projectKey(project.id), project);
    return queryClient.invalidateQueries({ queryKey: listKey });
  };
}

export function useCreateProject() {
  const saved = useSaved();
  return useMutation({
    mutationFn: (input: CreateProject) => api("/projects", Project, { method: "POST", body: input }),
    onSuccess: saved,
  });
}

/** Changes to one project. `version` is the one the form showed when it opened, so a stale form gets 409. */
export function useUpdateProject(id: string) {
  const saved = useSaved();
  return useMutation({
    mutationFn: (changes: UpdateProject) => api(`/projects/${id}`, Project, { method: "PATCH", body: changes }),
    onSuccess: saved,
  });
}

export function useSetArchived() {
  const saved = useSaved();
  return useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) =>
      api(`/projects/${id}/${archived ? "archive" : "unarchive"}`, Project, { method: "POST" }),
    onSuccess: saved,
  });
}

/** Re-read one project (after a 409, to pick up the latest version). */
export function useReloadProject() {
  const queryClient = useQueryClient();
  return (id: string) => queryClient.invalidateQueries({ queryKey: projectKey(id) });
}

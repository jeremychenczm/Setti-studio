import { Link, Outlet, useParams } from "react-router";
import { FolderX } from "lucide-react";
import { useProject, useSetArchived } from "../../features/projects/api";
import { ApiRequestError } from "../../shared/api/client";
import { EmptyState } from "../../shared/ui";
import { AppShell } from "../../shared/ui/shell";
import { ProjectNav } from "./ProjectNav";
import { SettingsNav } from "./SettingsNav";
import { StudioNav } from "./StudioNav";

export const StudioLayout = () => (
  <AppShell nav={<StudioNav />}>
    <Outlet />
  </AppShell>
);

/** Loads the project once for the sidebar and every project page; a missing one gets a not-found page. */
export function ProjectLayout() {
  const { projectId = "" } = useParams();
  const project = useProject(projectId);
  const setArchived = useSetArchived();
  const archived = project.data?.archivedAt != null;
  const actions = project.data
    ? [{ label: archived ? "Restore project" : "Archive project", onSelect: () => setArchived.mutate({ id: projectId, archived: !archived }) }]
    : [];

  return (
    <AppShell nav={<ProjectNav projectId={projectId} projectName={project.data?.name ?? ""} actions={actions} />}>
      {project.data ? <Outlet /> : project.error ? <ProjectError error={project.error} /> : null}
    </AppShell>
  );
}

function ProjectError({ error }: { error: Error }) {
  // A malformed id (400) is as missing as an unknown one (404).
  const missing = error instanceof ApiRequestError && (error.status === 404 || error.status === 400);
  if (!missing) return <p className="text-danger">{error.message}</p>;
  return (
    <EmptyState
      icon={<FolderX size={28} />}
      title="Project not found"
      text="It may have been removed, or it belongs to another studio."
      action={<Link to="/projects" className="underline">Back to projects</Link>}
    />
  );
}

export const SettingsLayout = () => (
  <AppShell nav={<SettingsNav />}>
    <Outlet />
  </AppShell>
);

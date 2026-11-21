import { Outlet, useParams } from "react-router";
import { AppShell } from "../../shared/ui/shell";
import { ProjectNav } from "./ProjectNav";
import { SettingsNav } from "./SettingsNav";
import { StudioNav } from "./StudioNav";

export const StudioLayout = () => (
  <AppShell nav={<StudioNav />}>
    <Outlet />
  </AppShell>
);

/** Step 4 replaces the placeholder name with the project read from the API. */
export function ProjectLayout() {
  const { projectId = "" } = useParams();
  return (
    <AppShell nav={<ProjectNav projectId={projectId} projectName="Project" />}>
      <Outlet />
    </AppShell>
  );
}

export const SettingsLayout = () => (
  <AppShell nav={<SettingsNav />}>
    <Outlet />
  </AppShell>
);

import { Link } from "react-router";
import { FolderOpen } from "lucide-react";
import { Card, EmptyState, PageHeader } from "../shared/ui";

/** Temporary pages so the shell can be checked; Step 4 (projects) and Step 5 (settings) replace them. */
export const ProjectsPlaceholder = () => (
  <>
    <PageHeader title="Projects" />
    <Card>
      <EmptyState
        icon={<FolderOpen size={28} />}
        title="Projects arrive in the next step"
        text="Until then, open a sample project to see the project sidebar."
        action={<Link to="/projects/sample" className="underline">Open a sample project</Link>}
      />
    </Card>
  </>
);

export const OverviewPlaceholder = () => <PageHeader title="Overview" subtitle="The project overview arrives in the next step." />;

export const SettingsPlaceholder = ({ title }: { title: string }) => <PageHeader title={title} subtitle="This settings page arrives in Step 5." />;

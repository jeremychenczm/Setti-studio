import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { FolderOpen, Plus, Search } from "lucide-react";
import type { Project } from "@setti/contracts";
import { dateRange, relativeTime } from "../../shared/format";
import { useDebounced } from "../../shared/useDebounced";
import { Button, Card, Dot, EmptyState, Input, Menu, PageHeader, Select, Tabs } from "../../shared/ui";
import { useProjects, useSetArchived, type ListOptions } from "./api";
import { NewProjectDialog } from "./NewProjectDialog";
import { STATUSES } from "./status";

type Tab = "all" | "archived";

export function ProjectList() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "archived" ? "archived" : "all";
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<ListOptions["sort"]>("updated");
  const [creating, setCreating] = useState(false);
  const query = useDebounced(search.trim());
  const projects = useProjects({ archived: tab === "archived", search: query, sort });
  const items = projects.data?.pages.flatMap((page) => page.items) ?? [];

  const newProject = (
    <Button variant="primary" onClick={() => setCreating(true)}>
      <Plus size={16} />
      New project
    </Button>
  );

  return (
    <>
      <PageHeader title="Projects" actions={newProject} />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Tabs<Tab>
          value={tab}
          onChange={(next) => setParams(next === "archived" ? { tab: next } : {})}
          items={[{ value: "all", label: "All" }, { value: "archived", label: "Archived" }]}
        />
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="relative flex-1 sm:w-56 sm:flex-none">
            <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
            <Input type="search" aria-label="Search projects" placeholder="Search projects" value={search} onChange={(event) => setSearch(event.target.value)} className="pl-8" />
          </div>
          <div className="w-36">
            <Select aria-label="Sort by" value={sort} onChange={(event) => setSort(event.target.value as ListOptions["sort"])}>
              <option value="updated">Last updated</option>
              <option value="name">Name</option>
            </Select>
          </div>
        </div>
      </div>

      {projects.error ? (
        <p className="text-danger">{projects.error.message}</p>
      ) : projects.isPending ? null : items.length === 0 ? (
        <Card>
          {query ? (
            <EmptyState icon={<Search size={28} />} title={`No projects match “${query}”`} text="Try another project or client name." />
          ) : tab === "archived" ? (
            <EmptyState icon={<FolderOpen size={28} />} title="No archived projects" text="Archive a finished project to keep your list short. You can restore it anytime." />
          ) : (
            <EmptyState icon={<FolderOpen size={28} />} title="No projects yet" text="Create a project for each client job. Its items, quotes and payments live inside it." action={newProject} />
          )}
        </Card>
      ) : (
        <>
          <Card>
            <ul className="divide-y divide-line">
              {items.map((project) => <ProjectRow key={project.id} project={project} />)}
            </ul>
          </Card>
          {projects.hasNextPage && (
            <div className="mt-3 flex justify-center">
              <Button variant="ghost" size="sm" disabled={projects.isFetchingNextPage} onClick={() => projects.fetchNextPage()}>Show more</Button>
            </div>
          )}
        </>
      )}

      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function ProjectRow({ project }: { project: Project }) {
  const setArchived = useSetArchived();
  const status = STATUSES[project.status];
  const details = [project.clientName, dateRange(project.startsOn, project.endsOn), `Edited ${relativeTime(project.updatedAt)}`].filter(Boolean);
  const archived = project.archivedAt !== null;

  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <Link to={`/projects/${project.id}`} className="min-w-0 flex-1">
        <p className="truncate font-medium">{project.name}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[13px] text-muted">
          <span className="inline-flex items-center gap-1.5 text-ink">
            <Dot tone={status.tone} />
            {status.label}
          </span>
          {details.map((detail) => (
            <span key={detail} className="before:mr-2 before:content-['·']">{detail}</span>
          ))}
        </p>
      </Link>
      <Menu
        label={`Actions for ${project.name}`}
        items={[{ label: archived ? "Restore" : "Archive", onSelect: () => setArchived.mutate({ id: project.id, archived: !archived }) }]}
      />
    </li>
  );
}

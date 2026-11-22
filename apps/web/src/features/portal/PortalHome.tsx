import { Link, Navigate, Outlet, useLocation, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { FolderOpen } from "lucide-react";
import { ApiRequestError } from "../../shared/api/client";
import { BrandMark, Card, EmptyState, Menu, PageHeader } from "../../shared/ui";
import { meQuery, useSignOut } from "../auth/api";
import { usePortalProjects } from "./api";

/** The client's frame: no studio sidebar, just the brand, their account and the page. */
export function PortalLayout() {
  const me = useQuery({ ...meQuery, retry: false });
  const signOut = useSignOut();
  const navigate = useNavigate();
  const location = useLocation();
  if (me.isPending) return null;
  const back = `/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`;
  if (me.error) return me.error instanceof ApiRequestError && me.error.status === 401 ? <Navigate to={back} replace /> : <p className="p-8 text-danger">{me.error.message}</p>;
  return (
    <div className="min-h-screen">
      <header className="flex h-14 items-center justify-between border-b border-line bg-rail px-4 md:px-8">
        <Link to="/portal" aria-label="Your projects"><BrandMark /></Link>
        <div className="w-56">
          <Menu
            label="Account"
            header={me.data.user.email}
            items={[
              ...(me.data.studio ? [{ label: "Back to my studio", onSelect: () => navigate("/projects") }] : []),
              { label: "Sign out", onSelect: signOut },
            ]}
            trigger={<span className="block truncate px-2 py-1.5 text-right text-[13px]">{me.data.user.name}</span>}
          />
        </div>
      </header>
      <main className="mx-auto w-full max-w-4xl px-4 py-6 md:px-8 md:py-8"><Outlet /></main>
    </div>
  );
}

export function PortalHome() {
  const projects = usePortalProjects();
  if (!projects.data) return null;
  return (
    <>
      <PageHeader title="Your projects" />
      <Card>
        {projects.data.length === 0 ? (
          <EmptyState icon={<FolderOpen size={28} />} title="No projects yet" text="When a designer invites you, the project shows up here." />
        ) : (
          <ul className="divide-y divide-line">
            {projects.data.map((project) => (
              <li key={project.id}>
                <Link to={`/portal/projects/${project.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-canvas/60">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{project.name}</span>
                    <span className="mt-0.5 block text-[13px] text-muted">{project.studioName}</span>
                  </span>
                  {project.toReview > 0 && <span className="shrink-0 rounded-ui bg-action px-2 py-0.5 text-[12px] font-medium text-on-action">{project.toReview} to review</span>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

import { useNavigate } from "react-router";
import { ChevronsUpDown, FolderOpen, Library, Settings } from "lucide-react";
import { useMe, useSignOut } from "../../features/auth/api";
import { usePortalProjects } from "../../features/portal/api";
import { Menu } from "../../shared/ui";
import { NavItem } from "../../shared/ui/shell";

/** The studio's sidebar: the account menu, the studio's sections, and settings at the bottom. */
export function StudioNav() {
  const me = useMe().data;
  const navigate = useNavigate();
  const signOut = useSignOut();
  const portal = usePortalProjects();
  if (!me?.studio) return null;

  return (
    <>
      <div className="px-3 pt-3">
        <Menu
          label="Account"
          align="left"
          header={me.user.email}
          items={[
            { label: "Settings", onSelect: () => navigate("/settings") },
            ...(portal.data?.length ? [{ label: "Client portal", onSelect: () => navigate("/portal") }] : []),
            { label: "Sign out", onSelect: signOut },
          ]}
          trigger={
            <span className="flex h-9 items-center gap-2 px-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] border border-line bg-surface text-[11px] font-semibold">
                {me.studio.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">{me.studio.name}</span>
              <ChevronsUpDown size={14} className="text-muted" />
            </span>
          }
        />
      </div>
      <nav className="mt-3 flex flex-col gap-0.5 px-3">
        <NavItem to="/projects" icon={FolderOpen}>Projects</NavItem>
        <NavItem to="/library" icon={Library}>Library</NavItem>
      </nav>
      <nav className="mt-auto flex flex-col gap-0.5 px-3 pb-3">
        <NavItem to="/settings" icon={Settings}>Settings</NavItem>
      </nav>
    </>
  );
}

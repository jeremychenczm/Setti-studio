import { Link } from "react-router";
import { ArrowLeft, Boxes, CreditCard, FileCheck2, LayoutDashboard, UserRound } from "lucide-react";
import { Menu, type MenuItem } from "../../shared/ui";
import { NavItem } from "../../shared/ui/shell";

/**
 * A project's sidebar. It replaces the studio sidebar whole: a way back to the projects list, the
 * project's name with its actions, and the project's sections (more arrive with each milestone).
 */
export function ProjectNav({ projectId, projectName, actions = [] }: { projectId: string; projectName: string; actions?: MenuItem[] }) {
  return (
    <>
      <div className="flex items-center gap-1 px-3 pt-3">
        <Link to="/projects" aria-label="Back to projects" className="rounded-ui p-1.5 text-muted hover:bg-line/50">
          <ArrowLeft size={16} />
        </Link>
        <span className="min-w-0 flex-1 truncate font-medium">{projectName}</span>
        {actions.length > 0 && <Menu label="Project actions" items={actions} />}
      </div>
      <nav className="mt-3 flex flex-col gap-0.5 px-3">
        <NavItem to={`/projects/${projectId}`} icon={LayoutDashboard} end>Overview</NavItem>
        <NavItem to={`/projects/${projectId}/items`} icon={Boxes}>Items</NavItem>
        <NavItem to={`/projects/${projectId}/approvals`} icon={FileCheck2}>Approvals</NavItem>
        <NavItem to={`/projects/${projectId}/payments`} icon={CreditCard}>Payments</NavItem>
        <NavItem to={`/projects/${projectId}/client`} icon={UserRound}>Client</NavItem>
      </nav>
    </>
  );
}

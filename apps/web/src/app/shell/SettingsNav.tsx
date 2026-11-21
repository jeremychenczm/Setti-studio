import { Link } from "react-router";
import { ArrowLeft, Building2, UserRound } from "lucide-react";
import { NavItem } from "../../shared/ui/shell";

/** Settings has a sidebar of its own, like a project. */
export function SettingsNav() {
  return (
    <>
      <div className="flex items-center gap-1 px-3 pt-3">
        <Link to="/projects" aria-label="Back to the app" className="rounded-ui p-1.5 text-muted hover:bg-line/50">
          <ArrowLeft size={16} />
        </Link>
        <span className="font-medium">Settings</span>
      </div>
      <nav className="mt-3 flex flex-col gap-0.5 px-3">
        <NavItem to="/settings/account" icon={UserRound}>My account</NavItem>
        <NavItem to="/settings/studio" icon={Building2}>Studio</NavItem>
      </nav>
    </>
  );
}

import type { ReactNode } from "react";
import { NavLink } from "react-router";
import type { LucideIcon } from "lucide-react";
import { cx } from "../cx";

export function NavItem({ to, icon: Icon, end, children }: { to: string; icon: LucideIcon; end?: boolean; children: ReactNode }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cx(
          "flex h-8 items-center gap-2.5 rounded-ui px-2.5 text-[13px] transition-colors",
          isActive ? "border border-line bg-surface font-medium text-ink shadow-sm" : "border border-transparent text-ink/80 hover:bg-line/40",
        )
      }
    >
      <Icon size={16} className="shrink-0 text-muted" />
      {children}
    </NavLink>
  );
}

/** A small heading above a group of nav items. */
export const NavSection = ({ children }: { children: ReactNode }) => (
  <p className="px-2.5 pb-1 pt-4 text-[12px] text-muted">{children}</p>
);

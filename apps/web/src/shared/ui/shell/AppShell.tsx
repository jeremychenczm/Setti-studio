import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { Menu as MenuIcon } from "lucide-react";
import { BrandMark } from "../BrandMark";

/**
 * The page frame: a sidebar beside the content from tablet width up, a drawer behind a menu button on
 * phones. The sidebar's content is swapped whole when moving between studio, project and settings.
 */
export function AppShell({ nav, children }: { nav: ReactNode; children: ReactNode }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Every navigation closes the drawer, including a tap on the page you're already on (a new key).
  const { key } = useLocation();
  useEffect(() => setDrawerOpen(false), [key]);

  return (
    <div className="min-h-screen md:grid md:grid-cols-[232px_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-screen flex-col border-r border-line bg-rail md:flex">{nav}</aside>

      <div className="min-w-0">
        <div className="flex h-12 items-center gap-2 border-b border-line bg-rail px-3 md:hidden">
          <button type="button" aria-label="Open menu" onClick={() => setDrawerOpen(true)} className="rounded-ui p-1.5 text-muted hover:bg-line/50">
            <MenuIcon size={18} />
          </button>
          <BrandMark />
        </div>
        <main className="mx-auto w-full max-w-5xl px-4 py-6 md:px-8 md:py-8">{children}</main>
      </div>

      {drawerOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-ink/20" onClick={() => setDrawerOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-72 flex-col bg-rail shadow-xl">{nav}</aside>
        </div>
      )}
    </div>
  );
}

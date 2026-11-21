import type { ReactNode } from "react";

/** One sentence and one main action: every empty page uses this. */
export function EmptyState({ icon, title, text, action }: { icon?: ReactNode; title: string; text: string; action?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center py-16 text-center">
      {icon && <div className="mb-3 text-muted">{icon}</div>}
      <p className="font-medium">{title}</p>
      <p className="mt-1 text-muted">{text}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

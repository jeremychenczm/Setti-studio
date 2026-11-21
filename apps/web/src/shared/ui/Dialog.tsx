import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";

/** A card in the middle of the screen over a dimmed page; Escape or the backdrop closes it. Render it only while open. */
export function Dialog({ title, onClose, children, footer, wide = false }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-ink/20" onClick={onClose} />
      <section role="dialog" aria-modal="true" aria-label={title} className={`relative flex max-h-full w-full ${wide ? "max-w-2xl" : "max-w-lg"} flex-col rounded-ui border border-line bg-surface shadow-xl`}>
        <header className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-ui p-1 text-muted hover:bg-canvas">
            <X size={18} />
          </button>
        </header>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </section>
    </div>
  );
}

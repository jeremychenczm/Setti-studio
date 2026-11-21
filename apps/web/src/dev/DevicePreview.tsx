import { useRef, useState, type ReactNode } from "react";
import { Monitor, RotateCw, Tablet } from "lucide-react";
import { cx } from "../shared/ui";

/**
 * Temporary, development only: a switch between the normal web page and the app inside an iPad-sized
 * frame. The frame is an iframe, so media queries see the iPad's width. Remove before release.
 */
type Mode = "web" | "ipad-landscape" | "ipad-portrait";
const SIZES = { "ipad-landscape": { width: 1180, height: 820 }, "ipad-portrait": { width: 820, height: 1180 } } as const;
const STORAGE_KEY = "setti.devicePreview";
const insideFrame = window.self !== window.top;

function savedMode(): Mode {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === "ipad-landscape" || value === "ipad-portrait" ? value : "web";
  } catch {
    return "web";
  }
}

export function DevicePreview({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<Mode>(savedMode);
  const frame = useRef<HTMLIFrameElement>(null);
  if (insideFrame) return <>{children}</>;

  const choose = (next: Mode) => {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* private window: the choice just isn't remembered */
    }
    // Leaving the frame: continue where the framed app was.
    if (next === "web" && frame.current?.contentWindow) {
      window.location.href = frame.current.contentWindow.location.href;
      return;
    }
    setMode(next);
  };

  const size = mode === "web" ? null : SIZES[mode];
  // The bezel sits outside the iPad viewport, so the framed page sees exactly 1180×820 (or 820×1180).
  const BEZEL = 10;
  const outer = size ? { width: size.width + BEZEL * 2, height: size.height + BEZEL * 2 } : null;
  const scale = outer ? Math.min(1, (window.innerWidth - 48) / outer.width, (window.innerHeight - 96) / outer.height) : 1;

  return (
    <>
      {size && outer ? (
        <div className="fixed inset-0 flex items-center justify-center bg-[#d9d7d0]">
          <div style={{ width: outer.width * scale, height: outer.height * scale }}>
            <iframe
              ref={frame}
              title="iPad preview"
              src={window.location.href}
              style={{ width: size.width, height: size.height, boxSizing: "content-box", borderWidth: BEZEL, transform: `scale(${scale})`, transformOrigin: "top left" }}
              className="rounded-[18px] border-solid border-[#1f1f1d] bg-canvas shadow-2xl"
            />
          </div>
        </div>
      ) : (
        children
      )}

      {/* Above menus (z-30) but under dialogs (z-40), so it never covers a dialog's buttons. */}
      <div className="fixed bottom-4 right-4 z-[35] flex items-center gap-1 rounded-full border border-line bg-surface p-1 shadow-lg">
        <span className="px-2 text-[11px] text-muted">Preview</span>
        <PreviewButton active={mode === "web"} onClick={() => choose("web")} label="Web">
          <Monitor size={14} />
        </PreviewButton>
        <PreviewButton active={mode !== "web"} onClick={() => choose(mode === "web" ? "ipad-landscape" : mode)} label="iPad">
          <Tablet size={14} />
        </PreviewButton>
        {mode !== "web" && (
          <PreviewButton active={false} onClick={() => choose(mode === "ipad-landscape" ? "ipad-portrait" : "ipad-landscape")} label="Rotate">
            <RotateCw size={14} />
          </PreviewButton>
        )}
      </div>
    </>
  );
}

function PreviewButton({ active, onClick, label, children }: { active: boolean; onClick: () => void; label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx("flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px]", active ? "bg-action text-on-action" : "text-ink hover:bg-canvas")}
    >
      {children}
      {label}
    </button>
  );
}

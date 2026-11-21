import { useRef, useState, type ReactNode } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { ImagePlus, Star, Trash2 } from "lucide-react";
import { z } from "zod";
import { IMAGE_TYPES, ItemImage } from "@setti/contracts";
import { checkImageFiles } from "./checkImageFiles";
import { api, upload } from "../api/client";
import { Button, Label } from "../ui";

/**
 * A record's pictures (an item's or a library product's), cover first. Uploads go straight to the server
 * at `base` (they aren't part of the record's version), so this keeps its own list and refreshes the
 * rows behind it (`refresh`).
 * The file picker is hidden behind our own English button: the browser's shows text in its own language.
 */
export function ImagesField({ base, initial, refresh }: { base: string; initial: ItemImage[]; refresh: QueryKey }) {
  const [images, setImages] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const refreshRows = () => queryClient.invalidateQueries({ queryKey: refresh });

  const run = async (work: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong.");
    } finally {
      setBusy(false);
      await refreshRows(); // also after a failure part-way: the images that did go up show behind
    }
  };

  const add = (files: File[]) => run(async () => {
    // Check them all first, so a bad file doesn't leave the batch half uploaded.
    const problem = await checkImageFiles(files);
    if (problem) throw new Error(problem);
    for (const file of files) {
      const image = await upload(base, ItemImage, file);
      setImages((current) => [...current, image]);
    }
  });

  return (
    <div>
      <Label>Images</Label>
      <div className="mt-2 flex flex-wrap gap-2">
        {images.map((image, index) => (
          <div key={image.id} className="relative h-20 w-20">
            {/* Only the picture is clipped, so the menu can open past the tile. */}
            <img src={image.url} alt={`Image ${index + 1}`} className="h-full w-full rounded-ui border border-line bg-canvas object-cover" />
            {index === 0 && <span className="absolute bottom-1 left-1 rounded-[4px] bg-surface/90 px-1 text-[11px] font-medium">Cover</span>}
            <div className="absolute top-1 right-1 flex gap-1">
              {index > 0 && (
                <TileButton label={`Make image ${index + 1} the cover`} disabled={busy} onClick={() => run(async () => {
                  await api(`${base}/${image.id}/make-cover`, z.undefined(), { method: "POST" });
                  setImages((current) => [image, ...current.filter((other) => other.id !== image.id)]);
                })}><Star size={12} /></TileButton>
              )}
              <TileButton label={`Delete image ${index + 1}`} disabled={busy} onClick={() => run(async () => {
                await api(`${base}/${image.id}`, z.undefined(), { method: "DELETE" });
                setImages((current) => current.filter((other) => other.id !== image.id));
              })}><Trash2 size={12} /></TileButton>
            </div>
          </div>
        ))}
        <Button className="h-20 w-20 flex-col" disabled={busy} onClick={() => picker.current?.click()}>
          <ImagePlus size={18} />
          <span className="text-[12px]">{busy ? "Saving…" : "Add"}</span>
        </Button>
      </div>
      <input ref={picker} type="file" accept={IMAGE_TYPES.join(",")} multiple hidden onChange={(event) => {
        if (event.target.files?.length) void add(Array.from(event.target.files));
        event.target.value = "";
      }} />
      <p className="mt-2 text-[12px] text-muted">Images are saved as soon as you add or delete them.</p>
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
    </div>
  );
}

export const TileButton = ({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) => (
  <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className="flex h-6 w-6 items-center justify-center rounded-ui border border-line bg-surface/90 text-ink hover:bg-surface disabled:opacity-50">
    {children}
  </button>
);

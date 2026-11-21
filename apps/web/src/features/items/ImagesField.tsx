import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ImagePlus, Star, Trash2 } from "lucide-react";
import { z } from "zod";
import { IMAGE_MAX_BYTES, IMAGE_TYPES, ItemImage, type Item } from "@setti/contracts";
import { api, upload } from "../../shared/api/client";
import { Button, Label } from "../../shared/ui";

/**
 * An item's pictures, cover first. Uploads go straight to the server (they aren't part of the item's
 * version), so this keeps its own list and refreshes the item rows behind it.
 * The file picker is hidden behind our own English button: the browser's shows text in its own language.
 */
export function ImagesField({ item }: { item: Item }) {
  const [images, setImages] = useState(item.images);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const refreshRows = () => queryClient.invalidateQueries({ queryKey: ["items", item.projectId] });
  const base = `/items/${item.id}/images`;

  const run = async (work: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await work();
      await refreshRows();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  const add = (files: FileList) => run(async () => {
    // Check them all first, so a bad file doesn't leave the batch half uploaded.
    for (const file of Array.from(files)) {
      if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) throw new Error(`${file.name} isn't a JPEG, PNG or WebP image.`);
      if (file.size > IMAGE_MAX_BYTES) throw new Error(`${file.name} is larger than 10 MB.`);
    }
    for (const file of Array.from(files)) {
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
            <img src={image.url} alt="" className="h-full w-full rounded-ui border border-line bg-canvas object-cover" />
            {index === 0 && <span className="absolute bottom-1 left-1 rounded-[4px] bg-surface/90 px-1 text-[11px] font-medium">Cover</span>}
            <div className="absolute top-1 right-1 flex gap-1">
              {index > 0 && (
                <TileButton label="Make cover" onClick={() => run(async () => {
                  await api(`${base}/${image.id}/make-cover`, z.undefined(), { method: "POST" });
                  setImages((current) => [image, ...current.filter((other) => other.id !== image.id)]);
                })}><Star size={12} /></TileButton>
              )}
              <TileButton label="Delete image" onClick={() => run(async () => {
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
        if (event.target.files?.length) void add(event.target.files);
        event.target.value = "";
      }} />
      <p className="mt-2 text-[12px] text-muted">Images are saved as soon as you add or delete them.</p>
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
    </div>
  );
}

const TileButton = ({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) => (
  <button type="button" aria-label={label} title={label} onClick={onClick} className="flex h-6 w-6 items-center justify-center rounded-ui border border-line bg-surface/90 text-ink hover:bg-surface">
    {children}
  </button>
);

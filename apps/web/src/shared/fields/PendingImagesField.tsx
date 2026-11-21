import { useEffect, useRef, useState } from "react";
import { ImagePlus, Star, Trash2 } from "lucide-react";
import { IMAGE_TYPES } from "@setti/contracts";
import { Button, Label } from "../ui";
import { checkImageFiles } from "./checkImageFiles";
import { TileButton } from "./ImagesField";

// A stable key per picked file, so reordering keeps each tile (and its preview) instead of rebuilding them all.
const keys = new WeakMap<File, number>();
let nextKey = 0;
const keyOf = (file: File) => {
  if (!keys.has(file)) keys.set(file, nextKey++);
  return keys.get(file)!;
};

/**
 * Pictures picked for a record that isn't saved yet, cover first. Nothing is uploaded here; the form
 * uploads `files` in order after it saves the record, and passes `disabled` while it does.
 */
export function PendingImagesField({ files, onChange, disabled = false, waiting = false }: { files: File[]; onChange: (files: File[]) => void; disabled?: boolean; waiting?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const add = async (picked: File[]) => {
    const problem = await checkImageFiles(picked);
    setError(problem);
    if (!problem) onChange([...files, ...picked]);
  };

  return (
    <div>
      {/* Waiting pictures belong to a saved record whose cover is already up. */}
      <Label>{waiting ? "Waiting to upload" : "Images"}</Label>
      <div className="mt-2 flex flex-wrap gap-2">
        {files.map((file, index) => (
          <div key={keyOf(file)} className="relative h-20 w-20">
            <Preview file={file} alt={`Image ${index + 1}`} />
            {index === 0 && !waiting && <span className="absolute bottom-1 left-1 rounded-[4px] bg-surface/90 px-1 text-[11px] font-medium">Cover</span>}
            <div className="absolute top-1 right-1 flex gap-1">
              {index > 0 && !waiting && (
                <TileButton label={`Make image ${index + 1} the cover`} disabled={disabled} onClick={() => onChange([file, ...files.filter((other) => other !== file)])}>
                  <Star size={12} />
                </TileButton>
              )}
              <TileButton label={`Delete image ${index + 1}`} disabled={disabled} onClick={() => onChange(files.filter((other) => other !== file))}>
                <Trash2 size={12} />
              </TileButton>
            </div>
          </div>
        ))}
        {!waiting && (
          <Button className="h-20 w-20 flex-col" disabled={disabled} onClick={() => picker.current?.click()}>
            <ImagePlus size={18} />
            <span className="text-[12px]">Add</span>
          </Button>
        )}
      </div>
      <p className="mt-2 text-[12px] text-muted">{waiting ? "Save to try these again." : "Pictures upload when you save."}</p>
      <input ref={picker} type="file" accept={IMAGE_TYPES.join(",")} multiple hidden onChange={(event) => {
        if (event.target.files?.length) void add(Array.from(event.target.files));
        event.target.value = "";
      }} />
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
    </div>
  );
}

/** A local preview of a picked file; its object URL lives exactly as long as the tile. */
function Preview({ file, alt }: { file: File; alt: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return <img src={url} alt={alt} className="h-full w-full rounded-ui border border-line bg-canvas object-cover" />;
}

import { useRef, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { ItemImage } from "@setti/contracts";
import { upload } from "../api/client";

interface Saved {
  id: string;
  images: ItemImage[];
}

/**
 * Saving a record (a library product, a project item) whose new pictures wait in the form: the record is
 * created or updated first, then the waiting pictures go up in order. While that runs the form can't be
 * closed or saved twice. If a picture fails, the record stays saved, the form switches to editing it, and
 * the pictures not yet up stay waiting, so saving again retries them (they may exist nowhere else, such
 * as pictures read from a web page).
 */
export function useSaveWithPictures<T extends Saved>({ start, startFiles = [], uploadPath, refresh, noun, fromPage = false }: {
  start?: T;
  startFiles?: File[];
  uploadPath: (id: string) => string;
  refresh: QueryKey;
  noun: string;
  /** Filled from a web page: closing before saving would throw away a read that cost a model call. */
  fromPage?: boolean;
}) {
  const [opened, setOpened] = useState(start);
  const [files, setFiles] = useState(startFiles);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [askingToClose, setAskingToClose] = useState(false);
  const busy = useRef(false); // set in the same tick as the click, so a second click can't start a second save
  const queryClient = useQueryClient();

  /** `create` runs for a new record; `update` for a saved one and returns it as now saved. Their errors show from their mutations. */
  const save = async ({ create, update, onDone }: { create: () => Promise<T>; update: (current: T) => Promise<T>; onDone: () => void }) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setUploadError(null);
    try {
      const saved = opened ? await update(opened) : await create();
      const uploaded: ItemImage[] = [];
      for (const [index, file] of files.entries()) {
        try {
          uploaded.push(await upload(uploadPath(saved.id), ItemImage, file));
        } catch (failure) {
          const waiting = files.length - index;
          const reason = failure instanceof Error ? failure.message : "Something went wrong.";
          setOpened({ ...saved, images: [...saved.images, ...uploaded] });
          setFiles(files.slice(index));
          setUploadError(`The ${noun} is saved, but ${file.name} didn't upload: ${/[.!?]$/.test(reason) ? reason : `${reason}.`} Save again to retry ${waiting === 1 ? "it" : `the ${waiting} pictures still waiting`}.`);
          return;
        }
      }
      onDone();
    } catch {
      // A failed create or update shows its message from the mutation's state.
    } finally {
      busy.current = false;
      setSaving(false);
      void queryClient.invalidateQueries({ queryKey: refresh }); // covers that went up show in the list, even after a failure
    }
  };

  // Pictures that didn't upload, or a page read not saved yet, exist only in this form: ask before closing.
  // While asking, Escape and the backdrop do nothing; only the Discard button closes.
  const warning = opened && files.length > 0
    ? `${files.length} ${files.length === 1 ? "picture hasn't" : "pictures haven't"} been uploaded. Close and lose ${files.length === 1 ? "it" : "them"}?`
    : fromPage && !opened ? "What was read from the page isn't saved yet. Close and lose it?" : null;
  const requestClose = (onClose: () => void) => {
    if (busy.current || askingToClose) return;
    if (warning) return setAskingToClose(true);
    onClose();
  };

  return { opened, files, setFiles, uploadError, saving, save, requestClose, closeWarning: askingToClose ? warning : null, keepEditing: () => setAskingToClose(false) };
}

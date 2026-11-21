import { IMAGE_MAX_BYTES, imageTypeOf } from "@setti/contracts";

/**
 * The first reason these files can't be uploaded, or null. Checked before any upload so a batch never goes
 * up halfway; reads each file's first bytes, the same check the API makes, so a renamed file is caught here.
 */
export async function checkImageFiles(files: File[]) {
  for (const file of files) {
    if (file.size > IMAGE_MAX_BYTES) return `${file.name} is larger than 10 MB.`;
    if (!imageTypeOf(new Uint8Array(await file.slice(0, 12).arrayBuffer()))) return `${file.name} isn't a JPEG, PNG or WebP image.`;
  }
  return null;
}

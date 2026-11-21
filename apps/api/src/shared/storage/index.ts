import { mkdir, open, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Readable } from "node:stream";

/**
 * Where uploaded files live. Modules only see these calls, so moving from the local disk to an
 * object store (S3, R2) at deploy time changes this file and nothing else (decisions 18 and 20).
 * Keys are paths like "<studio>/<item>/<image>"; the database row that owns a file holds its key.
 */
export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  /** The file's bytes, or null when it isn't there (the one failure callers must expect). */
  read(key: string): Promise<Readable | null>;
  remove(key: string): Promise<void>;
}

/** Files under STORAGE_DIR (default `.data/uploads` next to the API, ignored by git). */
function localDisk(root: string): Storage {
  const path = (key: string) => join(root, key);
  return {
    async put(key, data) {
      await mkdir(dirname(path(key)), { recursive: true });
      await writeFile(path(key), data);
    },
    async read(key) {
      const handle = await open(path(key)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      return handle?.createReadStream() ?? null;
    },
    remove: (key) => rm(path(key), { force: true }),
  };
}

export const storage: Storage = localDisk(resolve(process.env.STORAGE_DIR ?? ".data/uploads"));

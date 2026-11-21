import { defineConfig } from "vitest/config";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tools started outside `npm run dev` read the repo-root .env themselves.
if (existsSync("../../.env")) process.loadEnvFile("../../.env");

export default defineConfig({
  resolve: { conditions: ["development"] },
  test: {
    env: { DATABASE_URL: process.env.TEST_DATABASE_URL ?? "", LOG_LEVEL: "silent", STORAGE_DIR: join(tmpdir(), "setti-test-uploads") },
    globalSetup: ["./test/global-setup.ts"],
  },
});

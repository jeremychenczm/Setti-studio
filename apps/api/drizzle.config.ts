import { defineConfig } from "drizzle-kit";
import { existsSync } from "node:fs";

// Tools started outside `npm run dev` read the repo-root .env themselves.
if (existsSync("../../.env")) process.loadEnvFile("../../.env");

export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/shared/auth/schema.ts", "./src/modules/*/schema.ts"],
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL! },
});

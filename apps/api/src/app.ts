import Fastify from "fastify";
import type { Health } from "@setti/contracts";

export function buildApp() {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" } });

  app.get("/api/health", async (): Promise<Health> => ({
    ok: true,
    service: "api",
    time: new Date().toISOString(),
  }));

  return app;
}

import Fastify from "fastify";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { jsonSchemaTransform, serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { Health } from "@setti/contracts";
import { registerErrorHandler } from "./shared/errors.js";
import { registerAuthHandler } from "./shared/auth/index.js";
import { studioRoutes } from "./modules/studio/index.js";
import { projectRoutes } from "./modules/projects/index.js";

export async function buildApp() {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" } }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);

  await app.register(swagger, {
    openapi: { info: { title: "Setti API", version: "0.1.0" } },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });

  app.get("/api/health", { schema: { response: { 200: Health } } }, async () => ({
    ok: true as const,
    service: "api",
    time: new Date().toISOString(),
  }));

  registerAuthHandler(app);
  await app.register(studioRoutes);
  await app.register(projectRoutes);

  return app;
}

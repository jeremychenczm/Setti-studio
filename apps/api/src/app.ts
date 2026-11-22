import Fastify from "fastify";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import multipart from "@fastify/multipart";
import { jsonSchemaTransform, serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { Health, IMAGE_MAX_BYTES } from "@setti/contracts";
import { registerErrorHandler } from "./shared/errors.js";
import { registerAuthHandler } from "./shared/auth/index.js";
import { studioRoutes } from "./modules/studio/index.js";
import { libraryRoutes } from "./modules/library/index.js";
import { beforeProjectUpdate, projectRoutes } from "./modules/projects/index.js";
import { beforeItemUpdate, currencyLock, itemRoutes } from "./modules/items/index.js";
import { portalRoutes } from "./modules/portal/index.js";
import { keepPartsWithMoney, paymentRoutes } from "./modules/payments/index.js";

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? "info",
      // Invite links carry a live token in the path; log the route, not the secret.
      serializers: { req: (request) => ({ method: request.method, url: request.url.replace(/\/invitations\/[^/?]+/, "/invitations/<token>") }) },
    },
  }).withTypeProvider<ZodTypeProvider>();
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
  await app.register(multipart, { limits: { fileSize: IMAGE_MAX_BYTES, files: 1, fields: 5, fieldSize: 1024 } });
  await app.register(studioRoutes);
  await app.register(libraryRoutes);
  await app.register(projectRoutes);
  await app.register(itemRoutes);
  await app.register(portalRoutes);
  await app.register(paymentRoutes);
  // Checks that modules further right put on changes to the ones on their left (DESIGN 6.3, rule 3a).
  beforeProjectUpdate(currencyLock);
  beforeItemUpdate(keepPartsWithMoney);

  return app;
}

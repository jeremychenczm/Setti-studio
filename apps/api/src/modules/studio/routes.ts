import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { CreateStudio, Me, Studio } from "@setti/contracts";
import { createStudio, me } from "./service.js";

export const studioRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get("/api/me", { schema: { response: { 200: Me } } }, (request, reply) => me(request, reply));

  app.post("/api/studios", { schema: { body: CreateStudio, response: { 201: Studio } } }, async (request, reply) => {
    reply.status(201);
    return createStudio(request, request.body.name);
  });
};

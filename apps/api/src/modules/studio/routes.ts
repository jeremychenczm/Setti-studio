import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { CreateStudio, Me, Studio, UpdateMe, UpdateStudio } from "@setti/contracts";
import { createStudio, me, renameMe, renameStudio } from "./service.js";

export const studioRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get("/api/me", { schema: { response: { 200: Me } } }, (request, reply) => me(request, reply));

  app.patch("/api/me", { schema: { body: UpdateMe, response: { 200: Me } } }, (request, reply) => renameMe(request, reply, request.body.name));

  app.patch("/api/studio", { schema: { body: UpdateStudio, response: { 200: Studio } } }, (request) => renameStudio(request, request.body.name));

  app.post("/api/studios", { schema: { body: CreateStudio, response: { 201: Studio } } }, async (request, reply) => {
    reply.status(201);
    return createStudio(request, request.body.name);
  });
};

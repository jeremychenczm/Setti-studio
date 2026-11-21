import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { CreateProject, ListProjectsQuery, Project, ProjectPage, ProjectParams, UpdateProject } from "@setti/contracts";
import { requireStudio } from "../../shared/auth/index.js";
import { createProject, getProject, listProjects, setArchived, updateProject } from "./service.js";

export const projectRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get("/api/projects", { schema: { querystring: ListProjectsQuery, response: { 200: ProjectPage } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return listProjects(studioId, request.query);
  });

  app.post("/api/projects", { schema: { body: CreateProject, response: { 201: Project } } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    reply.status(201);
    return createProject(studioId, request.body);
  });

  app.get("/api/projects/:id", { schema: { params: ProjectParams, response: { 200: Project } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return getProject(studioId, request.params.id);
  });

  app.patch("/api/projects/:id", { schema: { params: ProjectParams, body: UpdateProject, response: { 200: Project } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return updateProject(studioId, request.params.id, request.body);
  });

  app.post("/api/projects/:id/archive", { schema: { params: ProjectParams, response: { 200: Project } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return setArchived(studioId, request.params.id, true);
  });

  app.post("/api/projects/:id/unarchive", { schema: { params: ProjectParams, response: { 200: Project } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return setArchived(studioId, request.params.id, false);
  });
};

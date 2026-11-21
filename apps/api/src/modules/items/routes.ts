import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { AddFromLibrary, Area, AreaInput, CreateItem, IdParams, ImageParams, Item, ItemImage, ItemList, LibraryProduct, ListItemsQuery, ProjectScopedParams, SaveToLibrary, UpdateItem } from "@setti/contracts";
import { badRequest } from "../../shared/errors.js";
import { requireStudio } from "../../shared/auth/index.js";
import { addFromLibrary, saveToLibrary } from "./copying.js";
import { addImage, deleteImage, makeCover, readImage } from "./images.js";
import { createArea, createItem, deleteArea, getItem, listAreas, listItems, renameArea, setRemoved, updateItem } from "./service.js";

export const itemRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get("/api/projects/:projectId/areas", { schema: { params: ProjectScopedParams, response: { 200: z.array(Area) } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return listAreas(studioId, request.params.projectId);
  });

  app.post("/api/projects/:projectId/areas", { schema: { params: ProjectScopedParams, body: AreaInput, response: { 201: Area } } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    reply.status(201);
    return createArea(studioId, request.params.projectId, request.body.name);
  });

  app.patch("/api/areas/:id", { schema: { params: IdParams, body: AreaInput, response: { 200: Area } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return renameArea(studioId, request.params.id, request.body.name);
  });

  app.delete("/api/areas/:id", { schema: { params: IdParams } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    await deleteArea(studioId, request.params.id);
    return reply.status(204).send();
  });

  app.get("/api/projects/:projectId/items", { schema: { params: ProjectScopedParams, querystring: ListItemsQuery, response: { 200: ItemList } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return listItems(studioId, request.params.projectId, request.query.removed);
  });

  app.post("/api/projects/:projectId/items", { schema: { params: ProjectScopedParams, body: CreateItem, response: { 201: Item } } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    reply.status(201);
    return createItem(studioId, request.params.projectId, request.body);
  });

  app.post("/api/projects/:projectId/items/from-library", { schema: { params: ProjectScopedParams, body: AddFromLibrary, response: { 201: Item } } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    reply.status(201);
    return addFromLibrary(studioId, request.params.projectId, request.body);
  });

  app.post("/api/items/:id/save-to-library", { schema: { params: IdParams, body: SaveToLibrary, response: { 201: LibraryProduct } } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    reply.status(201);
    return saveToLibrary(studioId, request.params.id, request.body);
  });

  app.get("/api/items/:id", { schema: { params: IdParams, response: { 200: Item } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return getItem(studioId, request.params.id);
  });

  app.patch("/api/items/:id", { schema: { params: IdParams, body: UpdateItem, response: { 200: Item } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return updateItem(studioId, request.params.id, request.body);
  });

  app.post("/api/items/:id/remove", { schema: { params: IdParams, response: { 200: Item } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return setRemoved(studioId, request.params.id, true);
  });

  app.post("/api/items/:id/restore", { schema: { params: IdParams, response: { 200: Item } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return setRemoved(studioId, request.params.id, false);
  });

  // Images: a multipart upload with one file; files are served only to the studio that owns them.
  app.post("/api/items/:id/images", { schema: { params: IdParams, consumes: ["multipart/form-data"], response: { 201: ItemImage } } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    const file = await request.file();
    if (!file) throw badRequest("Attach an image.");
    const image = await addImage(studioId, request.params.id, await file.toBuffer());
    reply.status(201);
    return image;
  });

  app.get("/api/items/:id/images/:imageId", { schema: { params: ImageParams } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    const image = await readImage(studioId, request.params.id, request.params.imageId);
    // Ids never point at a different file, so the browser may keep it; nosniff keeps it an image.
    return reply.type(image.contentType).header("cache-control", "private, max-age=31536000, immutable").header("x-content-type-options", "nosniff").send(image.stream);
  });

  app.delete("/api/items/:id/images/:imageId", { schema: { params: ImageParams } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    await deleteImage(studioId, request.params.id, request.params.imageId);
    return reply.status(204).send();
  });

  app.post("/api/items/:id/images/:imageId/make-cover", { schema: { params: ImageParams } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    await makeCover(studioId, request.params.id, request.params.imageId);
    return reply.status(204).send();
  });
};

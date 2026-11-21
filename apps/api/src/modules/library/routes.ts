import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { CreateLibraryProduct, ExtractedProduct, ExtractProduct, IdParams, ImageParams, ItemImage, LibraryPage, LibraryProduct, ListLibraryQuery, UpdateLibraryProduct } from "@setti/contracts";
import { badRequest } from "../../shared/errors.js";
import { requireStudio } from "../../shared/auth/index.js";
import { extractProduct, liveDeps } from "./extract/service.js";
import { addImage, deleteImage, makeCover, readImage } from "./images.js";
import { createProduct, getProduct, listProducts, setArchived, updateProduct } from "./service.js";

export const libraryRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get("/api/library", { schema: { querystring: ListLibraryQuery, response: { 200: LibraryPage } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return listProducts(studioId, request.query);
  });

  app.post("/api/library", { schema: { body: CreateLibraryProduct, response: { 201: LibraryProduct } } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    reply.status(201);
    return createProduct(studioId, request.body);
  });

  // Reads a supplier's product page into a draft; saves nothing (the form does, once the designer has checked it).
  app.post("/api/library/extract", { schema: { body: ExtractProduct, response: { 200: ExtractedProduct } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return extractProduct(studioId, request.body.url, liveDeps());
  });

  app.get("/api/library/:id", { schema: { params: IdParams, response: { 200: LibraryProduct } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return getProduct(studioId, request.params.id);
  });

  app.patch("/api/library/:id", { schema: { params: IdParams, body: UpdateLibraryProduct, response: { 200: LibraryProduct } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return updateProduct(studioId, request.params.id, request.body);
  });

  app.post("/api/library/:id/archive", { schema: { params: IdParams, response: { 200: LibraryProduct } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return setArchived(studioId, request.params.id, true);
  });

  app.post("/api/library/:id/restore", { schema: { params: IdParams, response: { 200: LibraryProduct } } }, async (request) => {
    const { studioId } = await requireStudio(request);
    return setArchived(studioId, request.params.id, false);
  });

  // Images: a multipart upload with one file; files are served only to the studio that owns them.
  app.post("/api/library/:id/images", { schema: { params: IdParams, consumes: ["multipart/form-data"], response: { 201: ItemImage } } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    const file = await request.file();
    if (!file) throw badRequest("Attach an image.");
    const image = await addImage(studioId, request.params.id, await file.toBuffer());
    reply.status(201);
    return image;
  });

  app.get("/api/library/:id/images/:imageId", { schema: { params: ImageParams } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    const image = await readImage(studioId, request.params.id, request.params.imageId);
    // Ids never point at a different file, so the browser may keep it; nosniff keeps it an image.
    return reply.type(image.contentType).header("cache-control", "private, max-age=31536000, immutable").header("x-content-type-options", "nosniff").send(image.stream);
  });

  app.delete("/api/library/:id/images/:imageId", { schema: { params: ImageParams } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    await deleteImage(studioId, request.params.id, request.params.imageId);
    return reply.status(204).send();
  });

  app.post("/api/library/:id/images/:imageId/make-cover", { schema: { params: ImageParams } }, async (request, reply) => {
    const { studioId } = await requireStudio(request);
    await makeCover(studioId, request.params.id, request.params.imageId);
    return reply.status(204).send();
  });
};

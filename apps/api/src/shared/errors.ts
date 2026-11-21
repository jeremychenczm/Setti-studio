import type { FastifyError, FastifyInstance } from "fastify";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";
import type { ApiError } from "@setti/contracts";

/** An error the client caused or should see; anything else becomes a 500. */
export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

export const badRequest = (message: string) => new AppError(400, "bad_request", message);
export const unauthorized = () => new AppError(401, "unauthorized", "Sign in first.");
export const forbidden = (code: string, message: string) => new AppError(403, code, message);
export const notFound = (what = "Not found") => new AppError(404, "not_found", what);
export const conflict = (message: string) => new AppError(409, "conflict", message);

/** Postgres check-constraint violations are business rules the database enforces. */
const CHECK_VIOLATION = "23514";
/** A unique constraint: either a name that must differ (constraints named *_name_unique) or two requests racing. */
const UNIQUE_VIOLATION = "23505";
/** A foreign key: something was removed while another request still pointed at it (a room deleted mid-edit). */
const FOREIGN_KEY_VIOLATION = "23503";

export function registerErrorHandler(app: FastifyInstance) {
  app.setNotFoundHandler((request, reply) => {
    const body: ApiError = { error: "not_found", message: `No route for ${request.method} ${request.url}` };
    return reply.status(404).send(body);
  });

  app.setErrorHandler((error: FastifyError & { cause?: { code?: string; constraint_name?: string } }, request, reply) => {
    const send = (status: number, body: ApiError) => reply.status(status).send(body);

    if (error instanceof AppError) return send(error.status, { error: error.code, message: error.message });
    if (hasZodFastifySchemaValidationErrors(error)) return send(400, { error: "bad_request", message: error.message });
    if (error.cause?.code === CHECK_VIOLATION) return send(400, { error: "bad_request", message: "The request breaks a data rule." });
    if (error.cause?.code === UNIQUE_VIOLATION) {
      const message = error.cause.constraint_name?.endsWith("_name_unique") ? "That name is already in use." : "This changed at the same moment as another request. Reload and try again.";
      return send(409, { error: "conflict", message });
    }
    if (error.cause?.code === FOREIGN_KEY_VIOLATION) return send(409, { error: "conflict", message: "Something this refers to just changed. Reload and try again." });
    if (error.code === "FST_REQ_FILE_TOO_LARGE") return send(413, { error: "too_large", message: "Images can be 10 MB at most." });
    if (error.statusCode && error.statusCode < 500) return send(error.statusCode, { error: "bad_request", message: error.message });

    request.log.error(error);
    return send(500, { error: "internal", message: "Something went wrong." });
  });
}

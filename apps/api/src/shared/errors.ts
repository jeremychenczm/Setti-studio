import type { FastifyError, FastifyInstance } from "fastify";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";
import type { ApiError } from "@setti/contracts";

/** An error the client caused or should see; anything else becomes a 500. */
export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export const badRequest = (message: string) => new AppError(400, "bad_request", message);
export const unauthorized = () => new AppError(401, "unauthorized", "Sign in first.");
export const forbidden = (code: string, message: string) => new AppError(403, code, message);
export const notFound = (what = "Not found") => new AppError(404, "not_found", what);
export const conflict = (message: string) => new AppError(409, "conflict", message);

/** Postgres check-constraint violations are business rules the database enforces. */
const CHECK_VIOLATION = "23514";

export function registerErrorHandler(app: FastifyInstance) {
  app.setNotFoundHandler((request, reply) => {
    const body: ApiError = { error: "not_found", message: `No route for ${request.method} ${request.url}` };
    return reply.status(404).send(body);
  });

  app.setErrorHandler((error: FastifyError & { cause?: { code?: string } }, request, reply) => {
    const send = (status: number, body: ApiError) => reply.status(status).send(body);

    if (error instanceof AppError) return send(error.status, { error: error.code, message: error.message });
    if (hasZodFastifySchemaValidationErrors(error)) return send(400, { error: "bad_request", message: error.message });
    if (error.cause?.code === CHECK_VIOLATION) return send(400, { error: "bad_request", message: "The request breaks a data rule." });
    if (error.statusCode && error.statusCode < 500) return send(error.statusCode, { error: "bad_request", message: error.message });

    request.log.error(error);
    return send(500, { error: "internal", message: "Something went wrong." });
  });
}

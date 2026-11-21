import type { z } from "zod";
import { ApiError } from "@setti/contracts";

/** A non-2xx answer from the API, with the server's own code and message. */
export class ApiRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** Call the API and parse the answer with the contract's schema. The browser sends the session cookie. */
export async function api<T extends z.ZodType>(path: string, schema: T, options: { method?: string; body?: unknown } = {}): Promise<z.infer<T>> {
  const hasBody = options.body !== undefined;
  const response = await fetch(`/api${path}`, {
    method: options.method ?? "GET",
    credentials: "include",
    headers: hasBody ? { "content-type": "application/json" } : undefined,
    body: hasBody ? JSON.stringify(options.body) : undefined,
  });
  const body: unknown = response.status === 204 ? undefined : await response.json();
  if (!response.ok) {
    const error = ApiError.safeParse(body);
    throw new ApiRequestError(response.status, error.success ? error.data.error : "unknown", error.success ? error.data.message : response.statusText);
  }
  return schema.parse(body);
}

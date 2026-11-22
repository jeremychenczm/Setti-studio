import type { z } from "zod";
import { ApiError } from "@setti/contracts";

/** A non-2xx answer from the API, with the server's own code and message. */
export class ApiRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** fetch, with a lost connection turned into a plain English error (the browser's own text varies). */
const send = (input: string, init: RequestInit) =>
  fetch(input, init).catch(() => {
    throw new ApiRequestError(0, "network", "Setti couldn't reach the server. Check your connection and try again.");
  });

/** Call the API and parse the answer with the contract's schema. The browser sends the session cookie. */
export async function api<T extends z.ZodType>(path: string, schema: T, options: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<z.infer<T>> {
  const hasBody = options.body !== undefined;
  const response = await send(`/api${path}`, {
    method: options.method ?? "GET",
    credentials: "include",
    headers: { ...(hasBody && { "content-type": "application/json" }), ...options.headers },
    body: hasBody ? JSON.stringify(options.body) : undefined,
  });
  return answer(response, schema);
}

/** Send one file as multipart form data (the browser sets the boundary). */
export async function upload<T extends z.ZodType>(path: string, schema: T, file: File): Promise<z.infer<T>> {
  const form = new FormData();
  form.append("file", file);
  return answer(await send(`/api${path}`, { method: "POST", credentials: "include", body: form }), schema);
}

async function answer<T extends z.ZodType>(response: Response, schema: T): Promise<z.infer<T>> {
  const body: unknown = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = ApiError.safeParse(body);
    if (error.success) throw new ApiRequestError(response.status, error.data.error, error.data.message);
    // Something in front of the API answered instead (a gateway timeout, an outage page): say it plainly.
    throw new ApiRequestError(response.status, "unknown", response.status >= 500 ? "The server didn't answer in time. Try again in a moment." : "Something went wrong. Try again.");
  }
  return schema.parse(body);
}

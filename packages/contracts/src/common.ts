import { z } from "zod";

/** Every non-2xx response from the API has this shape. */
export const ApiError = z.object({ error: z.string(), message: z.string() });
export type ApiError = z.infer<typeof ApiError>;

/** The version an edit was read at; a stale one gets 409. Postgres integer range, so a huge one is a 400, not a 500. */
export const RecordVersion = z.int32();

export const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type PageQuery = z.infer<typeof PageQuery>;

/** A page of a list endpoint. */
export const page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), total: z.number().int() });

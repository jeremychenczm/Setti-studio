import { z } from "zod";

export const StudioRole = z.enum(["owner", "admin", "member"]);
export type StudioRole = z.infer<typeof StudioRole>;

export const Studio = z.object({ id: z.uuid(), name: z.string(), role: StudioRole });
export type Studio = z.infer<typeof Studio>;

/** GET /api/me: the signed-in user and the studio this session works in (null until they create one). */
export const Me = z.object({
  user: z.object({ id: z.uuid(), name: z.string(), email: z.email() }),
  studio: Studio.nullable(),
});
export type Me = z.infer<typeof Me>;

/** POST /api/studios */
export const CreateStudio = z.object({ name: z.string().trim().min(1).max(80) });
export type CreateStudio = z.infer<typeof CreateStudio>;

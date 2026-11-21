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

const name = z.string().trim().min(1).max(80);

/** POST /api/studios */
export const CreateStudio = z.object({ name });
export type CreateStudio = z.infer<typeof CreateStudio>;

/** PATCH /api/studio: renames the studio this session works in. */
export const UpdateStudio = z.object({ name });
export type UpdateStudio = z.infer<typeof UpdateStudio>;

/** PATCH /api/me */
export const UpdateMe = z.object({ name });
export type UpdateMe = z.infer<typeof UpdateMe>;

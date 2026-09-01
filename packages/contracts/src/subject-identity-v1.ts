import { z } from "zod";

export const subjectIdentityV1Schema = z.object({
  family_id: z.string().uuid(),
  person_id: z.string().uuid(),
}).strict();

export type SubjectIdentityV1 = z.infer<typeof subjectIdentityV1Schema>;

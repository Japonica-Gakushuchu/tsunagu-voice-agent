import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AnalysisStore } from "../analysis/analysis-store.js";

const bindingSchema = z.object({
  google_subject: z.string().min(1).max(255),
  family_id: z.string().uuid(),
  viewer_person_id: z.string().uuid(),
  subject_person_id: z.string().uuid(),
  verified_phone_number: z.string().regex(/^\+[1-9]\d{7,14}$/),
}).strict();

function authorized(request: FastifyRequest, token: string): boolean {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export async function registerIdentitySyncApi(app: FastifyInstance, input: {
  store: AnalysisStore;
  apiToken: string;
}): Promise<void> {
  app.post("/v1/internal/identity-bindings", async (request, reply) => {
    if (!authorized(request, input.apiToken)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const body = bindingSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_request" });
    const value = body.data;
    input.store.syncIdentityBinding({
      googleSubject: value.google_subject,
      familyId: value.family_id,
      viewerPersonId: value.viewer_person_id,
      phoneNumber: value.verified_phone_number,
      subjectPersonId: value.subject_person_id,
    });
    return reply.code(204).send();
  });
}

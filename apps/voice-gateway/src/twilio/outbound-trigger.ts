import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { OutboundCallService } from "./outbound-call-service.js";

export async function registerInternalOutboundCallTrigger(app: FastifyInstance, input: { token: string; service: OutboundCallService }): Promise<void> {
  app.post("/v1/internal/outbound-calls", async (request, reply) => {
    const expected = Buffer.from(`Bearer ${input.token}`); const actual = Buffer.from(typeof request.headers.authorization === "string" ? request.headers.authorization : "");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return reply.code(401).send({ error: "unauthorized" });
    const parsed = z.object({ familyId: z.string().min(1).max(128), personId: z.string().min(1).max(128) }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    const result = await input.service.start({ familyId: parsed.data.familyId, subjectId: parsed.data.personId });
    return result.accepted ? reply.code(202).send({ accepted: true, callId: result.request.id }) : reply.code(409).send(result);
  });
}

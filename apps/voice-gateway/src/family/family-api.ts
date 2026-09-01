import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AnalysisStore } from "../analysis/analysis-store.js";

const querySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) });
const familyParamsSchema = z.object({ familyId: z.string().min(1).max(128) });
const eventParamsSchema = familyParamsSchema.extend({ eventId: z.string().uuid() });
const personIdSchema = z.string().min(1).max(128);

function authorized(request: FastifyRequest, token: string): boolean {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export async function registerFamilyApi(app: FastifyInstance, input: { store: AnalysisStore; apiToken: string }): Promise<void> {
  app.addHook("onRequest", async (request, reply) => {
    if (request.url.startsWith("/v1/families/") && !authorized(request, input.apiToken)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });
  app.get("/v1/families/:familyId/notifications", async (request, reply) => {
    const query = querySchema.safeParse(request.query);
    const params = familyParamsSchema.safeParse(request.params);
    const personId = personIdSchema.safeParse(request.headers["x-person-id"]);
    if (!query.success || !params.success || !personId.success) return reply.code(400).send({ error: "invalid_request" });
    try {
      return { data: input.store.listPendingNotifications(params.data.familyId, personId.data, query.data.limit) };
    } catch {
      return reply.code(403).send({ error: "forbidden" });
    }
  });
  app.post("/v1/families/:familyId/notifications/:eventId/ack", async (request, reply) => {
    const params = eventParamsSchema.safeParse(request.params);
    const personId = personIdSchema.safeParse(request.headers["x-person-id"]);
    if (!params.success || !personId.success) return reply.code(400).send({ error: "invalid_request" });
    try {
      if (!input.store.markNotificationDelivered(params.data.familyId, personId.data, params.data.eventId)) {
        return reply.code(404).send({ error: "notification_not_found" });
      }
    } catch {
      return reply.code(403).send({ error: "forbidden" });
    }
    return reply.code(204).send();
  });
}

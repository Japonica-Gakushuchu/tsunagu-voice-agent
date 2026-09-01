import jwt from "jsonwebtoken";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AnalysisStore } from "../analysis/analysis-store.js";

const querySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) });
const familyParamsSchema = z.object({ familyId: z.string().min(1).max(128) });
const eventParamsSchema = familyParamsSchema.extend({ eventId: z.string().uuid() });
const claimsSchema = z.object({
  sub: z.string().min(1).max(128),
  family_id: z.string().min(1).max(128),
  role: z.literal("child"),
});

export type FamilyJwtConfig = { secret: string; issuer: string; audience: string };

function authenticate(request: FastifyRequest, config: FamilyJwtConfig) {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) return undefined;
  try {
    return claimsSchema.parse(jwt.verify(header.slice(7), config.secret, {
      algorithms: ["HS256"], issuer: config.issuer, audience: config.audience,
    }));
  } catch {
    return undefined;
  }
}

export async function registerFamilyApi(app: FastifyInstance, input: { store: AnalysisStore; jwt: FamilyJwtConfig }): Promise<void> {
  app.get("/v1/families/:familyId/notifications", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const query = querySchema.safeParse(request.query);
    const params = familyParamsSchema.safeParse(request.params);
    if (!query.success || !params.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try {
      return { data: input.store.listPendingNotifications(params.data.familyId, claims.sub, query.data.limit) };
    } catch {
      return reply.code(403).send({ error: "forbidden" });
    }
  });
  app.post("/v1/families/:familyId/notifications/:eventId/ack", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = eventParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try {
      if (!input.store.markNotificationDelivered(params.data.familyId, claims.sub, params.data.eventId)) {
        return reply.code(404).send({ error: "notification_not_found" });
      }
    } catch {
      return reply.code(403).send({ error: "forbidden" });
    }
    return reply.code(204).send();
  });
}

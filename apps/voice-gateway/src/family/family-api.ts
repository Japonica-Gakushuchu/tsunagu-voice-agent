import jwt from "jsonwebtoken";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AnalysisStore } from "../analysis/analysis-store.js";

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: z.enum(["pending", "delivered", "all"]).default("pending"),
  cursor: z.string().max(512).optional(),
});
const familyParamsSchema = z.object({ familyId: z.string().min(1).max(128) });
const eventParamsSchema = familyParamsSchema.extend({ eventId: z.string().uuid() });
const subjectParamsSchema = familyParamsSchema.extend({ subjectId: z.string().min(1).max(128) });
const historyQuerySchema = z.object({
  granularity: z.enum(["day", "week"]).default("day"),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().max(512).optional(),
});
const timeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable();
const preferencesSchema = z.object({
  enabled: z.boolean(), attention_only: z.boolean(),
  quiet_hours_start: timeSchema, quiet_hours_end: timeSchema,
}).refine((value) => (value.quiet_hours_start === null) === (value.quiet_hours_end === null), {
  message: "quiet hours start and end must both be set or null",
});
const profileSchema = z.object({ display_name: z.string().trim().min(1).max(80) });
const unlinkSchema = z.object({ confirm: z.literal("UNLINK") });
const claimsSchema = z.object({
  sub: z.string().min(1).max(128),
  family_id: z.string().min(1).max(128),
  role: z.literal("child"),
});
const seniorClaimsSchema = claimsSchema.extend({ role: z.literal("senior") });
const memoryParamsSchema = familyParamsSchema.extend({ memoryId: z.string().uuid() });
const memoryCorrectionSchema = z.object({ summary: z.string().trim().min(1).max(200) });
const reviewParamsSchema = familyParamsSchema.extend({ reviewId: z.string().uuid() });
const reviewDecisionSchema = z.object({ decision: z.enum(["approved", "denied"]) });
const invitationCreateSchema = z.object({
  confirm: z.literal("INVITE"),
  expires_in_minutes: z.number().int().min(5).max(7 * 24 * 60).default(24 * 60),
});
const invitationAcceptSchema = z.object({
  token: z.string().min(32).max(256),
  confirm: z.literal("JOIN"),
});
const initialLinkParamsSchema = familyParamsSchema.extend({ requestId: z.string().uuid() });
const initialLinkVerifySchema = z.object({
  postal_code: z.string().trim().min(8).max(64),
  confirm: z.literal("REQUEST_PHONE_APPROVAL"),
});

export type FamilyJwtConfig = { issuer: string; audience: string } & (
  | { publicKey: string; secret?: never }
  | { secret: string; publicKey?: never }
);

function encodeCursor(value: Record<string, string> | null): string | null {
  return value ? Buffer.from(JSON.stringify(value), "utf8").toString("base64url") : null;
}

function decodeCursor<T extends Record<string, string>>(value: string | undefined, keys: Array<keyof T>): T | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
    if (!keys.every((key) => typeof parsed[String(key)] === "string")) return undefined;
    return parsed as T;
  } catch { return undefined; }
}

function authenticate(request: FastifyRequest, config: FamilyJwtConfig) {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) return undefined;
  try {
    const verificationKey = "publicKey" in config ? config.publicKey : config.secret;
    return claimsSchema.parse(jwt.verify(header.slice(7), verificationKey, {
      algorithms: ["publicKey" in config ? "RS256" : "HS256"], issuer: config.issuer, audience: config.audience,
    }));
  } catch {
    return undefined;
  }
}

function authenticateSenior(request: FastifyRequest, config: FamilyJwtConfig) {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) return undefined;
  try {
    const verificationKey = "publicKey" in config ? config.publicKey : config.secret;
    return seniorClaimsSchema.parse(jwt.verify(header.slice(7), verificationKey, {
      algorithms: ["publicKey" in config ? "RS256" : "HS256"], issuer: config.issuer, audience: config.audience,
    }));
  } catch { return undefined; }
}

export async function registerFamilyApi(app: FastifyInstance, input: {
  store: AnalysisStore; jwt: FamilyJwtConfig;
  onInitialPhoneApprovalRequested?: (request: { requestId: string; familyId: string; subjectId: string }) => void | Promise<void>;
}): Promise<void> {
  app.post("/v1/families/:familyId/initial-links/:requestId/verify-postal-code", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = initialLinkParamsSchema.safeParse(request.params);
    const body = initialLinkVerifySchema.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try {
      const link = input.store.verifyInitialFamilyLinkCode({
        requestId: params.data.requestId, familyId: params.data.familyId,
        applicantPersonId: claims.sub, postalCode: body.data.postal_code,
      });
      await input.onInitialPhoneApprovalRequested?.({
        requestId: link.id, familyId: link.familyId, subjectId: link.subjectId,
      });
      return { data: link };
    } catch { return reply.code(400).send({ error: "invalid_expired_or_locked_code" }); }
  });
  app.get("/v1/families/:familyId/initial-links/:requestId", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = initialLinkParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    const data = input.store.getInitialFamilyLink(params.data.requestId, params.data.familyId, claims.sub);
    return data ? { data } : reply.code(404).send({ error: "initial_link_not_found" });
  });
  app.post("/v1/families/:familyId/invitations", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = familyParamsSchema.safeParse(request.params);
    const body = invitationCreateSchema.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try {
      const invitation = input.store.createFamilyInvitation({
        familyId: params.data.familyId, inviterPersonId: claims.sub,
        ttlMinutes: body.data.expires_in_minutes,
      });
      // The token is returned once for delivery by a separate trusted SMS/email service.
      return reply.code(201).send({ data: invitation });
    } catch { return reply.code(403).send({ error: "forbidden" }); }
  });
  app.post("/v1/families/:familyId/invitations/accept", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = familyParamsSchema.safeParse(request.params);
    const body = invitationAcceptSchema.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try {
      input.store.acceptFamilyInvitation({ familyId: params.data.familyId, childPersonId: claims.sub, token: body.data.token });
      return reply.code(204).send();
    } catch { return reply.code(400).send({ error: "invalid_or_expired_invitation" }); }
  });
  app.get("/v1/families/:familyId/notifications", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const query = querySchema.safeParse(request.query);
    const params = familyParamsSchema.safeParse(request.params);
    if (!query.success || !params.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    const cursor = decodeCursor<{ createdAt: string; eventId: string }>(query.data.cursor, ["createdAt", "eventId"]);
    if (query.data.cursor && !cursor) return reply.code(400).send({ error: "invalid_cursor" });
    try {
      const page = input.store.listNotifications({
        familyId: params.data.familyId, viewerPersonId: claims.sub, status: query.data.status, limit: query.data.limit,
        ...(cursor ? { beforeCreatedAt: cursor.createdAt, beforeEventId: cursor.eventId } : {}),
      });
      return { data: page.data, next_cursor: encodeCursor(page.nextCursor) };
    } catch {
      return reply.code(403).send({ error: "forbidden" });
    }
  });
  app.get("/v1/families/:familyId/subjects/:subjectId/status/latest", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = subjectParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try {
      const data = input.store.findLatestFamilyProjection(params.data.familyId, claims.sub, params.data.subjectId);
      return data ? { data } : reply.code(404).send({ error: "status_not_found" });
    } catch { return reply.code(403).send({ error: "forbidden" }); }
  });
  app.get("/v1/families/:familyId/subjects/:subjectId/status/history", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = subjectParamsSchema.safeParse(request.params);
    const query = historyQuerySchema.safeParse(request.query);
    if (!params.success || !query.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    const cursor = decodeCursor<{ analyzedAt: string; conversationId: string }>(query.data.cursor, ["analyzedAt", "conversationId"]);
    if (query.data.cursor && !cursor) return reply.code(400).send({ error: "invalid_cursor" });
    try {
      const page = input.store.listFamilyProjectionHistory({
        familyId: params.data.familyId, viewerPersonId: claims.sub, subjectId: params.data.subjectId,
        granularity: query.data.granularity, limit: query.data.limit,
        ...(cursor ? { beforeAnalyzedAt: cursor.analyzedAt, beforeConversationId: cursor.conversationId } : {}),
      });
      return { data: page.data, next_cursor: encodeCursor(page.nextCursor) };
    } catch { return reply.code(403).send({ error: "forbidden" }); }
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
  app.get("/v1/families/:familyId/members", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = familyParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try { return { data: input.store.listFamilyMembers(params.data.familyId, claims.sub) }; }
    catch { return reply.code(403).send({ error: "forbidden" }); }
  });
  app.patch("/v1/families/:familyId/members/me/profile", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = familyParamsSchema.safeParse(request.params);
    const body = profileSchema.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try {
      input.store.listFamilyMembers(params.data.familyId, claims.sub);
      input.store.setPersonDisplayName(claims.sub, body.data.display_name);
      return reply.code(204).send();
    } catch { return reply.code(403).send({ error: "forbidden" }); }
  });
  app.get("/v1/families/:familyId/members/me/notification-preferences", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = familyParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try { return { data: input.store.getNotificationPreferences(params.data.familyId, claims.sub) }; }
    catch { return reply.code(403).send({ error: "forbidden" }); }
  });
  app.put("/v1/families/:familyId/members/me/notification-preferences", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = familyParamsSchema.safeParse(request.params);
    const body = preferencesSchema.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try {
      input.store.setNotificationPreferences({
        familyId: params.data.familyId, viewerPersonId: claims.sub,
        enabled: body.data.enabled, attentionOnly: body.data.attention_only,
        quietHoursStart: body.data.quiet_hours_start, quietHoursEnd: body.data.quiet_hours_end,
      });
      return reply.code(204).send();
    } catch { return reply.code(403).send({ error: "forbidden" }); }
  });
  app.delete("/v1/families/:familyId/members/me", async (request, reply) => {
    const claims = authenticate(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = familyParamsSchema.safeParse(request.params);
    const body = unlinkSchema.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try { input.store.unlinkChildMember(params.data.familyId, claims.sub); }
    catch { return reply.code(403).send({ error: "forbidden" }); }
    return reply.code(204).send();
  });
  app.get("/v1/families/:familyId/subjects/me/memories", async (request, reply) => {
    const claims = authenticateSenior(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = familyParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try { return { data: input.store.listConversationMemories(params.data.familyId, claims.sub, 50) }; }
    catch { return reply.code(403).send({ error: "forbidden" }); }
  });
  app.patch("/v1/families/:familyId/subjects/me/memories/:memoryId", async (request, reply) => {
    const claims = authenticateSenior(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = memoryParamsSchema.safeParse(request.params);
    const body = memoryCorrectionSchema.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try {
      return { data: input.store.correctConversationMemory({
        familyId: params.data.familyId, subjectId: claims.sub, memoryId: params.data.memoryId, summary: body.data.summary,
      }) };
    } catch { return reply.code(404).send({ error: "memory_not_found_or_not_allowed" }); }
  });
  app.delete("/v1/families/:familyId/subjects/me/memories/:memoryId", async (request, reply) => {
    const claims = authenticateSenior(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = memoryParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try {
      if (!input.store.deleteConversationMemory(params.data.familyId, claims.sub, params.data.memoryId)) {
        return reply.code(404).send({ error: "memory_not_found" });
      }
    } catch { return reply.code(403).send({ error: "forbidden" }); }
    return reply.code(204).send();
  });
  app.patch("/v1/families/:familyId/subjects/me/safety-reviews/:reviewId/family-sharing", async (request, reply) => {
    const claims = authenticateSenior(request, input.jwt);
    if (!claims) return reply.code(401).send({ error: "unauthorized" });
    const params = reviewParamsSchema.safeParse(request.params);
    const body = reviewDecisionSchema.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_request" });
    if (claims.family_id !== params.data.familyId) return reply.code(403).send({ error: "forbidden" });
    try {
      if (!input.store.setHumanReviewFamilyShareDecision({
        reviewId: params.data.reviewId, familyId: params.data.familyId, subjectId: claims.sub, decision: body.data.decision,
      })) return reply.code(404).send({ error: "review_not_found" });
    } catch { return reply.code(403).send({ error: "forbidden" }); }
    return reply.code(204).send();
  });
}

import Fastify, { type FastifyInstance } from "fastify";
import jwt from "jsonwebtoken";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { registerFamilyApi } from "../../apps/voice-gateway/src/family/family-api.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";

describe("family API identity isolation", () => {
  const secret = "test-family-secret-at-least-32-characters";
  const jwtConfig = { secret, issuer: "test-issuer", audience: "test-audience" };
  const tokenFor = (subject: string, familyId = "family-1", role = "child") => jwt.sign(
    { family_id: familyId, role }, secret,
    { algorithm: "HS256", subject, issuer: jwtConfig.issuer, audience: jwtConfig.audience, expiresIn: "5m" },
  );
  let app: FastifyInstance;
  let store: AnalysisStore;
  beforeEach(async () => {
    app = Fastify(); store = new AnalysisStore(":memory:");
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    store.registerFamilyMember({ familyId: "family-1", personId: "child-1", role: "child" });
    await registerFamilyApi(app, { store, jwt: jwtConfig });
    const analysis = createAnalysisFixture();
    analysis.shareCandidates.push({ category: "sleep", observation: "架空のテスト観察", reason: "APIテスト", evidence: [{ speaker: "user", text: "架空の発言" }], approvalRequired: true });
    store.save({ familyId: "family-1", callId: "family-call", subjectId: "senior-1", transcript: "synthetic transcript", analysis });
    await app.ready();
  });
  afterEach(async () => { await app.close(); store.close(); });

  it("requires service authentication", async () => {
    const response = await app.inject({ method: "GET", url: "/v1/families/family-1/notifications" });
    expect(response.statusCode).toBe(401);
  });
  it("returns and acknowledges notifications for a child member", async () => {
    const headers = { authorization: `Bearer ${tokenFor("child-1")}` };
    const response = await app.inject({ method: "GET", url: "/v1/families/family-1/notifications", headers });
    expect(response.statusCode).toBe(200); expect(response.body).not.toContain("synthetic transcript");
    expect(response.body).not.toContain("evidence");
    expect(response.body).not.toContain("confidence");
    const notification = response.json<{ data: Array<{ eventId: string; payload: { schema_version: string; overall_status: string } }> }>().data[0]!;
    expect(notification.payload).toMatchObject({
      schema_version: "family_projection.v1",
      overall_status: "insufficient_information",
    });
    const eventId = notification.eventId;
    const ack = await app.inject({ method: "POST", url: `/v1/families/family-1/notifications/${eventId}/ack`, headers });
    expect(ack.statusCode).toBe(204);
    const delivered = await app.inject({
      method: "GET", url: "/v1/families/family-1/notifications?status=delivered&limit=1", headers,
    });
    expect(delivered.statusCode).toBe(200);
    expect(delivered.json<{ data: Array<{ eventId: string }> }>().data[0]?.eventId).toBe(eventId);
  });
  it("returns latest and daily family-safe status history", async () => {
    const headers = { authorization: `Bearer ${tokenFor("child-1")}` };
    const latest = await app.inject({
      method: "GET", url: "/v1/families/family-1/subjects/senior-1/status/latest", headers,
    });
    expect(latest.statusCode).toBe(200);
    expect(latest.body).not.toContain("synthetic transcript");
    expect(latest.json<{ data: { projection: { schema_version: string } } }>().data.projection.schema_version)
      .toBe("family_projection.v1");
    const history = await app.inject({
      method: "GET", url: "/v1/families/family-1/subjects/senior-1/status/history?granularity=day&limit=10", headers,
    });
    expect(history.statusCode).toBe(200);
    expect(history.json<{ data: Array<{ periodStart: string }> }>().data[0]?.periodStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
  it("rejects a non-child role in the JWT", async () => {
    const response = await app.inject({ method: "GET", url: "/v1/families/family-1/notifications", headers: { authorization: `Bearer ${tokenFor("senior-1", "family-1", "senior")}` } });
    expect(response.statusCode).toBe(401);
  });
  it("rejects a child who is not a DB member", async () => {
    const response = await app.inject({ method: "GET", url: "/v1/families/family-1/notifications", headers: { authorization: `Bearer ${tokenFor("unrelated-child")}` } });
    expect(response.statusCode).toBe(403);
  });
  it("rejects a JWT issued for another family", async () => {
    const response = await app.inject({ method: "GET", url: "/v1/families/family-1/notifications", headers: { authorization: `Bearer ${tokenFor("child-1", "family-2")}` } });
    expect(response.statusCode).toBe(403);
  });

  it("accepts RS256 tokens with a public key and rejects HS256 confusion", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaApp = Fastify();
    await registerFamilyApi(rsaApp, {
      store,
      jwt: {
        publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
        issuer: jwtConfig.issuer, audience: jwtConfig.audience,
      },
    });
    await rsaApp.ready();
    const token = jwt.sign(
      { family_id: "family-1", role: "child" }, privateKey,
      { algorithm: "RS256", subject: "child-1", issuer: jwtConfig.issuer, audience: jwtConfig.audience, expiresIn: "5m" },
    );
    const accepted = await rsaApp.inject({
      method: "GET", url: "/v1/families/family-1/notifications",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(accepted.statusCode).toBe(200);

    const wrongAlgorithm = tokenFor("child-1");
    const rejected = await rsaApp.inject({
      method: "GET", url: "/v1/families/family-1/notifications",
      headers: { authorization: `Bearer ${wrongAlgorithm}` },
    });
    expect(rejected.statusCode).toBe(401);
    await rsaApp.close();
  });
  it("manages display name and notification preferences for the authenticated child", async () => {
    const headers = { authorization: `Bearer ${tokenFor("child-1")}` };
    const profile = await app.inject({
      method: "PATCH", url: "/v1/families/family-1/members/me/profile", headers,
      payload: { display_name: "家族A" },
    });
    expect(profile.statusCode).toBe(204);
    const members = await app.inject({ method: "GET", url: "/v1/families/family-1/members", headers });
    expect(members.json<{ data: Array<{ personId: string; displayName: string | null }> }>().data)
      .toContainEqual(expect.objectContaining({ personId: "child-1", displayName: "家族A" }));

    const saved = await app.inject({
      method: "PUT", url: "/v1/families/family-1/members/me/notification-preferences", headers,
      payload: { enabled: true, attention_only: true, quiet_hours_start: "21:00", quiet_hours_end: "07:00" },
    });
    expect(saved.statusCode).toBe(204);
    const preferences = await app.inject({
      method: "GET", url: "/v1/families/family-1/members/me/notification-preferences", headers,
    });
    expect(preferences.json().data).toMatchObject({ enabled: true, attentionOnly: true, quietHoursStart: "21:00" });
  });
  it("allows only explicit self-unlink and invalidates subsequent family access", async () => {
    const headers = { authorization: `Bearer ${tokenFor("child-1")}` };
    const rejected = await app.inject({
      method: "DELETE", url: "/v1/families/family-1/members/me", headers, payload: { confirm: "no" },
    });
    expect(rejected.statusCode).toBe(400);
    const unlinked = await app.inject({
      method: "DELETE", url: "/v1/families/family-1/members/me", headers, payload: { confirm: "UNLINK" },
    });
    expect(unlinked.statusCode).toBe(204);
    const after = await app.inject({ method: "GET", url: "/v1/families/family-1/members", headers });
    expect(after.statusCode).toBe(403);
  });
  it("allows an existing child member to issue a single-use invitation", async () => {
    const familyHeaders = { authorization: `Bearer ${tokenFor("child-1")}` };
    const created = await app.inject({
      method: "POST", url: "/v1/families/family-1/invitations", headers: familyHeaders,
      payload: { confirm: "INVITE", expires_in_minutes: 60 },
    });
    expect(created.statusCode).toBe(201);
    const token = created.json<{ data: { token: string } }>().data.token;

    const childHeaders = { authorization: `Bearer ${tokenFor("new-child")}` };
    const accepted = await app.inject({
      method: "POST", url: "/v1/families/family-1/invitations/accept", headers: childHeaders,
      payload: { token, confirm: "JOIN" },
    });
    expect(accepted.statusCode).toBe(204);
    const members = await app.inject({ method: "GET", url: "/v1/families/family-1/members", headers: childHeaders });
    expect(members.statusCode).toBe(200);
    expect(members.json<{ data: Array<{ personId: string }> }>().data)
      .toContainEqual(expect.objectContaining({ personId: "new-child" }));

    const reused = await app.inject({
      method: "POST", url: "/v1/families/family-1/invitations/accept",
      headers: { authorization: `Bearer ${tokenFor("another-child")}` }, payload: { token, confirm: "JOIN" },
    });
    expect(reused.statusCode).toBe(400);
  });
  it("does not require or allow the senior account to issue family invitations", async () => {
    const response = await app.inject({
      method: "POST", url: "/v1/families/family-1/invitations",
      headers: { authorization: `Bearer ${tokenFor("senior-1", "family-1", "senior")}` },
      payload: { confirm: "INVITE", expires_in_minutes: 60 },
    });
    expect(response.statusCode).toBe(401);
  });
  it("allows the senior, but not a child, to inspect and correct conversation memory", async () => {
    const notMentioned = {
      mention_status: "not_mentioned" as const, assessment: "unknown" as const,
      observation: null, confidence: null, evidence: [],
      privacy: { sharing_scope: "record_only" as const, sensitivity: "normal" as const, approval_required: false as const },
    };
    store.saveStructured({
      callId: "memory-call", familyId: "family-1", subjectId: "senior-1", transcript: "memory source",
      analysis: {
        schema_version: "post_call_analysis.v1", meal: notMentioned, sleep: notMentioned, outing: notMentioned, mood: notMentioned,
        conversation_memories: [{ category: "preferences", summary: "紅茶が好き", sensitivity: "normal", memory_scope: "conversation_memory", evidence: [{ speaker: "user", text: "紅茶が好き" }] }],
      },
    });
    const seniorHeaders = { authorization: `Bearer ${tokenFor("senior-1", "family-1", "senior")}` };
    const listed = await app.inject({ method: "GET", url: "/v1/families/family-1/subjects/me/memories", headers: seniorHeaders });
    expect(listed.statusCode).toBe(200);
    const memoryId = listed.json<{ data: Array<{ id: string; summary: string }> }>().data[0]!.id;
    const childAttempt = await app.inject({
      method: "PATCH", url: `/v1/families/family-1/subjects/me/memories/${memoryId}`,
      headers: { authorization: `Bearer ${tokenFor("child-1")}` }, payload: { summary: "改ざん" },
    });
    expect(childAttempt.statusCode).toBe(401);
    const corrected = await app.inject({
      method: "PATCH", url: `/v1/families/family-1/subjects/me/memories/${memoryId}`,
      headers: seniorHeaders, payload: { summary: "ほうじ茶が好き" },
    });
    expect(corrected.statusCode).toBe(200);
    expect(corrected.json().data.summary).toBe("ほうじ茶が好き");
  });
});

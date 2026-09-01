import Fastify, { type FastifyInstance } from "fastify";
import jwt from "jsonwebtoken";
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
});

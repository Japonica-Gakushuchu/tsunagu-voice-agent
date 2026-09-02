import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { createPlaintextTestCipher } from "../helpers/test-cipher.js";
import { registerFamilyApi } from "../../apps/voice-gateway/src/family/family-api.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";

describe("family API identity isolation", () => {
  const token = "test-family-token-at-least-32-characters";
  let app: FastifyInstance;
  let store: AnalysisStore;
  beforeEach(async () => {
    app = Fastify();
    store = new AnalysisStore(":memory:", {
      cipher: createPlaintextTestCipher(),
    });
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    store.registerFamilyMember({ familyId: "family-1", personId: "child-1", role: "child" });
    await registerFamilyApi(app, { store, apiToken: token });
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
    const headers = { authorization: `Bearer ${token}`, "x-person-id": "child-1" };
    const response = await app.inject({ method: "GET", url: "/v1/families/family-1/notifications", headers });
    expect(response.statusCode).toBe(200); expect(response.body).not.toContain("synthetic transcript");
    const eventId = response.json<{ data: Array<{ eventId: string }> }>().data[0]!.eventId;
    const ack = await app.inject({ method: "POST", url: `/v1/families/family-1/notifications/${eventId}/ack`, headers });
    expect(ack.statusCode).toBe(204);
  });
  it("rejects senior and unrelated person access", async () => {
    for (const personId of ["senior-1", "unrelated-child"]) {
      const response = await app.inject({ method: "GET", url: "/v1/families/family-1/notifications", headers: { authorization: `Bearer ${token}`, "x-person-id": personId } });
      expect(response.statusCode).toBe(403);
    }
  });
});

import Fastify from "fastify";
import jwt from "jsonwebtoken";
import { afterEach, describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { registerFamilyApi } from "../../apps/voice-gateway/src/family/family-api.js";

describe("initial family linking", () => {
  const secret = "test-family-secret-at-least-32-characters";
  const jwtConfig = { secret, issuer: "test-issuer", audience: "test-audience" };
  const resources: Array<{ app: ReturnType<typeof Fastify>; store: AnalysisStore }> = [];
  afterEach(async () => {
    for (const resource of resources) { await resource.app.close(); resource.store.close(); }
    resources.length = 0;
  });

  it("requires postal possession and phone approval before registering the first child", async () => {
    const store = new AnalysisStore(":memory:");
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    const link = store.createInitialFamilyLink({ familyId: "family-1", subjectId: "senior-1", ttlDays: 10 });
    const phoneRequests: string[] = [];
    const app = Fastify(); resources.push({ app, store });
    await registerFamilyApi(app, {
      store, jwt: jwtConfig,
      onInitialPhoneApprovalRequested: ({ requestId }) => { phoneRequests.push(requestId); },
    });
    await app.ready();
    const token = jwt.sign(
      { family_id: "family-1", role: "child" }, secret,
      { algorithm: "HS256", subject: "child-1", issuer: jwtConfig.issuer, audience: jwtConfig.audience, expiresIn: "5m" },
    );
    const headers = { authorization: `Bearer ${token}` };

    const verified = await app.inject({
      method: "POST", url: `/v1/families/family-1/initial-links/${link.id}/verify-postal-code`, headers,
      payload: { postal_code: link.postalCode, confirm: "REQUEST_PHONE_APPROVAL" },
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json().data.status).toBe("awaiting_phone_approval");
    expect(phoneRequests).toEqual([link.id]);
    expect((await app.inject({ method: "GET", url: "/v1/families/family-1/members", headers })).statusCode).toBe(403);

    store.decideInitialFamilyLink({ requestId: link.id, approved: true });
    const status = await app.inject({ method: "GET", url: `/v1/families/family-1/initial-links/${link.id}`, headers });
    expect(status.json().data.status).toBe("approved");
    expect((await app.inject({ method: "GET", url: "/v1/families/family-1/members", headers })).statusCode).toBe(200);
    expect(() => store.createInitialFamilyLink({ familyId: "family-1", subjectId: "senior-1" }))
      .toThrow("already complete");
  });

  it("locks the postal request after five failed codes", () => {
    const store = new AnalysisStore(":memory:");
    const app = Fastify(); resources.push({ app, store });
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    const link = store.createInitialFamilyLink({ familyId: "family-1", subjectId: "senior-1" });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(() => store.verifyInitialFamilyLinkCode({
        requestId: link.id, familyId: "family-1", applicantPersonId: "attacker", postalCode: "WRONG-CODE",
      })).toThrow();
    }
    expect(() => store.verifyInitialFamilyLinkCode({
      requestId: link.id, familyId: "family-1", applicantPersonId: "child-1", postalCode: link.postalCode,
    })).toThrow("unavailable");
  });
});

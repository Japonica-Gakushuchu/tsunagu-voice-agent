import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { registerGoogleFamilyApi } from "../../apps/voice-gateway/src/family/google-family-api.js";
import { createPlaintextTestCipher } from "../helpers/test-cipher.js";

describe("Google family identity API", () => {
  let app: FastifyInstance;
  let store: AnalysisStore;
  const verifier = { verify: vi.fn(async () => ({ subject: "google-user-1" })) };

  beforeEach(async () => {
    app = Fastify();
    store = new AnalysisStore(":memory:", { cipher: createPlaintextTestCipher() });
    store.registerFamilyMember({ familyId: "family-a", personId: "viewer-a", role: "child" });
    store.registerFamilyMember({ familyId: "family-a", personId: "senior-a", role: "senior" });
    store.registerFamilyMember({ familyId: "family-b", personId: "viewer-b", role: "child" });
    store.registerFamilyMember({ familyId: "family-b", personId: "senior-b", role: "senior" });
    store.linkGoogleUser({ googleSubject: "google-user-1", familyId: "family-a", viewerPersonId: "viewer-a" });
    store.linkGoogleUser({ googleSubject: "google-user-1", familyId: "family-b", viewerPersonId: "viewer-b" });
    await registerGoogleFamilyApi(app, { store, verifier });
    await app.ready();
  });
  afterEach(async () => { await app.close(); store.close(); });

  it("resolves every family and monitored subject from a verified Google sub", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/v1/google/me/families",
      headers: { authorization: "Bearer verified-id-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(verifier.verify).toHaveBeenCalledWith("verified-id-token");
    expect(response.json().data).toEqual([
      { familyId: "family-a", viewerPersonId: "viewer-a", subjectPersonId: "senior-a" },
      { familyId: "family-b", viewerPersonId: "viewer-b", subjectPersonId: "senior-b" },
    ]);
  });

  it("does not trust an unverified user identifier", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/google/me/families" })).statusCode).toBe(401);
  });
});

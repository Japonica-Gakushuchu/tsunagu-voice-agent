import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { registerIdentitySyncApi } from "../../apps/voice-gateway/src/family/identity-sync-api.js";
import { createPlaintextTestCipher } from "../helpers/test-cipher.js";

describe("trusted identity sync API", () => {
  const token = "identity-sync-token-at-least-32-characters";
  const payload = {
    google_subject: "google-sub-1",
    family_id: "00000000-0000-4000-8000-000000000001",
    viewer_person_id: "00000000-0000-4000-8000-000000000002",
    subject_person_id: "00000000-0000-4000-8000-000000000003",
    verified_phone_number: "+815000000001",
  };
  let app: FastifyInstance;
  let store: AnalysisStore;
  beforeEach(async () => {
    app = Fastify();
    store = new AnalysisStore(":memory:", { cipher: createPlaintextTestCipher() });
    await registerIdentitySyncApi(app, { store, apiToken: token });
    await app.ready();
  });
  afterEach(async () => { await app.close(); store.close(); });

  it("atomically establishes Google, family, monitored subject, and phone lookups", async () => {
    const response = await app.inject({
      method: "POST", url: "/v1/internal/identity-bindings",
      headers: { authorization: `Bearer ${token}` }, payload,
    });
    expect(response.statusCode).toBe(204);
    expect(store.listGoogleFamilyScopes("google-sub-1")).toEqual([{
      familyId: payload.family_id,
      viewerPersonId: payload.viewer_person_id,
      subjectPersonId: payload.subject_person_id,
    }]);
    expect(store.resolvePhoneSubject(payload.verified_phone_number)).toEqual({
      family_id: payload.family_id,
      person_id: payload.subject_person_id,
    });
  });

  it("rejects untrusted and malformed binding requests", async () => {
    expect((await app.inject({ method: "POST", url: "/v1/internal/identity-bindings", payload })).statusCode).toBe(401);
    expect((await app.inject({
      method: "POST", url: "/v1/internal/identity-bindings",
      headers: { authorization: `Bearer ${token}` },
      payload: { ...payload, verified_phone_number: "050-0000-0001" },
    })).statusCode).toBe(400);
  });
});

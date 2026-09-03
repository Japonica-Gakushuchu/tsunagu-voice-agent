import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { registerTestControlApi } from "../../apps/voice-gateway/src/testing/test-control-api.js";
import { createPlaintextTestCipher } from "../helpers/test-cipher.js";

describe("test control API", () => {
  const token = "test-control-token-at-least-32-characters";
  const headers = { authorization: `Bearer ${token}` };
  let app: FastifyInstance;
  let store: AnalysisStore;
  beforeEach(async () => {
    app = Fastify();
    store = new AnalysisStore(":memory:", { cipher: createPlaintextTestCipher() });
    await registerTestControlApi(app, { store, apiToken: token });
    await app.ready();
  });
  afterEach(async () => { await app.close(); store.close(); });

  it("creates multiple isolated families for one synthetic Google user", async () => {
    const response = await app.inject({
      method: "POST", url: "/v1/test/fixtures/families", headers,
      payload: {
        google_subject: "test-google-user",
        count: 3,
        base_date: "2026-10-15T03:00:00.000Z",
        phone_numbers: ["+815000000001", "+815000000002"],
      },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().families).toHaveLength(3);
    expect(response.json().now).toBe("2026-10-15T03:00:00.000Z");
    expect(store.listGoogleFamilyScopes("test-google-user")).toHaveLength(3);
    expect(store.resolvePhoneSubject("+815000000001")).toEqual({
      family_id: response.json().families[0].familyId,
      person_id: response.json().families[0].subjectPersonId,
    });
  });

  it("changes the virtual test date and rejects missing authentication", async () => {
    expect((await app.inject({ method: "PUT", url: "/v1/test/clock", payload: { now: "2027-01-01T00:00:00.000Z" } })).statusCode).toBe(401);
    const changed = await app.inject({ method: "PUT", url: "/v1/test/clock", headers, payload: { now: "2027-01-01T00:00:00.000Z" } });
    expect(changed.json()).toEqual({ now: "2027-01-01T00:00:00.000Z" });
  });
});

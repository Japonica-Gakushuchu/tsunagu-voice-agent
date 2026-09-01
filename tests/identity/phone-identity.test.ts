import { describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { createPhoneLookupHash } from "../../apps/voice-gateway/src/identity/phone-identity.js";

describe("inbound phone identity", () => {
  const secret = "test-only-secret-that-is-at-least-32-characters";

  it("creates a stable keyed hash without exposing the phone number", () => {
    const hash = createPhoneLookupHash("+819012345678", secret);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).toBe(createPhoneLookupHash(" +819012345678 ", secret));
    expect(hash).not.toContain("819012345678");
  });

  it("persists a senior mapping and prevents reassignment across families", () => {
    const store = new AnalysisStore(":memory:");
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    store.registerFamilyMember({ familyId: "family-2", personId: "senior-2", role: "senior" });
    const lookupHash = createPhoneLookupHash("+819012345678", secret);
    store.registerInboundIdentity({ provider: "twilio", lookupHash, familyId: "family-1", subjectId: "senior-1" });
    expect(store.resolveInboundIdentity("twilio", lookupHash)).toEqual({ familyId: "family-1", subjectId: "senior-1" });
    expect(() => store.registerInboundIdentity({
      provider: "twilio", lookupHash, familyId: "family-2", subjectId: "senior-2",
    })).toThrow("already assigned");
    expect(JSON.stringify(store.listAuditEvents("family-1"))).not.toContain("819012345678");
    store.close();
  });

  it("rejects invalid phone numbers and short secrets", () => {
    expect(() => createPhoneLookupHash("09012345678", secret)).toThrow("E.164");
    expect(() => createPhoneLookupHash("+819012345678", "short")).toThrow("at least 32");
  });
});

import { describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { CallSessionRegistry } from "../../apps/voice-gateway/src/call/session-registry.js";
import { OutboundCallService } from "../../apps/voice-gateway/src/twilio/outbound-call-service.js";
import { createPlaintextTestCipher } from "../helpers/test-cipher.js";

describe("OutboundCallService", () => {
  it("dials only the verified phone binding and persists its lifecycle", async () => {
    const cipher = createPlaintextTestCipher();
    const store = new AnalysisStore(":memory:", { cipher });
    store.syncIdentityBinding({ googleSubject: "google-sub", familyId: "family-1", viewerPersonId: "child-1", subjectPersonId: "senior-1", phoneNumber: "+815000000001" });
    let dialedTo = "";
    const service = new OutboundCallService({ store, sessions: new CallSessionRegistry(), twilio: { create: async (input) => { dialedTo = input.to; return { sid: "CA-test" }; } }, config: { enabled: true, publicBaseUrl: "https://voice.example.test", fromNumber: "+815000000002", maxConcurrent: 2, maxAttempts: 3, timezone: "UTC", allowedStartHour: 0, allowedEndHour: 24 }, now: () => new Date("2026-09-04T12:00:00Z") });

    const result = await service.start({ familyId: "family-1", subjectId: "senior-1" });
    expect(result.accepted).toBe(true);
    expect(dialedTo).toBe("+815000000001");
    if (!result.accepted) throw new Error("call rejected");
    expect(result.request.status).toBe("dialing");
    expect(service.applyStatus({ sessionId: result.request.id, status: "ringing", twilioCallSid: "CA-test" })?.status).toBe("ringing");
    expect(service.applyStatus({ sessionId: result.request.id, status: "completed", twilioCallSid: "CA-test" })?.status).toBe("completed");
    store.close(); cipher.destroy();
  });

  it("rejects an unbound or opted-out subject", async () => {
    const cipher = createPlaintextTestCipher(); const store = new AnalysisStore(":memory:", { cipher });
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    const service = new OutboundCallService({ store, sessions: new CallSessionRegistry(), twilio: { create: async () => ({ sid: "unused" }) }, config: { enabled: true, publicBaseUrl: "https://voice.example.test", fromNumber: "+815000000002", maxConcurrent: 2, maxAttempts: 3, timezone: "UTC", allowedStartHour: 0, allowedEndHour: 24 } });
    expect(await service.start({ familyId: "family-1", subjectId: "senior-1" })).toEqual({ accepted: false, reason: "contact_missing" });
    store.setOutboundCallOptOut({ familyId: "family-1", subjectId: "senior-1", optedOut: true });
    expect(await service.start({ familyId: "family-1", subjectId: "senior-1" })).toEqual({ accepted: false, reason: "opted_out" });
    store.close(); cipher.destroy();
  });
});

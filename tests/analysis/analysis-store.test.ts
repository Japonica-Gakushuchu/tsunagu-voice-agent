import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";
import { createPlaintextTestCipher } from "../helpers/test-cipher.js";
import { buildPersistedConversationSummary } from "../../apps/voice-gateway/src/analysis/persisted-conversation-summary.js";

describe("AnalysisStore identity isolation", () => {
  const identity = { familyId: "family-1", subjectId: "senior-1" };
  let store: AnalysisStore;

  beforeEach(() => {
    store = new AnalysisStore(":memory:", {
      cipher: createPlaintextTestCipher(),
    });
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    store.registerFamilyMember({ familyId: "family-1", personId: "child-1", role: "child" });
  });
  afterEach(() => store.close());

  const analysisAt = (analyzedAt: string) => Promise.resolve(createAnalysisFixture(analyzedAt));

  it("stores and updates a conversation for its senior only", async () => {
    const first = await analysisAt("2026-08-29T10:00:00.000Z");
    const updated = await analysisAt("2026-08-30T10:00:00.000Z");
    store.save({ ...identity, callId: "call-1", transcript: "first", analysis: first });
    store.save({ ...identity, callId: "call-1", transcript: "updated", analysis: updated });
    expect(store.findByCallId("call-1", "family-1", "senior-1")?.transcript)
      .toBe(buildPersistedConversationSummary(updated));
    expect(store.findByCallId("call-1", "family-1", "another-person")).toBeUndefined();
  });

  it("never mixes baseline history between senior users", async () => {
    store.registerFamilyMember({ familyId: "family-2", personId: "senior-2", role: "senior" });
    store.save({ familyId: "family-2", subjectId: "senior-2", callId: "other-call", transcript: "other", analysis: await analysisAt("2026-08-30T10:00:00.000Z") });
    expect(store.findHistory({ ...identity, before: "2026-09-01T10:00:00.000Z", maxAgeDays: 30, limit: 10 })).toHaveLength(0);
  });

  it("allows only a child in the same family to consume notifications", async () => {
    const analysis = await analysisAt("2026-08-31T10:00:00.000Z");
    analysis.shareCandidates.push({ category: "sleep", observation: "synthetic observation", reason: "test", evidence: [{ speaker: "user", text: "synthetic evidence" }], approvalRequired: true });
    store.save({ ...identity, callId: "call-1", transcript: "text", analysis });
    const notifications = store.listPendingNotifications("family-1", "child-1", 100);
    expect(notifications).toHaveLength(analysis.shareCandidates.length);
    expect(() => store.listPendingNotifications("family-1", "senior-1", 100)).toThrow("family access denied");
    expect(store.markNotificationDelivered("family-1", "child-1", notifications[0]!.eventId)).toBe(true);
  });

  it("rejects a child as a conversation subject", async () => {
    await expect(async () => store.save({ familyId: "family-1", subjectId: "child-1", callId: "invalid", transcript: "text", analysis: await analysisAt("2026-08-31T10:00:00.000Z") })).rejects.toThrow("conversation subject must be the senior member");
  });
});

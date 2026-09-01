import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";

describe("AnalysisStore identity isolation", () => {
  const identity = { familyId: "family-1", subjectId: "senior-1" };
  let store: AnalysisStore;

  beforeEach(() => {
    store = new AnalysisStore(":memory:");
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
    expect(store.findByCallId("call-1", "family-1", "senior-1")?.transcript).toBe("updated");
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
    const ackAudit = store.listAuditEvents("family-1").find((event) => event.eventType === "family_notification.acknowledged.v1");
    expect(ackAudit).toMatchObject({
      actorPersonId: "child-1", subjectPersonId: "senior-1",
      conversationId: "call-1", targetEventId: notifications[0]!.eventId,
      metadata: {},
    });
  });

  it("rejects a child as a conversation subject", async () => {
    await expect(async () => store.save({ familyId: "family-1", subjectId: "child-1", callId: "invalid", transcript: "text", analysis: await analysisAt("2026-08-31T10:00:00.000Z") })).rejects.toThrow("conversation subject must be the senior member");
  });

  it("stores only an approved family projection in the outbox", () => {
    const notMentioned = {
      mention_status: "not_mentioned" as const, assessment: "unknown" as const,
      observation: null, confidence: null, evidence: [],
      privacy: { sharing_scope: "record_only" as const, sensitivity: "normal" as const, approval_required: false as const },
    };
    store.setFamilyTopicConsent({ ...identity, topic: "meal", granted: true, policyVersion: "family-sharing.v1" });
    store.saveStructured({
      ...identity, callId: "structured-call", transcript: "synthetic transcript",
      analysis: {
        schema_version: "post_call_analysis.v1",
        meal: {
          mention_status: "mentioned", assessment: "no_issue",
          observation: "食事は普段どおり", confidence: 0.9,
          evidence: [{ speaker: "user", text: "いつもどおり食べた" }],
          privacy: { sharing_scope: "family_candidate", sensitivity: "normal", approval_required: true },
        },
        sleep: notMentioned, outing: notMentioned, mood: notMentioned,
      },
    });
    const [notification] = store.listPendingNotifications("family-1", "child-1", 10);
    expect(notification?.payload).toEqual({
      schema_version: "family_projection.v1",
      overall_status: "normal",
      meal_status: "normal", sleep_status: "unknown",
      outing_status: "unknown", mood_status: "unknown",
      ai_insight: "食事は普段どおり", family_summary: "食事は普段どおり",
    });
    expect(JSON.stringify(notification)).not.toContain("evidence");
    expect(JSON.stringify(notification)).not.toContain("confidence");

    const projectionAudit = store.listAuditEvents("family-1")
      .find((event) => event.eventType === "family_projection.created.v1");
    expect(projectionAudit).toMatchObject({
      actorPersonId: null, subjectPersonId: "senior-1", conversationId: "structured-call",
      metadata: {
        schema_version: "family_projection.v1",
        overall_status: "normal",
        shared_topics: ["meal"],
      },
    });
    expect(JSON.stringify(projectionAudit)).not.toContain("evidence");
    expect(JSON.stringify(projectionAudit)).not.toContain("confidence");
    expect(JSON.stringify(projectionAudit)).not.toContain("synthetic transcript");

    store.setFamilyTopicConsent({ ...identity, topic: "meal", granted: false, policyVersion: "family-sharing.v1" });
    expect(store.getApprovedFamilyTopics(identity.familyId, identity.subjectId)).not.toContain("meal");
    const consentEvents = store.listAuditEvents("family-1")
      .filter((event) => event.eventType.startsWith("family_topic_consent."));
    expect(consentEvents.map((event) => event.eventType)).toEqual([
      "family_topic_consent.revoked.v1",
      "family_topic_consent.granted.v1",
    ]);
    expect(consentEvents.every((event) => event.actorPersonId === "senior-1")).toBe(true);
  });
});

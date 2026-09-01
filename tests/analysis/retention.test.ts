import { describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";

const notMentioned = {
  mention_status: "not_mentioned" as const, assessment: "unknown" as const,
  observation: null, confidence: null, evidence: [],
  privacy: { sharing_scope: "record_only" as const, sensitivity: "normal" as const, approval_required: false as const },
};
const analysis = { schema_version: "post_call_analysis.v1" as const, meal: notMentioned, sleep: notMentioned, outing: notMentioned, mood: notMentioned };

function seededStore(): AnalysisStore {
  const store = new AnalysisStore(":memory:");
  store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
  store.registerFamilyMember({ familyId: "family-1", personId: "child-1", role: "child" });
  return store;
}

describe("retention and erasure", () => {
  it("purges expired conversations and terminal jobs", () => {
    const store = seededStore();
    store.saveStructured({ callId: "old-call", familyId: "family-1", subjectId: "senior-1", transcript: "old transcript", analysis, analyzedAt: "2025-01-01T00:00:00.000Z" });
    store.enqueueAnalysisJob({ callId: "failed-job", familyId: "family-1", subjectId: "senior-1", transcript: "job transcript", maxAttempts: 1, createdAt: "2025-01-01T00:00:00.000Z" });
    const job = store.claimAnalysisJob({ now: "2025-01-01T00:00:01.000Z" });
    if (!job) throw new Error("job missing");
    store.retryAnalysisJob(job, "analysis_failed", new Date("2025-01-01T00:00:02.000Z"));
    const result = store.purgeExpiredData({
      conversationsBefore: "2026-01-01T00:00:00.000Z",
      auditBefore: "2026-01-01T00:00:00.000Z",
      finishedJobsBefore: "2026-01-01T00:00:00.000Z",
    });
    expect(result).toMatchObject({ conversations: 1, jobs: 1 });
    expect(store.getAnalysisJobStatus("failed-job")).toBeUndefined();
    store.close();
  });

  it("deletes all subject-owned data without affecting another family", () => {
    const store = seededStore();
    store.registerFamilyMember({ familyId: "family-2", personId: "senior-2", role: "senior" });
    store.saveStructured({ callId: "call-1", familyId: "family-1", subjectId: "senior-1", transcript: "private one", analysis });
    store.saveStructured({ callId: "call-2", familyId: "family-2", subjectId: "senior-2", transcript: "private two", analysis });
    expect(store.deleteSubjectData("family-1", "senior-1")).toBe(true);
    expect(store.listAuditEvents("family-1")).toHaveLength(0);
    expect(store.listAuditEvents("family-2")).not.toHaveLength(0);
    expect(store.deleteFamilyData("family-2")).toBe(true);
    expect(store.deleteFamilyData("family-2")).toBe(false);
    store.close();
  });
});

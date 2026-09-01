import { describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";

describe("human review cases", () => {
  it("deduplicates alerts and never approves family sharing by default", () => {
    const store = new AnalysisStore(":memory:");
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    const first = store.recordHumanReviewCase({ callId: "call-1", familyId: "family-1", subjectId: "senior-1", category: "chest_pain_or_breathing_complaint", evidence: "胸が苦しい" });
    const duplicate = store.recordHumanReviewCase({ callId: "call-1", familyId: "family-1", subjectId: "senior-1", category: "chest_pain_or_breathing_complaint", evidence: "胸が痛い" });
    expect(duplicate).toBe(first);
    expect(store.listPendingHumanReviewCases()).toMatchObject([{
      id: first, familyShareDecision: "not_requested", evidence: "胸が苦しい",
    }]);
    expect(store.setHumanReviewFamilyShareDecision({ reviewId: first, familyId: "family-1", subjectId: "senior-1", decision: "approved" })).toBe(true);
    expect(store.listPendingHumanReviewCases()[0]?.familyShareDecision).toBe("approved");
    store.close();
  });
});

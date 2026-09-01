import { describe, expect, it, vi } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { processCallTranscript } from "../../apps/voice-gateway/src/analysis/post-call-pipeline.js";

const notMentioned = {
  mention_status: "not_mentioned" as const, assessment: "unknown" as const,
  observation: null, confidence: null, evidence: [],
  privacy: { sharing_scope: "record_only" as const, sensitivity: "normal" as const, approval_required: false as const },
};

describe("post-call transcript pipeline", () => {
  it("analyzes and persists only a transcript carrying resolved identity", async () => {
    const store = new AnalysisStore(":memory:");
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    store.registerFamilyMember({ familyId: "family-1", personId: "child-1", role: "child" });
    store.setFamilyTopicConsent({ familyId: "family-1", subjectId: "senior-1", topic: "sleep", granted: true, policyVersion: "family-sharing.v1" });
    const analyzer = vi.fn(async () => ({
      schema_version: "post_call_analysis.v1" as const,
      meal: notMentioned,
      sleep: {
        mention_status: "mentioned" as const, assessment: "no_issue" as const,
        observation: "昨夜はよく眠れた", confidence: 0.9,
        evidence: [{ speaker: "user" as const, text: "よく眠れたよ" }],
        privacy: { sharing_scope: "family_candidate" as const, sensitivity: "normal" as const, approval_required: true as const },
      },
      outing: notMentioned, mood: notMentioned,
    }));

    await processCallTranscript({
      transcript: { callSessionId: "call-1", familyId: "family-1", subjectId: "senior-1", turns: [], text: "ユーザー: よく眠れたよ" },
      store, apiKey: "test-key", model: "test-model", analyzer,
    });

    expect(analyzer).toHaveBeenCalledOnce();
    const [notification] = store.listPendingNotifications("family-1", "child-1", 10);
    expect(notification?.payload).toMatchObject({ overall_status: "normal", sleep_status: "normal" });
    store.close();
  });

  it("rejects a transcript without family and subject identity before analysis", async () => {
    const store = new AnalysisStore(":memory:");
    const analyzer = vi.fn();
    await expect(processCallTranscript({
      transcript: { callSessionId: "call-1", turns: [], text: "text" },
      store, apiKey: "test-key", model: "test-model", analyzer,
    })).rejects.toThrow("identity is missing");
    expect(analyzer).not.toHaveBeenCalled();
    store.close();
  });
});

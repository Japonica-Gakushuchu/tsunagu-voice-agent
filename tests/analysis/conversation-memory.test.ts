import { describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";

const notMentioned = {
  mention_status: "not_mentioned" as const, assessment: "unknown" as const,
  observation: null, confidence: null, evidence: [],
  privacy: { sharing_scope: "record_only" as const, sensitivity: "normal" as const, approval_required: false as const },
};

describe("conversation memory", () => {
  it("stores only safe candidates and supports correction, deletion, and bounded context", () => {
    const store = new AnalysisStore(":memory:");
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    store.saveStructured({
      callId: "call-1", familyId: "family-1", subjectId: "senior-1", transcript: "synthetic",
      analysis: {
        schema_version: "post_call_analysis.v1", meal: notMentioned, sleep: notMentioned, outing: notMentioned, mood: notMentioned,
        conversation_memories: [
          { category: "interests_hobbies", summary: "園芸でトマトを育てている", sensitivity: "normal", memory_scope: "conversation_memory", evidence: [{ speaker: "user", text: "トマトを育てている" }] },
          { category: "other", summary: "暗証番号は1234", sensitivity: "sensitive", memory_scope: "do_not_store", evidence: [{ speaker: "user", text: "暗証番号は1234" }] },
        ],
      },
    });
    const [memory] = store.listConversationMemories("family-1", "senior-1", 5);
    expect(memory?.summary).toBe("園芸でトマトを育てている");
    expect(store.buildNextCallContext("family-1", "senior-1", 1)).not.toContain("暗証番号");
    const corrected = store.correctConversationMemory({ familyId: "family-1", subjectId: "senior-1", memoryId: memory!.id, summary: "園芸でキュウリを育てている" });
    expect(store.listConversationMemories("family-1", "senior-1")[0]?.summary).toBe("園芸でキュウリを育てている");
    expect(store.deleteConversationMemory("family-1", "senior-1", corrected.id)).toBe(true);
    expect(store.listConversationMemories("family-1", "senior-1")).toHaveLength(0);
    store.close();
  });
});

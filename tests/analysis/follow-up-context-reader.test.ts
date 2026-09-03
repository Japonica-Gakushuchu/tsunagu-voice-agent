import { describe, expect, it, vi } from "vitest";

import type { AnalysisStorePort } from "../../apps/voice-gateway/src/analysis/analysis-store-port.js";
import {
  AnalysisFollowUpReader,
  MAX_CONVERSATION_FOLLOW_UP_TOPICS,
} from "../../apps/voice-gateway/src/analysis/follow-up-context-reader.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";

const subject = {
  family_id: "00000000-0000-4000-8000-000000000001",
  person_id: "00000000-0000-4000-8000-000000000002",
};

describe("AnalysisFollowUpReader", () => {
  it("loads the same subject and orders topics high to low", async () => {
    const analysis = createAnalysisFixture();
    analysis.nextCallTopics = [
      { topic: "low", reason: "later", followUpPriority: "low", required: false },
      { topic: "high optional", reason: "soon", followUpPriority: "high", required: false },
      { topic: "medium", reason: "next", followUpPriority: "medium", required: false },
      { topic: "high required", reason: "first", followUpPriority: "high", required: true },
    ];
    const findLatest = vi.fn(async () => ({
      callId: "call-1",
      transcript: "restricted",
      analysis,
      analyzedAt: analysis.analysisMetadata.analyzedAt,
    }));
    const store = { findLatest } as unknown as AnalysisStorePort;

    const result = await new AnalysisFollowUpReader(store).fetchForSubject(subject);

    expect(findLatest).toHaveBeenCalledWith(subject.family_id, subject.person_id);
    expect(result.map((item) => item.topic)).toEqual([
      "high required",
      "high optional",
      "medium",
      "low",
    ]);
    expect(result.every((item) => !("transcript" in item))).toBe(true);
  });

  it("limits prompt context and returns no topics without history", async () => {
    const findLatest = vi.fn(async () => undefined);
    const store = { findLatest } as unknown as AnalysisStorePort;
    const reader = new AnalysisFollowUpReader(store);

    expect(await reader.fetchForSubject(subject)).toEqual([]);
    expect(MAX_CONVERSATION_FOLLOW_UP_TOPICS).toBe(5);
  });
});

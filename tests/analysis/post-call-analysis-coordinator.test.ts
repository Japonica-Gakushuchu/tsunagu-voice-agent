import { describe, expect, it, vi } from "vitest";

import type { ConversationTranscriptReadyV1 } from "../../packages/contracts/src/conversation-transcript-ready-v1.js";
import {
  formatTranscriptForAnalysis,
  PostCallAnalysisCoordinator,
} from "../../apps/voice-gateway/src/analysis/post-call-analysis-coordinator.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";

const event: ConversationTranscriptReadyV1 = {
  event_id: "00000000-0000-4000-8000-000000000201",
  event_type: "conversation.transcript.ready.v1",
  occurred_at: "2026-09-01T06:00:00.000Z",
  data: {
    call_session_id: "00000000-0000-4000-8000-000000000202",
    subject: {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    },
    preset: "A_STANDARD",
    started_at: "2026-09-01T05:59:00.000Z",
    ended_at: "2026-09-01T06:00:00.000Z",
    duration_ms: 60_000,
    completion_reason: "remote_hangup",
    transcript: [
      { sequence: 1, speaker: "assistant", text: "今日はどうでした？", observed_at: "2026-09-01T05:59:01.000Z" },
      { sequence: 2, speaker: "user", text: "お昼を食べたよ", observed_at: "2026-09-01T05:59:03.000Z" },
    ],
    metrics: {
      user_turns: 1,
      assistant_turns: 1,
      average_assistant_response_length_chars: 9,
      response_start_latency: { sample_count: 1, average_ms: 400 },
      interruptions: 0,
    },
  },
};

const config = {
  apiKey: "test-openai-key",
  model: "test-analysis-model",
};

describe("PostCallAnalysisCoordinator", () => {
  it("formats only the role and transcript text for the analysis prompt", () => {
    expect(formatTranscriptForAnalysis(event)).toBe(
      "ai: 今日はどうでした？\nuser: お昼を食べたよ",
    );
  });

  it("analyzes, stores, and publishes one completed transcript", async () => {
    const analysis = createAnalysisFixture(event.occurred_at);
    analysis.dailyState.meal = {
      status: "reported_state",
      summary: "昼食を食べたとの申告がありました",
      evidence: [{ speaker: "user", text: "お昼を食べたよ" }],
      conflictingEvidence: false,
    };
    const registrations: unknown[] = [];
    const saves: unknown[] = [];
    const store = {
      registerFamilyMember: (input: unknown) => registrations.push(input),
      findLatest: () => undefined,
      findHistory: () => [],
      save: (input: unknown) => saves.push(input),
    };
    const sendAnalysis = vi.fn(async () => 1);
    const sendCallResult = vi.fn(async () => undefined);
    const analyze = vi.fn(async () => analysis);
    const coordinator = new PostCallAnalysisCoordinator(config, {
      store,
      publisher: { sendAnalysis, sendCallResult },
      analyze,
    });

    await expect(coordinator.handle(event)).resolves.toEqual({
      status: "normal",
      observationCount: 1,
    });
    expect(registrations).toEqual([{
      familyId: event.data.subject?.family_id,
      personId: event.data.subject?.person_id,
      role: "senior",
    }]);
    expect(analyze).toHaveBeenCalledWith(
      "ai: 今日はどうでした？\nuser: お昼を食べたよ",
      expect.objectContaining({
        apiKey: config.apiKey,
        model: config.model,
        analyzedAt: event.occurred_at,
      }),
    );
    expect(saves).toHaveLength(1);
    expect(sendAnalysis).toHaveBeenCalledWith({
      callSessionId: event.data.call_session_id,
      occurredAt: event.occurred_at,
      analysis,
      subject: event.data.subject,
    });
    expect(sendCallResult).toHaveBeenCalledWith({
      callSessionId: event.data.call_session_id,
      startedAt: event.data.started_at,
      endedAt: event.data.ended_at,
      analysis,
      subject: event.data.subject,
    });
  });

  it("skips transcripts that contain no user speech", async () => {
    const store = {
      registerFamilyMember: () => undefined,
      findLatest: () => undefined,
      findHistory: () => [],
      save: vi.fn(),
    };
    const sendAnalysis = vi.fn(async () => 0);
    const sendCallResult = vi.fn(async () => undefined);
    const analyze = vi.fn(async () => createAnalysisFixture());
    const coordinator = new PostCallAnalysisCoordinator(config, {
      store,
      publisher: { sendAnalysis, sendCallResult },
      analyze,
    });
    const assistantOnly: ConversationTranscriptReadyV1 = {
      ...event,
      data: {
        ...event.data,
        transcript: event.data.transcript.filter((segment) => segment.speaker === "assistant"),
      },
    };

    await expect(coordinator.handle(assistantOnly)).resolves.toEqual({
      status: "skipped",
      observationCount: 0,
    });
    expect(analyze).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
    expect(sendAnalysis).not.toHaveBeenCalled();
    expect(sendCallResult).not.toHaveBeenCalled();
  });
});

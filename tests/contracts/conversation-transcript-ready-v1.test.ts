import { describe, expect, it } from "vitest";

import {
  conversationTranscriptReadyV1Schema,
  createConversationTranscriptReadyV1,
} from "../../packages/contracts/src/conversation-transcript-ready-v1.js";

describe("conversation.transcript.ready.v1", () => {
  it("creates a strict restricted-pipeline event without provider identifiers", () => {
    const event = createConversationTranscriptReadyV1({
      callSessionId: "b2d7d940-4fa8-4fc5-8f3c-84957a14f3d4",
      subject: {
        family_id: "00000000-0000-4000-8000-000000000010",
        person_id: "00000000-0000-4000-8000-000000000011",
      },
      preset: "A_STANDARD",
      startedAt: new Date("2026-08-29T00:00:00.000Z"),
      endedAt: new Date("2026-08-29T00:04:00.000Z"),
      completionReason: "remote_hangup",
      familyContextSnapshot: [{
        id: "00000000-0000-4000-8000-000000000301",
        content: "今週末、孫の水泳大会があります",
      }],
      familyCareSettingsSnapshot: {
        ai: {
          speaking_speed: "slow",
          personality: "good_listener",
          voice_gender: "female",
        },
        privacy: {
          general_health: "family_share",
          daily_life: "ai_only",
          personal_worries: "confirm_before_share",
          family_complaints: "ai_only",
          money: "confirm_before_share",
          important_safety: "family_share",
        },
      },
      transcript: [
        {
          sequence: 1,
          speaker: "user",
          text: "今日はスーパーに行ったよ",
          observed_at: "2026-08-29T00:00:10.000Z",
        },
        {
          sequence: 2,
          speaker: "assistant",
          text: "何かいいものはありました？",
          observed_at: "2026-08-29T00:00:11.000Z",
        },
      ],
      responseStartLatenciesMs: [300, 500],
      interruptions: 1,
      callSequenceNumber: 3,
      initiatedBy: "user",
      conversationEnd: {
        explicitGoodbyeObserved: true,
        endedAfterExplicitGoodbye: true,
        abruptEnding: false,
      },
    });

    expect(conversationTranscriptReadyV1Schema.parse(event)).toEqual(event);
    expect(event.data.metrics).toMatchObject({
      user_turns: 1,
      assistant_turns: 1,
      response_start_latency: { sample_count: 2, average_ms: 400 },
      interruptions: 1,
    });
    expect(event.data.subject?.person_id).toBe(
      "00000000-0000-4000-8000-000000000011",
    );
    expect(event.data.family_context_snapshot).toEqual([{
      context_id: "00000000-0000-4000-8000-000000000301",
      content: "今週末、孫の水泳大会があります",
    }]);
    expect(event.data.family_care_settings_snapshot?.privacy).toMatchObject({
      general_health: "family_share",
      daily_life: "ai_only",
      personal_worries: "confirm_before_share",
    });
    expect(event.data.senior_engagement).toMatchObject({
      initiated_by: "user",
      call_sequence_number: 3,
      intro_policy_version: "family_supported_ai_v1",
      conversation_policy_version: "senior_conversation_v4",
      family_context_available_count: 1,
      explicit_goodbye_observed: true,
      ended_after_explicit_goodbye: true,
    });
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("phone_number");
    expect(serialized).not.toContain("twilio");
    expect(serialized).not.toContain("stream_sid");
    expect(serialized).not.toContain("api_key");
  });
});

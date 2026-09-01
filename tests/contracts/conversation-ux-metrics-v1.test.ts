import { describe, expect, it } from "vitest";

import { createConversationTranscriptReadyV1 } from "../../packages/contracts/src/conversation-transcript-ready-v1.js";
import {
  conversationUxMetricsV1Schema,
  createConversationUxMetricsV1,
} from "../../packages/contracts/src/conversation-ux-metrics-v1.js";

describe("conversation.ux.metrics.v1", () => {
  it("computes response, question, turn, and goal coverage metrics without transcript text", () => {
    const transcriptEvent = createConversationTranscriptReadyV1({
      callSessionId: "b2d7d940-4fa8-4fc5-8f3c-84957a14f3d4",
      subject: {
        family_id: "00000000-0000-4000-8000-000000000010",
        person_id: "00000000-0000-4000-8000-000000000011",
      },
      preset: "A_STANDARD",
      startedAt: new Date("2026-08-29T00:00:00.000Z"),
      endedAt: new Date("2026-08-29T00:04:00.000Z"),
      completionReason: "remote_hangup",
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
          text: "買い物に行ったんですね。何かいいものはありました？",
          observed_at: "2026-08-29T00:00:11.000Z",
        },
        {
          sequence: 3,
          speaker: "assistant",
          text: `${"長".repeat(81)}今日は何を買いましたか？明日はどうしますか？`,
          observed_at: "2026-08-29T00:00:12.000Z",
        },
      ],
      responseStartLatenciesMs: [300],
      interruptions: 0,
    });
    const event = createConversationUxMetricsV1({
      transcriptEvent,
      goalCoverage: {
        meal: false,
        sleep: false,
        outing: true,
        mood: false,
        activity: true,
        health_self_report: false,
        recent_events: true,
      },
    });

    expect(conversationUxMetricsV1Schema.parse(event)).toEqual(event);
    expect(event.data).toMatchObject({
      subject: transcriptEvent.data.subject,
      source_transcript_event_id: transcriptEvent.event_id,
      preset: "A_STANDARD",
      user_turns: 1,
      assistant_turns: 2,
      assistant_response_length: {
        average_chars: 64,
        maximum_chars: 103,
        over_80_chars_turns: 1,
      },
      questions: {
        total_questions: 3,
        average_per_assistant_turn: 1.5,
        maximum_in_one_turn: 2,
        multi_question_turns: 1,
      },
      goal_coverage: {
        meal: false,
        sleep: false,
        outing: true,
        mood: false,
        activity: true,
        health_self_report: false,
        recent_events: true,
      },
      conversation_end: {
        explicit_goodbye_observed: false,
        ended_after_explicit_goodbye: false,
        soft_closing_offered: false,
        continued_after_soft_closing: false,
        abrupt_ending: false,
        closing_attempts: 0,
        closing_retry_count: 0,
        closing_response_length_chars: null,
      },
    });
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("今日はスーパーに行ったよ");
    expect(serialized).not.toContain("phone_number");
    expect(serialized).not.toContain("twilio");
    expect(serialized).not.toContain("api_key");
  });

  it("counts an unmarked question but not an acknowledging そうですか", () => {
    const transcriptEvent = createConversationTranscriptReadyV1({
      callSessionId: "0fa7c18d-95df-4f49-a32f-e592491a3fe7",
      preset: "A_STANDARD",
      startedAt: new Date("2026-08-29T00:00:00.000Z"),
      endedAt: new Date("2026-08-29T00:01:00.000Z"),
      completionReason: "remote_hangup",
      transcript: [
        {
          sequence: 1,
          speaker: "assistant",
          text: "そうですか。何を食べましたか。",
          observed_at: "2026-08-29T00:00:01.000Z",
        },
      ],
      responseStartLatenciesMs: [],
      interruptions: 0,
    });
    const event = createConversationUxMetricsV1({
      transcriptEvent,
      goalCoverage: {
        meal: false,
        sleep: false,
        outing: false,
        mood: false,
        activity: false,
        health_self_report: false,
        recent_events: false,
      },
    });

    expect(event.data.questions).toEqual({
      total_questions: 1,
      average_per_assistant_turn: 1,
      maximum_in_one_turn: 1,
      multi_question_turns: 0,
    });
  });

  it("returns zero response and question metrics when no assistant turn exists", () => {
    const transcriptEvent = createConversationTranscriptReadyV1({
      callSessionId: "017e322e-d060-4641-9088-b7100df8f810",
      preset: "A_STANDARD",
      startedAt: new Date("2026-08-29T00:00:00.000Z"),
      endedAt: new Date("2026-08-29T00:01:00.000Z"),
      completionReason: "remote_hangup",
      transcript: [
        {
          sequence: 1,
          speaker: "user",
          text: "こんにちは",
          observed_at: "2026-08-29T00:00:01.000Z",
        },
      ],
      responseStartLatenciesMs: [],
      interruptions: 0,
    });
    const event = createConversationUxMetricsV1({
      transcriptEvent,
      goalCoverage: {
        meal: false,
        sleep: false,
        outing: false,
        mood: false,
        activity: false,
        health_self_report: false,
        recent_events: false,
      },
    });

    expect(event.data).toMatchObject({
      user_turns: 1,
      assistant_turns: 0,
      assistant_response_length: {
        average_chars: 0,
        maximum_chars: 0,
        over_80_chars_turns: 0,
      },
      questions: {
        total_questions: 0,
        average_per_assistant_turn: 0,
        maximum_in_one_turn: 0,
        multi_question_turns: 0,
      },
    });
  });
});

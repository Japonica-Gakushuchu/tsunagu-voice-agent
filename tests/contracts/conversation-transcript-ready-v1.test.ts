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
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("phone_number");
    expect(serialized).not.toContain("twilio");
    expect(serialized).not.toContain("stream_sid");
    expect(serialized).not.toContain("api_key");
  });
});

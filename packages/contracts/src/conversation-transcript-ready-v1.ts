import { randomUUID } from "node:crypto";

import { z } from "zod";

import { conversationPresetNameSchema } from "../../conversation/src/tsunagu-conversation.js";
import { callCompletedV1Schema } from "./call-completed-v1.js";
import {
  subjectIdentityV1Schema,
  type SubjectIdentityV1,
} from "./subject-identity-v1.js";

const transcriptSegmentSchema = z
  .object({
    sequence: z.number().int().positive(),
    speaker: z.enum(["user", "assistant"]),
    text: z.string().trim().min(1).max(8_000),
    observed_at: z.string().datetime({ offset: true }),
  })
  .strict();

const responseStartLatencySchema = z
  .object({
    sample_count: z.number().int().nonnegative(),
    average_ms: z.number().int().nonnegative().nullable(),
  })
  .strict();

export const conversationTranscriptReadyV1Schema = z
  .object({
    event_id: z.string().uuid(),
    event_type: z.literal("conversation.transcript.ready.v1"),
    occurred_at: z.string().datetime({ offset: true }),
    data: z
      .object({
        call_session_id: z.string().uuid(),
        subject: subjectIdentityV1Schema.optional(),
        preset: conversationPresetNameSchema,
        started_at: z.string().datetime({ offset: true }),
        ended_at: z.string().datetime({ offset: true }),
        duration_ms: z.number().int().nonnegative(),
        completion_reason:
          callCompletedV1Schema.shape.data.shape.disconnect_reason,
        transcript: z.array(transcriptSegmentSchema).max(1_000),
        metrics: z
          .object({
            user_turns: z.number().int().nonnegative(),
            assistant_turns: z.number().int().nonnegative(),
            average_assistant_response_length_chars: z
              .number()
              .int()
              .nonnegative(),
            response_start_latency: responseStartLatencySchema,
            interruptions: z.number().int().nonnegative(),
          })
          .strict(),
      })
      .strict(),
  })
  .strict();

export type ConversationTranscriptReadyV1 = z.infer<
  typeof conversationTranscriptReadyV1Schema
>;

export interface CreateConversationTranscriptReadyV1Input {
  callSessionId: string;
  preset: ConversationTranscriptReadyV1["data"]["preset"];
  startedAt: Date;
  endedAt: Date;
  completionReason: ConversationTranscriptReadyV1["data"]["completion_reason"];
  transcript: ConversationTranscriptReadyV1["data"]["transcript"];
  responseStartLatenciesMs: readonly number[];
  interruptions: number;
  subject?: SubjectIdentityV1;
}

export function createConversationTranscriptReadyV1(
  input: CreateConversationTranscriptReadyV1Input,
): ConversationTranscriptReadyV1 {
  const assistantSegments = input.transcript.filter(
    (segment) => segment.speaker === "assistant",
  );
  const assistantCharacters = assistantSegments.reduce(
    (total, segment) => total + [...segment.text].length,
    0,
  );
  const averageAssistantCharacters =
    assistantSegments.length === 0
      ? 0
      : Math.round(assistantCharacters / assistantSegments.length);
  const averageLatency =
    input.responseStartLatenciesMs.length === 0
      ? null
      : Math.round(
          input.responseStartLatenciesMs.reduce(
            (total, latency) => total + latency,
            0,
          ) / input.responseStartLatenciesMs.length,
        );

  return conversationTranscriptReadyV1Schema.parse({
    event_id: randomUUID(),
    event_type: "conversation.transcript.ready.v1",
    occurred_at: input.endedAt.toISOString(),
    data: {
      call_session_id: input.callSessionId,
      ...(input.subject ? { subject: input.subject } : {}),
      preset: input.preset,
      started_at: input.startedAt.toISOString(),
      ended_at: input.endedAt.toISOString(),
      duration_ms: Math.max(
        0,
        input.endedAt.getTime() - input.startedAt.getTime(),
      ),
      completion_reason: input.completionReason,
      transcript: input.transcript,
      metrics: {
        user_turns: input.transcript.filter(
          (segment) => segment.speaker === "user",
        ).length,
        assistant_turns: assistantSegments.length,
        average_assistant_response_length_chars: averageAssistantCharacters,
        response_start_latency: {
          sample_count: input.responseStartLatenciesMs.length,
          average_ms: averageLatency,
        },
        interruptions: input.interruptions,
      },
    },
  });
}

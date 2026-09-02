import { randomUUID } from "node:crypto";

import { z } from "zod";

import {
  conversationPresetNameSchema,
  MIMORIA_CONVERSATION_POLICY_VERSION,
  MIMORIA_INTRO_POLICY_VERSION,
} from "../../conversation/src/tsunagu-conversation.js";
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

const familyContextSnapshotItemSchema = z
  .object({
    context_id: z.string().uuid(),
    content: z.string().trim().min(1).max(160),
  })
  .strict();

const familyCareSettingsSnapshotSchema = z.object({
  ai: z.object({
    speaking_speed: z.enum(["slow", "normal", "fast"]),
    personality: z.enum([
      "family_supporter",
      "good_listener",
      "calm_male",
      "friendly_female",
    ]),
    voice_gender: z.enum(["female", "male"]),
  }).strict(),
  privacy: z.object({
    general_health: z.enum(["family_share", "ai_only", "confirm_before_share"]),
    daily_life: z.enum(["family_share", "ai_only", "confirm_before_share"]),
    personal_worries: z.enum(["family_share", "ai_only", "confirm_before_share"]),
    family_complaints: z.enum(["family_share", "ai_only", "confirm_before_share"]),
    money: z.enum(["family_share", "ai_only", "confirm_before_share"]),
    important_safety: z.enum(["family_share", "ai_only", "confirm_before_share"]),
  }).strict(),
}).strict();

const seniorEngagementCallMetadataSchema = z.object({
  initiated_by: z.enum(["mimoria", "user"]),
  call_sequence_number: z.number().int().positive(),
  intro_policy_version: z.string().trim().min(1).max(64),
  conversation_policy_version: z.string().trim().min(1).max(64),
  family_context_available_count: z.number().int().nonnegative().max(5),
  repeat_request_count: z.number().int().nonnegative(),
  explicit_goodbye_observed: z.boolean(),
  ended_after_explicit_goodbye: z.boolean(),
  abrupt_ending: z.boolean(),
}).strict();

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
        family_context_snapshot: z
          .array(familyContextSnapshotItemSchema)
          .max(5)
          .optional(),
        family_care_settings_snapshot: familyCareSettingsSnapshotSchema.optional(),
        senior_engagement: seniorEngagementCallMetadataSchema,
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
  familyContextSnapshot?: ReadonlyArray<{
    id: string;
    content: string;
  }>;
  familyCareSettingsSnapshot?: z.input<typeof familyCareSettingsSnapshotSchema>;
  initiatedBy?: "mimoria" | "user";
  callSequenceNumber?: number;
  introPolicyVersion?: string;
  conversationPolicyVersion?: string;
  conversationEnd?: {
    explicitGoodbyeObserved: boolean;
    endedAfterExplicitGoodbye: boolean;
    abruptEnding: boolean;
  };
}

export function countRepeatRequests(
  transcript: ConversationTranscriptReadyV1["data"]["transcript"],
): number {
  const pattern = /(?:もう一回|もう一度|なんて言った|何て言った|何と言った|聞こえなかった|聞き取れなかった|繰り返して)/u;
  return transcript.filter(
    (segment) => segment.speaker === "user" && pattern.test(segment.text),
  ).length;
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
      family_context_snapshot: (input.familyContextSnapshot ?? []).map(
        (item) => ({ context_id: item.id, content: item.content }),
      ),
      ...(input.familyCareSettingsSnapshot
        ? {
            family_care_settings_snapshot: {
              ai: input.familyCareSettingsSnapshot.ai,
              privacy: input.familyCareSettingsSnapshot.privacy,
            },
          }
        : {}),
      senior_engagement: {
        initiated_by: input.initiatedBy ?? "user",
        call_sequence_number: input.callSequenceNumber ?? 1,
        intro_policy_version:
          input.introPolicyVersion ?? MIMORIA_INTRO_POLICY_VERSION,
        conversation_policy_version:
          input.conversationPolicyVersion ?? MIMORIA_CONVERSATION_POLICY_VERSION,
        family_context_available_count:
          (input.familyContextSnapshot ?? []).length,
        repeat_request_count: countRepeatRequests(input.transcript),
        explicit_goodbye_observed:
          input.conversationEnd?.explicitGoodbyeObserved ?? false,
        ended_after_explicit_goodbye:
          input.conversationEnd?.endedAfterExplicitGoodbye ?? false,
        abrupt_ending: input.conversationEnd?.abruptEnding ?? false,
      },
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

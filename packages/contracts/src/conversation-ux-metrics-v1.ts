import { randomUUID } from "node:crypto";

import { z } from "zod";

import {
  conversationGoalCoverageSchema,
  type ConversationGoalCoverage,
} from "../../conversation/src/conversation-goals.js";
import { conversationPresetNameSchema } from "../../conversation/src/tsunagu-conversation.js";
import {
  conversationTranscriptReadyV1Schema,
  type ConversationTranscriptReadyV1,
} from "./conversation-transcript-ready-v1.js";
import { subjectIdentityV1Schema } from "./subject-identity-v1.js";

const responseLengthMetricsSchema = z
  .object({
    average_chars: z.number().int().nonnegative(),
    maximum_chars: z.number().int().nonnegative(),
    over_80_chars_turns: z.number().int().nonnegative(),
  })
  .strict();

const questionMetricsSchema = z
  .object({
    total_questions: z.number().int().nonnegative(),
    average_per_assistant_turn: z.number().nonnegative(),
    maximum_in_one_turn: z.number().int().nonnegative(),
    multi_question_turns: z.number().int().nonnegative(),
  })
  .strict();

const conversationEndMetricsSchema = z
  .object({
    explicit_goodbye_observed: z.boolean(),
    ended_after_explicit_goodbye: z.boolean(),
    soft_closing_offered: z.boolean(),
    continued_after_soft_closing: z.boolean(),
    abrupt_ending: z.boolean(),
    closing_attempts: z.number().int().nonnegative(),
    closing_retry_count: z.number().int().nonnegative(),
    closing_response_length_chars: z.number().int().nonnegative().nullable(),
  })
  .strict();

export const conversationUxMetricsV1Schema = z
  .object({
    event_id: z.string().uuid(),
    event_type: z.literal("conversation.ux.metrics.v1"),
    occurred_at: z.string().datetime({ offset: true }),
    data: z
      .object({
        call_session_id: z.string().uuid(),
        subject: subjectIdentityV1Schema.optional(),
        source_transcript_event_id: z.string().uuid(),
        preset: conversationPresetNameSchema,
        user_turns: z.number().int().nonnegative(),
        assistant_turns: z.number().int().nonnegative(),
        assistant_response_length: responseLengthMetricsSchema,
        questions: questionMetricsSchema,
        goal_coverage: conversationGoalCoverageSchema,
        conversation_end: conversationEndMetricsSchema.optional(),
        family_care_settings_snapshot:
          conversationTranscriptReadyV1Schema.shape.data.shape.family_care_settings_snapshot,
      })
      .strict(),
  })
  .strict();

export type ConversationUxMetricsV1 = z.infer<
  typeof conversationUxMetricsV1Schema
>;

export interface CreateConversationUxMetricsV1Input {
  transcriptEvent: ConversationTranscriptReadyV1;
  goalCoverage: ConversationGoalCoverage;
  conversationEnd?: z.input<typeof conversationEndMetricsSchema>;
}

function countQuestions(text: string): number {
  const explicitQuestionMarks = [...text.matchAll(/[？?]/g)].length;
  const withoutMarkedQuestions = text.replace(/[^。！？!?]*[？?]/g, "");
  const unmarkedQuestionEndings = withoutMarkedQuestions
    .split(/[。！!\n]+/)
    .map((sentence) => sentence.trim())
    .filter(
      (sentence) =>
        sentence !== "そうですか" &&
        /(?:です|ます|でした|ました|でしょう|だろう)?か(?:ね|な)?$/.test(
          sentence,
        ),
    ).length;
  return explicitQuestionMarks + unmarkedQuestionEndings;
}

export function createConversationUxMetricsV1(
  input: CreateConversationUxMetricsV1Input,
): ConversationUxMetricsV1 {
  const transcriptEvent = input.transcriptEvent;
  const assistantTurns = transcriptEvent.data.transcript.filter(
    (segment) => segment.speaker === "assistant",
  );
  const responseLengths = assistantTurns.map(
    (segment) => [...segment.text].length,
  );
  const questionsPerTurn = assistantTurns.map((segment) =>
    countQuestions(segment.text),
  );
  const totalQuestions = questionsPerTurn.reduce(
    (total, questions) => total + questions,
    0,
  );

  return conversationUxMetricsV1Schema.parse({
    event_id: randomUUID(),
    event_type: "conversation.ux.metrics.v1",
    occurred_at: transcriptEvent.occurred_at,
    data: {
      call_session_id: transcriptEvent.data.call_session_id,
      ...(transcriptEvent.data.subject
        ? { subject: transcriptEvent.data.subject }
        : {}),
      source_transcript_event_id: transcriptEvent.event_id,
      preset: transcriptEvent.data.preset,
      user_turns: transcriptEvent.data.metrics.user_turns,
      assistant_turns: transcriptEvent.data.metrics.assistant_turns,
      assistant_response_length: {
        average_chars:
          transcriptEvent.data.metrics.average_assistant_response_length_chars,
        maximum_chars: Math.max(0, ...responseLengths),
        over_80_chars_turns: responseLengths.filter((length) => length > 80)
          .length,
      },
      questions: {
        total_questions: totalQuestions,
        average_per_assistant_turn:
          assistantTurns.length === 0
            ? 0
            : Math.round((totalQuestions / assistantTurns.length) * 100) / 100,
        maximum_in_one_turn: Math.max(0, ...questionsPerTurn),
        multi_question_turns: questionsPerTurn.filter(
          (questions) => questions > 1,
        ).length,
      },
      goal_coverage: input.goalCoverage,
      conversation_end: input.conversationEnd ?? {
        explicit_goodbye_observed: false,
        ended_after_explicit_goodbye: false,
        soft_closing_offered: false,
        continued_after_soft_closing: false,
        abrupt_ending: false,
        closing_attempts: 0,
        closing_retry_count: 0,
        closing_response_length_chars: null,
      },
      ...(transcriptEvent.data.family_care_settings_snapshot
        ? {
            family_care_settings_snapshot:
              transcriptEvent.data.family_care_settings_snapshot,
          }
        : {}),
    },
  });
}

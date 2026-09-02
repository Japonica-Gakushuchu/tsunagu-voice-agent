import { z } from "zod";

/**
 * Transcript上の根拠.
 * AIの生成文だけでなく,必ず本人の実発言へ戻れるようにする.
 */
export const transcriptEvidenceSchema = z.object({
  speaker: z.enum(["user", "ai"]),
  text: z.string().min(1),
  turnId: z.string().min(1).optional(),
});

export type TranscriptEvidence = z.infer<typeof transcriptEvidenceSchema>;

/**
 * 「話題に出なかった」と「問題がない」を混同しない.
 *
 * reported_state:
 *   具体的な状態は話されたが,普段との変化までは確認できない.
 * reported_no_issue:
 *   本人が明示的に問題ない旨を話した.
 * reported_change:
 *   本人の発言や比較データから変化が確認された.
 * unknown:
 *   会話から判断できない.
 */
export const observationStatusSchema = z.enum([
  "reported_state",
  "reported_no_issue",
  "reported_change",
  "unknown",
]);

export const observationSchema = z
  .object({
    status: observationStatusSchema,
    summary: z.string().min(1).nullable(),
    evidence: z.array(transcriptEvidenceSchema),
    conflictingEvidence: z.boolean().default(false),
  })
  .superRefine((value, context) => {
    if (value.status === "unknown") {
      if (value.summary !== null) {
        context.addIssue({
          code: "custom",
          path: ["summary"],
          message: "summary must be null when status is unknown",
        });
      }

      if (value.evidence.length !== 0) {
        context.addIssue({
          code: "custom",
          path: ["evidence"],
          message: "evidence must be empty when status is unknown",
        });
      }

      if (value.conflictingEvidence) {
        context.addIssue({
          code: "custom",
          path: ["conflictingEvidence"],
          message: "conflictingEvidence must be false when status is unknown",
        });
      }

      return;
    }

    if (value.summary === null) {
      context.addIssue({
        code: "custom",
        path: ["summary"],
        message: "summary is required when status is known",
      });
    }

    if (value.evidence.length === 0) {
      context.addIssue({
        code: "custom",
        path: ["evidence"],
        message: "at least one evidence item is required when status is known",
      });
    }
  });

export type Observation = z.infer<typeof observationSchema>;

/**
 * 医療従事者ヒアリングで継続確認が重要とされた生活情報.
 */
export const dailyStateSchema = z.object({
  meal: observationSchema,
  hydration: observationSchema,
  swallowing: observationSchema,
  sleep: observationSchema,
  daytimeSleepiness: observationSchema,
  dayNightReversal: observationSchema,
  outing: observationSchema,
  activity: observationSchema,
  medication: observationSchema,
  urination: observationSchema,
  bowelMovement: observationSchema,
  mood: observationSchema,
  physicalCondition: observationSchema,
  schedule: observationSchema,
});

export type DailyState = z.infer<typeof dailyStateSchema>;

/**
 * 食欲（食べたい感覚）と食事量（実際に食べた量）を混同しないため,
 * 食事の総合項目とは別に保持する.
 */
export const mealDetailsSchema = z.object({
  appetite: observationSchema,
  amount: observationSchema,
});

export type MealDetails = z.infer<typeof mealDetailsSchema>;

/**
 * 本人が明示的に話した数値だけを保存する.
 * AIが「半分くらいだろう」等と推測して作らない.
 */
export const reportedMeasurementSchema = z.object({
  metric: z.enum([
    "meal_fraction_of_usual",
    "fluid_intake_ml",
    "sleep_hours",
    "night_awakenings",
    "outing_count",
    "bowel_movement_count",
    "urination_count",
    "other",
  ]),
  value: z.number(),
  unit: z.enum([
    "ratio",
    "percent",
    "ml",
    "hours",
    "times",
    "other",
  ]),
  description: z.string().min(1),
  evidence: z.array(transcriptEvidenceSchema).min(1),
});

export type ReportedMeasurement = z.infer<typeof reportedMeasurementSchema>;

/**
 * 会話内容そのものから観察する特徴.
 * 病名や認知機能の診断には変換しない.
 */
export const conversationFeatureSchema = z.object({
  status: z.enum(["observed", "not_observed", "unknown"]),
  observation: z.string().min(1).nullable(),
  count: z.number().int().nonnegative().nullable(),
  evidence: z.array(transcriptEvidenceSchema),
  source: z.enum(["transcript", "timing", "history"]),
});

export type ConversationFeature = z.infer<typeof conversationFeatureSchema>;

export const conversationFeaturesSchema = z.object({
  responseDelay: conversationFeatureSchema,
  speechAmount: conversationFeatureSchema,
  repetition: conversationFeatureSchema,
  conversationAlignment: conversationFeatureSchema,
  dateOrientation: conversationFeatureSchema,
  recentEventRecall: conversationFeatureSchema,
});

export type ConversationFeatures = z.infer<
  typeof conversationFeaturesSchema
>;

/**
 * 音声解析は補助情報.
 * TranscriptだけのPoCでは基本unknownとし,
 * 将来audio/timing解析結果を注入する.
 */
export const voiceFeatureSchema = z.object({
  status: z.enum(["observed", "not_observed", "unknown"]),
  observation: z.string().min(1).nullable(),
  evidenceDescription: z.string().min(1).nullable(),
  source: z.enum(["audio", "timing"]),
});

export const voiceFeaturesSchema = z.object({
  volume: voiceFeatureSchema,
  speechRate: voiceFeatureSchema,
  articulation: voiceFeatureSchema,
});

export type VoiceFeatures = z.infer<typeof voiceFeaturesSchema>;

/**
 * 「普段より」はBaselineが存在するときだけ使用する.
 * 計算はLLMではなくアプリ側で行う想定.
 */
export const baselineMetricSchema = z.enum([
  "meal_amount",
  "hydration_amount",
  "sleep",
  "outing_frequency",
  "activity_amount",
  "response_delay",
  "speech_amount",
  "repetition",
  "conversation_alignment",
  "voice_volume",
  "speech_rate",
  "articulation",
  "other",
]);

export const baselineChangeSchema = z.object({
  metric: baselineMetricSchema,
  direction: z.enum(["increased", "decreased", "changed"]),
  trend: z
    .enum(["improved", "worsened", "unchanged", "mixed", "unclear"])
    .default("unclear"),
  baselineDescription: z.string().min(1),
  currentDescription: z.string().min(1),
  observation: z.string().min(1),
  source: z.enum(["transcript", "timing", "audio", "history"]),
});

export type BaselineChange = z.infer<typeof baselineChangeSchema>;

/**
 * Safety Flagは「医学的緊急度の判定」ではない.
 * 人が確認すべき発言・観察事実があったことだけを表す.
 */
export const safetyFlagSchema = z.object({
  category: z.enum([
    "fall_or_injury",
    "medication_problem",
    "chest_pain_or_breathing_complaint",
    "sudden_motor_complaint",
    "unable_to_hold_conversation",
    "slurred_speech_observed",
    "severe_physical_complaint",
    "confusion_or_disorientation",
    "explicit_help_request",
    "self_harm_or_suicide",
    "other",
  ]),
  observation: z.string().min(1),
  evidence: z.array(transcriptEvidenceSchema).min(1),
  requiresHumanReview: z.literal(true),
});

export type SafetyFlag = z.infer<typeof safetyFlagSchema>;

/**
 * 家族へ自動共有するのではなく,本人または家族の承認対象となる候補.
 */
export const shareCandidateSchema = z.object({
  category: z.enum([
    "meal",
    "hydration",
    "swallowing",
    "sleep",
    "outing",
    "activity",
    "medication",
    "urination",
    "bowel_movement",
    "mood",
    "physical_condition",
    "conversation_change",
    "voice_change",
    "baseline_change",
    "safety_review",
    "other",
  ]),
  observation: z.string().min(1),
  reason: z.string().min(1),
  evidence: z.array(transcriptEvidenceSchema).min(1),
  approvalRequired: z.literal(true),
});

export type ShareCandidate = z.infer<typeof shareCandidateSchema>;

export const nextCallTopicSchema = z.object({
  topic: z.string().min(1),
  reason: z.string().min(1),
  followUpPriority: z.enum(["low", "medium", "high"]),
  required: z.boolean().default(false),
});

export type NextCallTopic = z.infer<typeof nextCallTopicSchema>;

export const previousFollowUpSchema = z
  .object({
    topic: z.string().min(1),
    status: z.enum(["answered", "partially_answered", "unanswered"]),
    answerSummary: z.string().min(1).nullable(),
    evidence: z.array(transcriptEvidenceSchema),
  })
  .superRefine((value, context) => {
    if (value.status === "unanswered") {
      if (value.answerSummary !== null || value.evidence.length > 0) {
        context.addIssue({
          code: "custom",
          message: "unanswered follow-up must not contain an answer or evidence",
        });
      }
      return;
    }

    if (value.answerSummary === null || value.evidence.length === 0) {
      context.addIssue({
        code: "custom",
        message: "answered follow-up requires an answer and evidence",
      });
    }
  });

export type PreviousFollowUp = z.infer<typeof previousFollowUpSchema>;

export const conversationNoteSchema = z
  .object({
    category: z.enum([
      "interests_hobbies", "family_relationships", "life_events",
      "preferences", "plans_wishes", "assets_inheritance", "concerns", "other",
    ]),
    summary: z.string().min(1),
    sensitivity: z.enum(["normal", "sensitive"]),
    sharingScope: z.enum(["record_only", "family_candidate"]),
    evidence: z.array(transcriptEvidenceSchema).min(1),
    approvalRequired: z.boolean(),
  })
  .superRefine((value, context) => {
    if (value.sharingScope === "family_candidate" && value.category !== "interests_hobbies") {
      context.addIssue({
        code: "custom",
        path: ["sharingScope"],
        message: "only interests and hobbies may become family candidates",
      });
    }
    if (value.approvalRequired !== (value.sharingScope === "family_candidate")) {
      context.addIssue({
        code: "custom",
        path: ["approvalRequired"],
        message: "approval must match sharing scope",
      });
    }
  });

export const baselineInfoSchema = z.object({
  status: z.enum(["available", "insufficient_history"]),
  historyCount: z.number().int().nonnegative(),
  minimumSamples: z.number().int().positive(),
  windowSize: z.number().int().positive(),
  maxAgeDays: z.number().int().positive(),
});

export const analysisMetadataSchema = z.object({
  analyzedAt: z.string().datetime(),
});

export const aiIdentitySignalsSchema = z.object({
  askedWhoAreYou: z.boolean(),
  askedIfAi: z.boolean(),
  aiIdentityConfusion: z.boolean(),
  aiRejection: z.boolean(),
});

export const engagementSignalsSchema = z.object({
  explicitPositive: z.boolean(),
  explicitNegative: z.boolean(),
  wantsToTalkAgain: z.boolean(),
  wantsLongerConversation: z.boolean(),
  conversationBurden: z.boolean(),
  requestedStopContact: z.boolean(),
});

export type AiIdentitySignals = z.infer<typeof aiIdentitySignalsSchema>;
export type EngagementSignals = z.infer<typeof engagementSignalsSchema>;

/**
 * Transcript解析AIが返すSchema.
 *
 * status:
 * normal          = 目立った変化・確認事項なし.
 * attention       = 家族に共有候補となる観察やBaseline変化あり.
 * review_required = Safety Flagがあり,人による確認が必要.
 *
 * review_requiredは医学的な緊急度を意味しない.
 */
export const transcriptAnalysisSchema = z.object({
  status: z.enum(["normal", "attention", "review_required"]),
  dailyState: dailyStateSchema,
  mealDetails: mealDetailsSchema,
  reportedMeasurements: z.array(reportedMeasurementSchema),
  conversationFeatures: conversationFeaturesSchema,
  voiceFeatures: voiceFeaturesSchema,
  baselineChanges: z.array(baselineChangeSchema),
  safetyFlags: z.array(safetyFlagSchema),
  shareCandidates: z.array(shareCandidateSchema),
  nextCallTopics: z.array(nextCallTopicSchema),
  previousFollowUps: z.array(previousFollowUpSchema),
  conversationNotes: z.array(conversationNoteSchema).default([]),
  aiIdentitySignals: aiIdentitySignalsSchema.default({
    askedWhoAreYou: false,
    askedIfAi: false,
    aiIdentityConfusion: false,
    aiRejection: false,
  }),
  engagementSignals: engagementSignalsSchema.default({
    explicitPositive: false,
    explicitNegative: false,
    wantsToTalkAgain: false,
    wantsLongerConversation: false,
    conversationBurden: false,
    requestedStopContact: false,
  }),
  baselineInfo: baselineInfoSchema.default({
    status: "insufficient_history",
    historyCount: 0,
    minimumSamples: 3,
    windowSize: 30,
    maxAgeDays: 30,
  }),
  analysisMetadata: analysisMetadataSchema.default({
    analyzedAt: "1970-01-01T00:00:00.000Z",
  }),
});

export type TranscriptAnalysis = z.infer<typeof transcriptAnalysisSchema>;

/**
 * 電話に出たか等はTranscriptから推測せず,電話システム側から与える.
 */
export const callMetadataSchema = z.object({
  answered: z.boolean(),
  conversationCompleted: z.boolean(),
  startedAt: z.string().datetime().optional(),
  endedAt: z.string().datetime().optional(),
  endReason: z
    .enum([
      "completed",
      "no_answer",
      "caller_hangup",
      "system_timeout",
      "technical_error",
      "unknown",
    ])
    .optional(),
});

export type CallMetadata = z.infer<typeof callMetadataSchema>;

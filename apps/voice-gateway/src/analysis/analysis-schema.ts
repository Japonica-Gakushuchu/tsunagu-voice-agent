import { z } from "zod";

/**
 * Transcript上の根拠を残すための最小単位.
 * turnIdは,今後Realtime APIのTranscriptイベントと紐づけるための任意項目.
 */
export const transcriptEvidenceSchema = z.object({
  speaker: z.enum(["user", "ai"]),
  text: z.string().min(1),
  turnId: z.string().min(1).optional(),
});

export type TranscriptEvidence = z.infer<typeof transcriptEvidenceSchema>;

/**
 * 「話題に出なかった」ことを「問題なし」と誤認しないためにunknownを必須で持つ.
 * reported_no_issue: 本人が明示的に問題ない旨を話した.
 * reported_change: 本人の発言から普段と異なる状態・気になる変化が観察された.
 */
export const dailyObservationStatusSchema = z.enum([
  "reported_no_issue",
  "reported_change",
  "unknown",
]);

export const dailyObservationSchema = z
  .object({
    status: dailyObservationStatusSchema,
    summary: z.string().min(1).nullable(),
    evidence: z.array(transcriptEvidenceSchema),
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

export type DailyObservation = z.infer<typeof dailyObservationSchema>;

export const dailyStateSchema = z.object({
  meal: dailyObservationSchema,
  hydration: dailyObservationSchema,
  sleep: dailyObservationSchema,
  outing: dailyObservationSchema,
  activity: dailyObservationSchema,
  medication: dailyObservationSchema,
  mood: dailyObservationSchema,
  physicalCondition: dailyObservationSchema,
});

/**
 * Baseline比較は「診断」ではなく,本人自身の過去との変化だけを表す.
 * 数値計算自体はLLMではなくアプリ側で行い,ここには比較結果を格納する想定.
 */
export const baselineMetricSchema = z.enum([
  "response_delay",
  "speech_amount",
  "repetition",
  "conversation_alignment",
  "outing_frequency",
  "activity_frequency",
  "other",
]);

export const baselineChangeSchema = z.object({
  metric: baselineMetricSchema,
  direction: z.enum(["increased", "decreased", "changed"]),
  baselineDescription: z.string().min(1),
  currentDescription: z.string().min(1),
  observation: z.string().min(1),
  source: z.enum(["transcript", "timing", "audio", "history"]),
});

export type BaselineChange = z.infer<typeof baselineChangeSchema>;

/**
 * Safety flagは緊急度や病名を決定しない.
 * 「人が確認すべき発言・観察事実があった」ことだけを記録する.
 */
export const safetyFlagSchema = z.object({
  category: z.enum([
    "fall_or_injury",
    "medication_problem",
    "severe_physical_complaint",
    "confusion_or_disorientation",
    "self_harm_or_suicide",
    "explicit_help_request",
    "other",
  ]),
  observation: z.string().min(1),
  evidence: z.array(transcriptEvidenceSchema).min(1),
  requiresHumanReview: z.literal(true),
});

export type SafetyFlag = z.infer<typeof safetyFlagSchema>;

export const familyShareableObservationSchema = z.object({
  category: z.enum([
    "meal",
    "hydration",
    "sleep",
    "outing",
    "activity",
    "medication",
    "mood",
    "physical_condition",
    "baseline_change",
    "safety_review",
    "other",
  ]),
  observation: z.string().min(1),
  evidence: z.array(transcriptEvidenceSchema).min(1),
});

export const nextCallTopicSchema = z.object({
  topic: z.string().min(1),
  reason: z.string().min(1),
  followUpPriority: z.enum(["low", "medium", "high"]),
});

/**
 * 解析AIが最終的に返すトップレベルSchema.
 * review_requiredは医学的な緊急度ではなく,人による確認が必要という意味.
 */
export const transcriptAnalysisSchema = z.object({
  status: z.enum(["normal", "attention", "review_required"]),
  dailyState: dailyStateSchema,
  baselineChanges: z.array(baselineChangeSchema),
  safetyFlags: z.array(safetyFlagSchema),
  familyShareableObservations: z.array(familyShareableObservationSchema),
  nextCallTopics: z.array(nextCallTopicSchema),
});

export type TranscriptAnalysis = z.infer<typeof transcriptAnalysisSchema>;

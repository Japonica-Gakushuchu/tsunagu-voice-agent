import { z } from "zod";

export const analysisEvidenceV1Schema = z.object({
  speaker: z.enum(["user", "ai"]),
  text: z.string().min(1),
  turn_id: z.string().min(1).optional(),
}).strict();

const privacySchema = z.object({
  sharing_scope: z.enum(["record_only", "family_candidate"]),
  sensitivity: z.enum(["normal", "sensitive"]),
  approval_required: z.boolean(),
}).strict();

const notMentionedSchema = z.object({
  mention_status: z.literal("not_mentioned"),
  assessment: z.literal("unknown"),
  observation: z.null(),
  confidence: z.null(),
  evidence: z.array(analysisEvidenceV1Schema).length(0),
  privacy: privacySchema.extend({
    sharing_scope: z.literal("record_only"),
    approval_required: z.literal(false),
  }),
}).strict();

const unclearSchema = z.object({
  mention_status: z.literal("unclear"),
  assessment: z.literal("unknown"),
  observation: z.string().min(1),
  confidence: z.number().min(0).max(1),
  evidence: z.array(analysisEvidenceV1Schema).min(1),
  privacy: privacySchema.extend({
    sharing_scope: z.literal("record_only"),
    approval_required: z.literal(false),
  }),
}).strict();

const mentionedSchema = z.object({
  mention_status: z.literal("mentioned"),
  assessment: z.enum(["no_issue", "attention", "change"]),
  observation: z.string().min(1),
  confidence: z.number().min(0).max(1),
  evidence: z.array(analysisEvidenceV1Schema).min(1),
  privacy: privacySchema,
}).strict().superRefine((value, context) => {
  if (value.privacy.sharing_scope === "family_candidate" && !value.privacy.approval_required) {
    context.addIssue({
      code: "custom",
      path: ["privacy", "approval_required"],
      message: "family candidates require approval",
    });
  }
});

export const structuredObservationV1Schema = z.discriminatedUnion(
  "mention_status",
  [notMentionedSchema, unclearSchema, mentionedSchema],
);

export const postCallAnalysisV1Schema = z.object({
  schema_version: z.literal("post_call_analysis.v1"),
  meal: structuredObservationV1Schema,
  sleep: structuredObservationV1Schema,
  outing: structuredObservationV1Schema,
  mood: structuredObservationV1Schema,
}).strict();

export type StructuredObservationV1 = z.infer<typeof structuredObservationV1Schema>;
export type PostCallAnalysisV1 = z.infer<typeof postCallAnalysisV1Schema>;

export const familyStatusSchema = z.enum(["normal", "attention", "unknown"]);

export const familyProjectionV1Schema = z.object({
  schema_version: z.literal("family_projection.v1"),
  overall_status: z.enum([
    "normal",
    "attention",
    "review_required",
    "insufficient_information",
  ]),
  meal_status: familyStatusSchema,
  sleep_status: familyStatusSchema,
  outing_status: familyStatusSchema,
  mood_status: familyStatusSchema,
  ai_insight: z.string().min(1).max(240).nullable(),
  family_summary: z.string().min(1).max(240).nullable(),
}).strict().superRefine((value, context) => {
  const statuses = [value.meal_status, value.sleep_status, value.outing_status, value.mood_status];
  if (value.overall_status === "normal" && !statuses.includes("normal")) {
    context.addIssue({
      code: "custom",
      path: ["overall_status"],
      message: "normal requires at least one shareable normal status",
    });
  }
  if (value.overall_status === "insufficient_information") {
    if (statuses.some((status) => status !== "unknown")) {
      context.addIssue({ code: "custom", path: ["overall_status"], message: "insufficient information requires all statuses to be unknown" });
    }
    if (value.ai_insight !== null || value.family_summary !== null) {
      context.addIssue({ code: "custom", path: ["family_summary"], message: "no summary may be generated without shareable evidence" });
    }
  }
});

export type FamilyProjectionV1 = z.infer<typeof familyProjectionV1Schema>;

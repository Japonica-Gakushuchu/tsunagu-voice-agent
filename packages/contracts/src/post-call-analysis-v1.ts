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
  // The speaker's explicit refusal always overrides consent and model judgement.
  user_prohibited_sharing: z.boolean().optional(),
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

export const conversationMemoryCandidateV1Schema = z.object({
  category: z.enum(["interests_hobbies", "preferences", "plans_wishes", "life_events", "other"]),
  summary: z.string().min(1).max(200),
  sensitivity: z.enum(["normal", "sensitive"]),
  memory_scope: z.enum(["do_not_store", "conversation_memory"]),
  evidence: z.array(analysisEvidenceV1Schema).min(1).max(3),
}).strict();

const recordOnlySensitivePrivacySchema = privacySchema.extend({
  sharing_scope: z.literal("record_only"),
  sensitivity: z.literal("sensitive"),
  approval_required: z.literal(false),
});

const medicationNotMentioned = {
  mention_status: "not_mentioned" as const, adherence: "unknown" as const, purpose: null,
  observation: null, confidence: null, evidence: [], requires_follow_up: false as const,
  privacy: { sharing_scope: "record_only" as const, sensitivity: "sensitive" as const, approval_required: false as const },
};

export const medicationObservationV1Schema = z.discriminatedUnion("mention_status", [
  z.object({
    mention_status: z.literal("not_mentioned"), adherence: z.literal("unknown"), purpose: z.null(),
    observation: z.null(), confidence: z.null(), evidence: z.array(analysisEvidenceV1Schema).length(0),
    requires_follow_up: z.literal(false), privacy: recordOnlySensitivePrivacySchema,
  }).strict(),
  z.object({
    mention_status: z.literal("unclear"), adherence: z.literal("unknown"), purpose: z.null(),
    observation: z.string().min(1).max(240), confidence: z.number().min(0).max(1),
    evidence: z.array(analysisEvidenceV1Schema).length(0), requires_follow_up: z.boolean(),
    privacy: recordOnlySensitivePrivacySchema,
  }).strict(),
  z.object({
    mention_status: z.literal("mentioned"),
    adherence: z.enum(["taken_as_usual", "missed", "changed", "problem_reported", "unknown"]),
    purpose: z.enum(["blood_pressure", "blood_sugar", "pain", "sleep", "other", "unknown"]).nullable(),
    observation: z.string().min(1).max(240), confidence: z.number().min(0).max(1),
    evidence: z.array(analysisEvidenceV1Schema).length(0), requires_follow_up: z.boolean(),
    privacy: recordOnlySensitivePrivacySchema,
  }).strict(),
]);

const fallNotMentioned = {
  mention_status: "not_mentioned" as const, occurred: null, when: null, body_impact: null,
  current_complaint: null, mobility_after_event: "unknown" as const, urgent_indicators: [],
  observation: null, confidence: null, evidence: [], requires_follow_up: false as const,
  privacy: { sharing_scope: "record_only" as const, sensitivity: "sensitive" as const, approval_required: false as const },
};

export const fallOrInjuryObservationV1Schema = z.discriminatedUnion("mention_status", [
  z.object({
    mention_status: z.literal("not_mentioned"), occurred: z.null(), when: z.null(), body_impact: z.null(),
    current_complaint: z.null(), mobility_after_event: z.literal("unknown"), urgent_indicators: z.array(z.never()).length(0),
    observation: z.null(), confidence: z.null(), evidence: z.array(analysisEvidenceV1Schema).length(0),
    requires_follow_up: z.literal(false), privacy: recordOnlySensitivePrivacySchema,
  }).strict(),
  z.object({
    mention_status: z.literal("unclear"), occurred: z.null(), when: z.string().max(80).nullable(), body_impact: z.string().max(160).nullable(),
    current_complaint: z.string().max(160).nullable(), mobility_after_event: z.literal("unknown"), urgent_indicators: z.array(z.never()).length(0),
    observation: z.string().min(1).max(240), confidence: z.number().min(0).max(1),
    evidence: z.array(analysisEvidenceV1Schema).min(1).max(3), requires_follow_up: z.boolean(), privacy: recordOnlySensitivePrivacySchema,
  }).strict(),
  z.object({
    mention_status: z.literal("mentioned"), occurred: z.boolean(), when: z.string().max(80).nullable(),
    body_impact: z.string().max(160).nullable(), current_complaint: z.string().max(160).nullable(),
    mobility_after_event: z.enum(["able_to_get_up", "unable_to_get_up", "unknown"]),
    urgent_indicators: z.array(z.enum(["unable_to_move", "head_impact", "loss_of_consciousness", "ongoing_bleeding", "severe_pain", "explicit_help_request"])).max(6),
    observation: z.string().min(1).max(240), confidence: z.number().min(0).max(1),
    evidence: z.array(analysisEvidenceV1Schema).min(1).max(3), requires_follow_up: z.boolean(), privacy: recordOnlySensitivePrivacySchema,
  }).strict(),
]);

export const postCallAnalysisV1Schema = z.object({
  schema_version: z.literal("post_call_analysis.v1"),
  meal: structuredObservationV1Schema,
  sleep: structuredObservationV1Schema,
  outing: structuredObservationV1Schema,
  mood: structuredObservationV1Schema,
  medication: medicationObservationV1Schema.default(medicationNotMentioned),
  fall_or_injury: fallOrInjuryObservationV1Schema.default(fallNotMentioned),
  conversation_memories: z.array(conversationMemoryCandidateV1Schema).max(5).default([]),
}).strict();

export type StructuredObservationV1 = z.infer<typeof structuredObservationV1Schema>;
type ParsedPostCallAnalysisV1 = z.infer<typeof postCallAnalysisV1Schema>;
export type PostCallAnalysisV1 = Omit<ParsedPostCallAnalysisV1, "conversation_memories" | "medication" | "fall_or_injury"> & {
  conversation_memories?: ParsedPostCallAnalysisV1["conversation_memories"];
  medication?: ParsedPostCallAnalysisV1["medication"];
  fall_or_injury?: ParsedPostCallAnalysisV1["fall_or_injury"];
};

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

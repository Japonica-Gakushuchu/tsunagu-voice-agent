import type {
  FamilyProjectionV1,
  PostCallAnalysisV1,
  StructuredObservationV1,
} from "../../../../packages/contracts/src/post-call-analysis-v1.js";
import { familyProjectionV1Schema } from "../../../../packages/contracts/src/post-call-analysis-v1.js";
import type { TranscriptAnalysis } from "../analysis/analysis-schema.js";

export type FamilyTopic = "meal" | "sleep" | "outing" | "mood";

function shareable(item: StructuredObservationV1): item is Extract<StructuredObservationV1, { mention_status: "mentioned" }> {
  return item.mention_status === "mentioned" &&
    item.privacy.user_prohibited_sharing !== true &&
    item.privacy.sharing_scope === "family_candidate" &&
    item.privacy.sensitivity === "normal" &&
    item.privacy.approval_required &&
    item.evidence.length > 0 &&
    isSafeFamilyText(item.observation);
}

const explicitNoShare = /(?:家族|息子|娘|子ども|子供|みんな|誰にも)?(?:に(?:は|も)?)?(?:言わ|話さ|伝え|知らせ|共有し)(?:ないで|んといて|ないでね|ないでください)|(?:内緒|秘密)(?:にして|にしといて|でお願い)/u;

export function containsExplicitNoShare(text: string): boolean {
  return explicitNoShare.test(text.normalize("NFKC"));
}

const prohibitedFamilyText = /(?:口座番号|銀行口座|カード番号|暗証番号|パスワード|認証コード|秘密鍵|マイナンバー|認知症|うつ病|癌|がん|診断|病名|に違いない)/i;

export function isSafeFamilyText(text: string): boolean {
  return text.length <= 240 && !prohibitedFamilyText.test(text);
}

export function createFamilyProjection(
  analysis: PostCallAnalysisV1,
  approvedTopics: ReadonlySet<FamilyTopic>,
  sourceTranscript?: string,
): FamilyProjectionV1 {
  const topics: FamilyTopic[] = ["meal", "sleep", "outing", "mood"];
  const conversationProhibitsSharing = sourceTranscript ? containsExplicitNoShare(sourceTranscript) : false;
  const allowed = conversationProhibitsSharing ? [] : topics.filter((topic) => {
    const item = analysis[topic];
    const evidenceProhibitsSharing = item.evidence.some((entry) => entry.speaker === "user" && containsExplicitNoShare(entry.text));
    return approvedTopics.has(topic) && shareable(item) && !evidenceProhibitsSharing;
  });
  if (allowed.length === 0) {
    return familyProjectionV1Schema.parse({
      schema_version: "family_projection.v1",
      overall_status: "insufficient_information",
      meal_status: "unknown", sleep_status: "unknown",
      outing_status: "unknown", mood_status: "unknown",
      ai_insight: null, family_summary: null,
    });
  }

  const status = (topic: FamilyTopic): "normal" | "attention" | "unknown" => {
    if (!allowed.includes(topic)) return "unknown";
    return analysis[topic].assessment === "no_issue" ? "normal" : "attention";
  };
  const observations = allowed.map((topic) => analysis[topic].observation);
  const hasAttention = allowed.some((topic) => analysis[topic].assessment !== "no_issue");
  return familyProjectionV1Schema.parse({
    schema_version: "family_projection.v1",
    overall_status: hasAttention ? "attention" : "normal",
    meal_status: status("meal"), sleep_status: status("sleep"),
    outing_status: status("outing"), mood_status: status("mood"),
    ai_insight: observations.join("。").slice(0, 240),
    family_summary: observations.join("。").slice(0, 240),
  });
}

export function createFamilyProjectionFromTranscriptAnalysis(
  analysis: TranscriptAnalysis,
  approvedTopics: ReadonlySet<FamilyTopic>,
  sourceTranscript?: string,
): FamilyProjectionV1 {
  const topics: FamilyTopic[] = ["meal", "sleep", "outing", "mood"];
  const structured = Object.fromEntries(topics.map((topic) => {
    const source = analysis.dailyState[topic];
    if (source.status === "unknown") {
      return [topic, {
        mention_status: "not_mentioned", assessment: "unknown",
        observation: null, confidence: null, evidence: [],
        privacy: { sharing_scope: "record_only", sensitivity: "normal", approval_required: false },
      }];
    }
    const candidate = analysis.shareCandidates.some((item) => item.category === topic);
    return [topic, {
      mention_status: "mentioned",
      assessment: source.status === "reported_no_issue" ? "no_issue" : source.status === "reported_change" ? "change" : "attention",
      observation: source.summary,
      confidence: 0.5,
      evidence: source.evidence.map((item) => ({ speaker: item.speaker, text: item.text, ...(item.turnId ? { turn_id: item.turnId } : {}) })),
      privacy: {
        sharing_scope: candidate ? "family_candidate" : "record_only",
        sensitivity: "normal",
        approval_required: candidate,
      },
    }];
  }));
  return createFamilyProjection({
    schema_version: "post_call_analysis.v1",
    ...structured,
  } as PostCallAnalysisV1, approvedTopics, sourceTranscript);
}

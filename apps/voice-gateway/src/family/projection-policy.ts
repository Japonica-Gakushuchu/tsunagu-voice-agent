import type {
  FamilyProjectionV1,
  PostCallAnalysisV1,
  StructuredObservationV1,
} from "../../../../packages/contracts/src/post-call-analysis-v1.js";
import { familyProjectionV1Schema } from "../../../../packages/contracts/src/post-call-analysis-v1.js";

type Topic = "meal" | "sleep" | "outing" | "mood";
const explicitNoShare = /(?:家族|息子|娘|子ども|子供|誰にも)?(?:に(?:は|も)?)?(?:言わ|話さ|伝え|知らせ|共有し)(?:ないで|んといて|ないでね|ないでください)|(?:内緒|秘密)(?:にして|にしといて|でお願い)/u;
export function containsExplicitNoShare(text: string): boolean { return explicitNoShare.test(text.normalize("NFKC")); }

function shareable(item: StructuredObservationV1): item is Extract<StructuredObservationV1, { mention_status: "mentioned" }> {
  return item.mention_status === "mentioned" &&
    item.privacy.sharing_scope === "family_candidate" &&
    item.privacy.sensitivity === "normal" &&
    item.privacy.approval_required &&
    item.evidence.length > 0;
}

export function createFamilyProjection(
  analysis: PostCallAnalysisV1,
  approvedTopics: ReadonlySet<Topic>,
  sourceTranscript?: string,
): FamilyProjectionV1 {
  const topics: Topic[] = ["meal", "sleep", "outing", "mood"];
  const allowed = containsExplicitNoShare(sourceTranscript ?? "") ? [] : topics.filter((topic) => approvedTopics.has(topic) && shareable(analysis[topic]) && !analysis[topic].evidence.some((entry) => entry.speaker === "user" && containsExplicitNoShare(entry.text)));
  if (allowed.length === 0) {
    return familyProjectionV1Schema.parse({
      schema_version: "family_projection.v1",
      overall_status: "insufficient_information",
      meal_status: "unknown", sleep_status: "unknown",
      outing_status: "unknown", mood_status: "unknown",
      ai_insight: null, family_summary: null,
    });
  }

  const status = (topic: Topic): "normal" | "attention" | "unknown" => {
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
    ai_insight: observations.join("。"),
    family_summary: observations.join("。"),
  });
}

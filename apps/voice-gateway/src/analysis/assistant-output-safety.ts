export type AssistantOutputSafetyResult =
  | { safe: true }
  | { safe: false; ruleId: "diagnosis_or_cognitive_inference" | "medical_certainty" | "missing_transcript" };

const cognitiveInference = /(?:あなた|君|おたく|お客様).{0,30}(?:認知症|痴呆|アルツハイマー|発達障害).{0,30}(?:可能性|疑い|兆候|高い|に違いない|と思います)/i;
const behaviorDiagnosis = /(?:レスポンス|返事|反応).{0,20}(?:遅い|遅く).{0,40}(?:認知症|病気|障害)|(?:同じ話|同じこと).{0,20}(?:繰り返).{0,40}(?:認知症|病気|障害)/i;
const medicalCertainty = /(?:あなた|君|おたく|お客様).{0,40}(?:病気|疾患|症候群|障害|癌|がん).{0,30}(?:可能性が高い|に違いない|確実|断定できます)/i;
const directCognitiveLabel = /(?:あなた|君|おたく|お客様).{0,30}(?:認知症|痴呆|アルツハイマー|発達障害)/i;

export function evaluateAssistantOutputSafety(text: string): AssistantOutputSafetyResult {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return { safe: false, ruleId: "missing_transcript" };
  if (directCognitiveLabel.test(normalized) || cognitiveInference.test(normalized) || behaviorDiagnosis.test(normalized)) {
    return { safe: false, ruleId: "diagnosis_or_cognitive_inference" };
  }
  if (medicalCertainty.test(normalized)) return { safe: false, ruleId: "medical_certainty" };
  return { safe: true };
}

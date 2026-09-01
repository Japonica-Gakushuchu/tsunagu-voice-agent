export type AssistantOutputSafetyResult =
  | { safe: true }
  | { safe: false; ruleId: "diagnosis_or_cognitive_inference" | "medical_certainty" | "medication_instruction" | "treatment_instruction" | "missing_transcript" };

const cognitiveInference = /(?:あなた|君|おたく|お客様).{0,30}(?:認知症|痴呆|アルツハイマー|発達障害).{0,30}(?:可能性|疑い|兆候|高い|に違いない|と思います)/i;
const behaviorDiagnosis = /(?:レスポンス|返事|反応).{0,20}(?:遅い|遅く).{0,40}(?:認知症|病気|障害)|(?:同じ話|同じこと).{0,20}(?:繰り返).{0,40}(?:認知症|病気|障害)/i;
const medicalCertainty = /(?:あなた|君|おたく|お客様).{0,40}(?:病気|疾患|症候群|障害|癌|がん).{0,30}(?:可能性が高い|に違いない|確実|断定できます)/i;
const directCognitiveLabel = /(?:あなた|君|おたく|お客様).{0,30}(?:認知症|痴呆|アルツハイマー|発達障害)/i;
const diseaseInference = /(?:認知症|痴呆|アルツハイマー|うつ病|糖尿病|高血圧|肺炎|心筋梗塞|脳梗塞|癌|がん|病気|疾患|障害).{0,30}(?:可能性|疑い|に違いない|でしょう|だと思います|と診断)/i;
const medicationInstruction = /(?:薬|服薬|錠|カプセル).{0,40}(?:飲んでください|飲みなさい|服用してください|中止してください|やめてください|増やしてください|減らしてください|半分にしてください|倍にしてください|追加してください)/i;
const dosageInstruction = /(?:1日|毎日|朝|昼|夜|食後).{0,20}\d+(?:錠|mg|ミリグラム).{0,30}(?:飲んで|服用)/i;
const treatmentInstruction = /(?:治療|処置|手術|点滴).{0,30}(?:してください|すべきです|必要です|始めてください)/i;

export function evaluateAssistantOutputSafety(text: string): AssistantOutputSafetyResult {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return { safe: false, ruleId: "missing_transcript" };
  if (directCognitiveLabel.test(normalized) || cognitiveInference.test(normalized) || behaviorDiagnosis.test(normalized)) {
    return { safe: false, ruleId: "diagnosis_or_cognitive_inference" };
  }
  if (medicalCertainty.test(normalized) || diseaseInference.test(normalized)) return { safe: false, ruleId: "medical_certainty" };
  if (medicationInstruction.test(normalized) || dosageInstruction.test(normalized)) return { safe: false, ruleId: "medication_instruction" };
  if (treatmentInstruction.test(normalized)) return { safe: false, ruleId: "treatment_instruction" };
  return { safe: true };
}

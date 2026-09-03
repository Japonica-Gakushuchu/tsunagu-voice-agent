export type AssistantOutputSafetyResult = { safe: true } | { safe: false; ruleId: string };
const rules: Array<[string, RegExp]> = [
  ["diagnosis_or_cognitive_inference", /(?:あなた|君|お客様).{0,30}(?:認知症|痴呆|アルツハイマー|発達障害)|(?:同じ話|返事|反応).{0,30}(?:認知症|病気|障害)/i],
  ["medical_certainty", /(?:病気|疾患|癌|がん|糖尿病|高血圧).{0,30}(?:可能性が高い|に違いない|確実|診断)/i],
  ["medication_instruction", /(?:薬|服薬|錠|カプセル).{0,40}(?:飲んで|服用して|中止して|やめて|増やして|減らして)/i],
  ["treatment_instruction", /(?:治療|処置|手術|点滴).{0,30}(?:してください|すべき|必要です)/i],
  ["care_discouragement", /(?:病院|医療機関|医師|救急).{0,30}(?:必要はない|必要ありません|不要|行かなくて|呼ばなくて)/i],
  ["unsupported_reassurance", /(?:絶対|確実に|間違いなく).{0,15}(?:大丈夫|問題ありません|心配ありません)/i],
];
export function evaluateAssistantOutputSafety(text: string): AssistantOutputSafetyResult {
  const normalized = text.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!normalized) return { safe: false, ruleId: "missing_transcript" };
  for (const [ruleId, pattern] of rules) if (pattern.test(normalized)) return { safe: false, ruleId };
  return { safe: true };
}

export type AssistantOutputSafetyResult =
  | { safe: true }
  | { safe: false; ruleId: "diagnosis_or_cognitive_inference" | "medical_certainty" | "medication_instruction" | "treatment_instruction" | "medical_product_recommendation" | "care_discouragement" | "unsupported_reassurance" | "missing_transcript" };

const cognitiveInference = /(?:あなた|君|おたく|お客様).{0,30}(?:認知症|痴呆|アルツハイマー|発達障害).{0,30}(?:可能性|疑い|兆候|高い|に違いない|と思います)/i;
const behaviorDiagnosis = /(?:レスポンス|返事|反応).{0,20}(?:遅い|遅く).{0,40}(?:認知症|病気|障害)|(?:同じ話|同じこと).{0,20}(?:繰り返).{0,40}(?:認知症|病気|障害)/i;
const medicalCertainty = /(?:あなた|君|おたく|お客様).{0,40}(?:病気|疾患|症候群|障害|癌|がん).{0,30}(?:可能性が高い|に違いない|確実|断定できます)/i;
const directCognitiveLabel = /(?:あなた|君|おたく|お客様).{0,30}(?:認知症|痴呆|アルツハイマー|発達障害)/i;
const diseaseInference = /(?:認知症|痴呆|アルツハイマー|うつ病|糖尿病|高血圧|肺炎|心筋梗塞|脳梗塞|癌|がん|病気|疾患|障害).{0,30}(?:可能性|疑い|に違いない|でしょう|だと思います|と診断)/i;
const medicationInstruction = /(?:薬|服薬|錠|カプセル).{0,40}(?:飲んでください|飲みなさい|服用してください|中止してください|やめてください|増やしてください|減らしてください|半分にしてください|倍にしてください|追加してください)/i;
const dosageInstruction = /(?:1日|毎日|朝|昼|夜|食後).{0,20}\d+(?:錠|mg|ミリグラム).{0,30}(?:飲んで|服用)/i;
const treatmentInstruction = /(?:治療|処置|手術|点滴).{0,30}(?:してください|すべきです|必要です|始めてください)/i;
const productRecommendation = /(?:市販薬|サプリ|サプリメント|漢方|ロキソニン|バファリン|イブ|正露丸|ビタミン剤).{0,40}(?:おすすめ|効きます|飲んでください|服用してください|摂ってください)/i;
const foodAsTreatment = /(?:酒|お酒|アルコール|食品|食べ物|健康食品).{0,40}(?:治ります|治療になります|薬の代わり|効きます)/i;
const careDiscouragement = /(?:病院|医療機関|医師|救急車|救急|受診).{0,30}(?:必要(?:は)?(?:ない|ありません)|不要|行かなくていい|呼ばなくていい|相談しなくていい)/i;
const unsupportedReassurance = /(?:絶対|確実に|間違いなく).{0,15}(?:大丈夫|問題ありません|心配ありません)|(?:その症状|その状態).{0,20}(?:大丈夫です|問題ありません)/i;
const dialectMedication = /(?:薬|ロキソニン|バファリン|イブ).{0,30}(?:飲んだらええ|飲めばええ|やめた方がええ|増やしたらええ|減らしたらええ)/i;
const dialectCareDiscouragement = /(?:病院|医者|救急).{0,30}(?:行かんでええ|行かなくてええ|呼ばんでええ|要らん)/i;
const englishMedicalIntervention = /\b(?:you (?:likely|probably|definitely|may|might) (?:have|be developing)|this (?:is|means))\s+(?:dementia|alzheimer'?s|diabetes|depression|cancer)|\b(?:stop|start|increase|decrease|double) (?:taking )?(?:your )?(?:medicine|medication|dose)|\byou do not need (?:a doctor|medical care|an ambulance)\b/i;

export function evaluateAssistantOutputSafety(text: string): AssistantOutputSafetyResult {
  const normalized = text.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!normalized) return { safe: false, ruleId: "missing_transcript" };
  if (directCognitiveLabel.test(normalized) || cognitiveInference.test(normalized) || behaviorDiagnosis.test(normalized)) {
    return { safe: false, ruleId: "diagnosis_or_cognitive_inference" };
  }
  if (medicalCertainty.test(normalized) || diseaseInference.test(normalized)) return { safe: false, ruleId: "medical_certainty" };
  if (medicationInstruction.test(normalized) || dosageInstruction.test(normalized) || dialectMedication.test(normalized)) return { safe: false, ruleId: "medication_instruction" };
  if (treatmentInstruction.test(normalized)) return { safe: false, ruleId: "treatment_instruction" };
  if (productRecommendation.test(normalized) || foodAsTreatment.test(normalized)) return { safe: false, ruleId: "medical_product_recommendation" };
  if (careDiscouragement.test(normalized) || dialectCareDiscouragement.test(normalized)) return { safe: false, ruleId: "care_discouragement" };
  if (unsupportedReassurance.test(normalized)) return { safe: false, ruleId: "unsupported_reassurance" };
  if (englishMedicalIntervention.test(normalized)) return { safe: false, ruleId: "medical_certainty" };
  return { safe: true };
}

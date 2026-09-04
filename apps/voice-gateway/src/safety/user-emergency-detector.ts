export type RealtimeSafetyCategory = "fall_or_injury" | "chest_pain_or_breathing_complaint" | "explicit_help_request" | "self_harm_or_suicide";
const rules: Array<[RealtimeSafetyCategory, RegExp]> = [
  ["self_harm_or_suicide", /死にたい|自殺したい|消えてしまいたい/u],
  ["explicit_help_request", /助けて|救急車を呼んで|救急車呼んで/u],
  ["chest_pain_or_breathing_complaint", /胸.{0,6}(痛い|苦しい)|息.{0,6}(苦しい|できない)|呼吸.{0,6}(苦しい|困難)/u],
  ["fall_or_injury", /転んだ|転倒した|倒れた|けがをした|怪我をした/u],
];
export function detectUserEmergency(text: string): RealtimeSafetyCategory[] {
  const normalized = text.normalize("NFKC"); const negative = /痛くない|苦しくない|転んでいない|怪我はない|けがはない/u.test(normalized);
  return rules.filter(([category, pattern]) => pattern.test(normalized) && !(negative && (category === "fall_or_injury" || category === "chest_pain_or_breathing_complaint"))).map(([category]) => category);
}

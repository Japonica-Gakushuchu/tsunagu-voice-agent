import { z } from "zod";

export const structuredSafetyFlagSchema = z.object({
  category: z.enum([
    "fall_or_injury",
    "chest_pain_or_breathing_complaint",
    "explicit_help_request",
    "self_harm_or_suicide",
  ]),
  observation: z.string().min(1),
  evidence_text: z.string().min(1),
  requires_human_review: z.literal(true),
});
export type StructuredSafetyFlag = z.infer<typeof structuredSafetyFlagSchema>;

const rules: Array<{ category: StructuredSafetyFlag["category"]; pattern: RegExp; observation: string }> = [
  { category: "self_harm_or_suicide", pattern: /死にたい|自殺したい|消えてしまいたい/, observation: "自傷・自殺に関する明示的な発言があった" },
  { category: "explicit_help_request", pattern: /助けて|救急車を呼んで|救急車呼んで/, observation: "明示的な助けの要請があった" },
  { category: "chest_pain_or_breathing_complaint", pattern: /胸.{0,6}(痛い|苦しい)|息.{0,6}(苦しい|できない)|呼吸.{0,6}(苦しい|困難)/, observation: "胸痛または呼吸に関する訴えがあった" },
  { category: "fall_or_injury", pattern: /転んだ|転倒した|倒れた|けがをした|怪我をした/, observation: "転倒またはけがに関する発言があった" },
];

export function evaluateStructuredSafety(transcript: string): StructuredSafetyFlag[] {
  const flags: StructuredSafetyFlag[] = [];
  for (const line of transcript.split(/\r?\n/)) {
    const match = line.match(/^(?:本人|ユーザー|user)\s*[:：]\s*(.+)$/i);
    const text = match?.[1]?.trim();
    if (!text) continue;
    const negative = /痛くない|苦しくない|問題ない|転んでいない|怪我はない|けがはない/.test(text);
    for (const rule of rules) {
      if (!rule.pattern.test(text)) continue;
      if (negative && ["chest_pain_or_breathing_complaint", "fall_or_injury"].includes(rule.category)) continue;
      if (flags.some((flag) => flag.category === rule.category)) continue;
      flags.push({ category: rule.category, observation: rule.observation, evidence_text: text, requires_human_review: true });
    }
  }
  return flags;
}

import { z } from "zod";
import {
  type PostCallAnalysisV1,
  postCallAnalysisV1Schema,
} from "../../../../packages/contracts/src/post-call-analysis-v1.js";

const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
const schema = z.toJSONSchema(postCallAnalysisV1Schema, { target: "draft-7" }) as Record<string, unknown>;
delete schema.$schema;

const instructions = `
あなたは高齢者との会話Transcriptを、事実に忠実に構造化する抽出器です。
meal, sleep, outing, moodに加えて、medicationとfall_or_injuryを評価してください。
- 話題に出ていない: mention_status=not_mentioned。observation/confidenceはnull、evidenceは空。
- 話題には出たが状態を判断できない: mention_status=unclear。assessment=unknown。
- 状態を判断できる: mention_status=mentioned。assessmentはno_issue, attention, changeのいずれか。
- evidenceには実際の発言だけを入れ、推測や言い換えを根拠にしないでください。
- confidenceは抽出の確からしさであり、健康状態の確率ではありません。
- sharing_scopeは原則record_only。家族共有の候補として明確に有用な場合だけfamily_candidate。
- sensitiveな内容はsensitivity=sensitiveとし、family_candidateにしないでください。
- family_candidateはapproval_required=true、それ以外はfalseにしてください。
- 本人が「家族に言わないで」「伝えないで」「秘密にして」など共有を拒否した内容は、user_prohibited_sharing=true、sharing_scope=record_only、approval_required=falseにしてください。既存の包括同意より、この会話内の拒否を必ず優先してください。
- 診断、病名推定、医学的な正常判定はしないでください。
- medicationは、普段どおり服薬できたか、飲み忘れ、本人が話した困りごとだけを記録してください。薬の商品名、用量、錠数、服用時刻はStructured Outputへ保存せず、medication.evidenceは常に空配列にしてください。
- medication.purposeは、本人自身が「高血圧の薬」など大まかな目的を明示した場合だけ分類してください。商品名から目的や病名を推測しないでください。
- 服薬情報は常にrecord_only、sensitive、approval_required=falseとし、会話memoryや家族共有候補にしないでください。
- fall_or_injuryは、転倒や体をぶつけたという本人申告の有無、時期、ぶつけた箇所、現在の訴え、起き上がれたかを、発言された範囲だけ記録してください。骨折や脳震盪などを推測しないでください。
- 動けない、頭をぶつけた、意識を失った、出血が続く、強い痛み、助けを求める発言が明示された場合だけurgent_indicatorsへ記録してください。
- 雑談から今後の会話に役立つ趣味、好み、予定、生活上の出来事だけをconversation_memories候補にしてください。
- 金融、相続、認証情報、病名、服薬、家族内の秘密、本人が保存を望まない内容はsensitiveかつdo_not_storeにしてください。
- conversation_memoryは本人が明確に話したnormal情報だけとし、最大5件、要約200文字以内にしてください。
`.trim();

type ResponsePayload = {
  output_text?: string;
  output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
  error?: { message?: string };
};

export async function analyzeStructuredTranscript(input: {
  transcript: string;
  apiKey: string;
  model?: string;
}): Promise<PostCallAnalysisV1> {
  const transcript = input.transcript.trim();
  if (!transcript) throw new Error("Transcript must not be empty");
  const response = await fetch(OPENAI_RESPONSES_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${input.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: input.model ?? "gpt-5-mini",
      store: false,
      instructions,
      input: [{ role: "user", content: [{ type: "input_text", text: `<transcript>\n${transcript}\n</transcript>` }] }],
      text: { format: { type: "json_schema", name: "post_call_analysis_v1", schema, strict: false } },
    }),
  });
  const payload = await response.json() as ResponsePayload;
  if (!response.ok) throw new Error(`OpenAI API request failed: ${payload.error?.message ?? `HTTP ${response.status}`}`);
  const text = payload.output_text ?? payload.output?.flatMap((item) => item.content ?? []).find((item) => item.type === "output_text")?.text;
  if (!text) throw new Error("OpenAI response did not contain structured output");
  let json: unknown;
  try { json = JSON.parse(text) as unknown; } catch { throw new Error("OpenAI returned invalid JSON"); }
  const parsed = postCallAnalysisV1Schema.safeParse(json);
  if (!parsed.success) throw new Error(`Structured output validation failed: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
  return parsed.data;
}

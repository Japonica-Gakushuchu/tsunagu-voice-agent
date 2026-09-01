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
meal, sleep, outing, moodの4項目だけを評価してください。
- 話題に出ていない: mention_status=not_mentioned。observation/confidenceはnull、evidenceは空。
- 話題には出たが状態を判断できない: mention_status=unclear。assessment=unknown。
- 状態を判断できる: mention_status=mentioned。assessmentはno_issue, attention, changeのいずれか。
- evidenceには実際の発言だけを入れ、推測や言い換えを根拠にしないでください。
- confidenceは抽出の確からしさであり、健康状態の確率ではありません。
- sharing_scopeは原則record_only。家族共有の候補として明確に有用な場合だけfamily_candidate。
- sensitiveな内容はsensitivity=sensitiveとし、family_candidateにしないでください。
- family_candidateはapproval_required=true、それ以外はfalseにしてください。
- 診断、病名推定、医学的な正常判定はしないでください。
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

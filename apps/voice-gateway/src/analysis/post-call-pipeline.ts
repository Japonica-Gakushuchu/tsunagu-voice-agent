import type { PostCallAnalysisV1 } from "../../../../packages/contracts/src/post-call-analysis-v1.js";
import type { CallTranscript } from "../media/twilio-openai-bridge.js";
import type { AnalysisStore } from "./analysis-store.js";
import { analyzeStructuredTranscript } from "./structured-output-analyzer.js";

export type StructuredTranscriptAnalyzer = (input: {
  transcript: string;
  apiKey: string;
  model?: string;
}) => Promise<PostCallAnalysisV1>;

export async function processCallTranscript(input: {
  transcript: CallTranscript;
  store: AnalysisStore;
  apiKey: string;
  model: string;
  analyzer?: StructuredTranscriptAnalyzer;
}): Promise<void> {
  const { familyId, subjectId, callSessionId, text } = input.transcript;
  if (!familyId || !subjectId) throw new Error("call transcript identity is missing");
  const analyzer = input.analyzer ?? analyzeStructuredTranscript;
  const analysis = await analyzer({ transcript: text, apiKey: input.apiKey, model: input.model });
  input.store.saveStructured({
    callId: callSessionId, familyId, subjectId, transcript: text, analysis,
  });
}

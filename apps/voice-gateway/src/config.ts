import { z } from "zod";

import {
  conversationPresetNameSchema,
  DEFAULT_MOCK_MEMORY,
  mockMemorySchema,
  type ConversationPresetName,
  type MockMemory,
} from "../../../packages/conversation/src/tsunagu-conversation.js";

const e164PhoneNumber = z.string().regex(/^\+[1-9]\d{7,14}$/);

const environmentSchema = z.object({
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(5_050),
  PUBLIC_BASE_URL: z
    .string()
    .url()
    .refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:" && url.pathname === "/" && !url.search && !url.hash;
    }, "must be an HTTPS origin without a path, query, or fragment"),
  TWILIO_AUTH_TOKEN: z.string().min(1),
  TWILIO_ALLOWED_PHONE_NUMBERS: z.string().min(1),
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_REALTIME_MODEL: z.string().min(1).default("gpt-realtime-2.1"),
  OPENAI_REALTIME_VOICE: z.string().min(1).default("marin"),
  TSUNAGU_CONVERSATION_PRESET: conversationPresetNameSchema.default(
    "A_STANDARD",
  ),
  TSUNAGU_MOCK_MEMORY_JSON: z
    .string()
    .min(1)
    .default(JSON.stringify(DEFAULT_MOCK_MEMORY)),
  TSUNAGU_WRITE_EVALUATION_ARTIFACTS: z
    .enum(["true", "false"])
    .default("false"),
  TSUNAGU_EVALUATION_ARTIFACT_DIR: z
    .string()
    .min(1)
    .default("artifacts/realtime-evaluations"),
  DEBUG_REALTIME_EVENT_LOGS: z.enum(["true", "false"]).default("false"),
  DEBUG_SERVER_VAD: z.enum(["true", "false"]).default("false"),
  DEBUG_SIMPLE_PROMPT: z.enum(["true", "false"]).default("false"),
  DEBUG_DISABLE_BARGE_IN: z.enum(["true", "false"]).default("false"),
  MAX_CALL_DURATION_SECONDS: z.coerce
    .number()
    .int()
    .min(30)
    .max(600)
    .default(330),
});

export interface VoiceGatewayConfig {
  host: string;
  port: number;
  publicBaseUrl: string;
  twilioAuthToken: string;
  allowedPhoneNumbers: ReadonlySet<string>;
  openAiApiKey: string;
  openAiRealtimeModel: string;
  openAiRealtimeVoice: string;
  conversationPresetName: ConversationPresetName;
  mockMemory: MockMemory;
  writeEvaluationArtifacts: boolean;
  evaluationArtifactDirectory: string;
  debugRealtimeEventLogs: boolean;
  debugServerVad: boolean;
  debugSimplePrompt: boolean;
  debugDisableBargeIn: boolean;
  maxCallDurationMs: number;
}

export class ConfigurationError extends Error {
  constructor(variableNames: readonly string[]) {
    super(`Invalid configuration: ${variableNames.join(", ")}`);
    this.name = "ConfigurationError";
  }
}

export function loadVoiceGatewayConfig(
  environment: NodeJS.ProcessEnv = process.env,
): VoiceGatewayConfig {
  const result = environmentSchema.safeParse(environment);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))]
      .sort();
    throw new ConfigurationError(names);
  }

  const allowedPhoneNumbers = new Set(
    result.data.TWILIO_ALLOWED_PHONE_NUMBERS.split(",").map((value) => value.trim()),
  );
  for (const phoneNumber of allowedPhoneNumbers) {
    if (!e164PhoneNumber.safeParse(phoneNumber).success) {
      throw new ConfigurationError(["TWILIO_ALLOWED_PHONE_NUMBERS"]);
    }
  }

  let mockMemory: MockMemory;
  try {
    mockMemory = mockMemorySchema.parse(
      JSON.parse(result.data.TSUNAGU_MOCK_MEMORY_JSON),
    );
  } catch {
    throw new ConfigurationError(["TSUNAGU_MOCK_MEMORY_JSON"]);
  }

  return {
    host: result.data.HOST,
    port: result.data.PORT,
    publicBaseUrl: result.data.PUBLIC_BASE_URL.replace(/\/$/, ""),
    twilioAuthToken: result.data.TWILIO_AUTH_TOKEN,
    allowedPhoneNumbers,
    openAiApiKey: result.data.OPENAI_API_KEY,
    openAiRealtimeModel: result.data.OPENAI_REALTIME_MODEL,
    openAiRealtimeVoice: result.data.OPENAI_REALTIME_VOICE,
    conversationPresetName: result.data.TSUNAGU_CONVERSATION_PRESET,
    mockMemory,
    writeEvaluationArtifacts:
      result.data.TSUNAGU_WRITE_EVALUATION_ARTIFACTS === "true",
    evaluationArtifactDirectory:
      result.data.TSUNAGU_EVALUATION_ARTIFACT_DIR,
    debugRealtimeEventLogs: result.data.DEBUG_REALTIME_EVENT_LOGS === "true",
    debugServerVad: result.data.DEBUG_SERVER_VAD === "true",
    debugSimplePrompt: result.data.DEBUG_SIMPLE_PROMPT === "true",
    debugDisableBargeIn: result.data.DEBUG_DISABLE_BARGE_IN === "true",
    maxCallDurationMs: result.data.MAX_CALL_DURATION_SECONDS * 1_000,
  };
}

import { z } from "zod";

const e164PhoneNumber = z.string().regex(/^\+[1-9]\d{7,14}$/);

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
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
  OPENAI_TRANSCRIPTION_MODEL: z.string().min(1).default("gpt-4o-mini-transcribe"),
  OPENAI_ANALYSIS_MODEL: z.string().min(1).default("gpt-5-mini"),
  AUTO_ANALYZE_TRANSCRIPTS: z.enum(["true", "false"]).default("false"),
  SAFE_FALLBACK_AUDIO_PATH: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(1).optional(),
  ),
  EMERGENCY_GUIDANCE_AUDIO_PATH: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(1).optional(),
  ),
  SYSTEM_ERROR_AUDIO_PATH: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(1).optional(),
  ),
  DATA_ENCRYPTION_KEY: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().regex(/^[A-Za-z0-9+/]{43}=$/, "must be a base64-encoded 32-byte key").optional(),
  ),
  MAX_CALL_DURATION_SECONDS: z.coerce.number().int().min(30).max(600).default(180),
  DATABASE_PATH: z.string().min(1).default("data/tsunagu.db"),
  PHONE_IDENTITY_HMAC_SECRET: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(32).optional(),
  ),
  FAMILY_JWT_SECRET: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(32).optional(),
  ),
  FAMILY_JWT_PUBLIC_KEY: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(1).optional(),
  ),
  FAMILY_JWT_ISSUER: z.string().min(1).default("tsunagu-family-auth"),
  FAMILY_JWT_AUDIENCE: z.string().min(1).default("tsunagu-voice-family-api"),
}).superRefine((data, context) => {
  if (data.NODE_ENV !== "production") return;
  const required = [
    ["DATA_ENCRYPTION_KEY", data.DATA_ENCRYPTION_KEY],
    ["PHONE_IDENTITY_HMAC_SECRET", data.PHONE_IDENTITY_HMAC_SECRET],
    ["FAMILY_JWT_PUBLIC_KEY", data.FAMILY_JWT_PUBLIC_KEY],
    ["SAFE_FALLBACK_AUDIO_PATH", data.SAFE_FALLBACK_AUDIO_PATH],
    ["EMERGENCY_GUIDANCE_AUDIO_PATH", data.EMERGENCY_GUIDANCE_AUDIO_PATH],
    ["SYSTEM_ERROR_AUDIO_PATH", data.SYSTEM_ERROR_AUDIO_PATH],
  ] as const;
  for (const [name, value] of required) {
    if (!value) context.addIssue({ code: "custom", path: [name], message: "required in production" });
  }
  if (data.AUTO_ANALYZE_TRANSCRIPTS !== "true") {
    context.addIssue({ code: "custom", path: ["AUTO_ANALYZE_TRANSCRIPTS"], message: "must be true in production" });
  }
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
  openAiTranscriptionModel: string;
  openAiAnalysisModel: string;
  autoAnalyzeTranscripts: boolean;
  safeFallbackAudioPath?: string;
  emergencyGuidanceAudioPath?: string;
  systemErrorAudioPath?: string;
  dataEncryptionKey?: string;
  maxCallDurationMs: number;
  databasePath: string;
  phoneIdentityHmacSecret?: string;
  familyJwtSecret?: string;
  familyJwtPublicKey?: string;
  familyJwtIssuer: string;
  familyJwtAudience: string;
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

  return {
    host: result.data.HOST,
    port: result.data.PORT,
    publicBaseUrl: result.data.PUBLIC_BASE_URL.replace(/\/$/, ""),
    twilioAuthToken: result.data.TWILIO_AUTH_TOKEN,
    allowedPhoneNumbers,
    openAiApiKey: result.data.OPENAI_API_KEY,
    openAiRealtimeModel: result.data.OPENAI_REALTIME_MODEL,
    openAiRealtimeVoice: result.data.OPENAI_REALTIME_VOICE,
    openAiTranscriptionModel: result.data.OPENAI_TRANSCRIPTION_MODEL,
    openAiAnalysisModel: result.data.OPENAI_ANALYSIS_MODEL,
    autoAnalyzeTranscripts: result.data.AUTO_ANALYZE_TRANSCRIPTS === "true",
    ...(result.data.SAFE_FALLBACK_AUDIO_PATH
      ? { safeFallbackAudioPath: result.data.SAFE_FALLBACK_AUDIO_PATH }
      : {}),
    ...(result.data.EMERGENCY_GUIDANCE_AUDIO_PATH
      ? { emergencyGuidanceAudioPath: result.data.EMERGENCY_GUIDANCE_AUDIO_PATH }
      : {}),
    ...(result.data.SYSTEM_ERROR_AUDIO_PATH
      ? { systemErrorAudioPath: result.data.SYSTEM_ERROR_AUDIO_PATH }
      : {}),
    ...(result.data.DATA_ENCRYPTION_KEY
      ? { dataEncryptionKey: result.data.DATA_ENCRYPTION_KEY }
      : {}),
    maxCallDurationMs: result.data.MAX_CALL_DURATION_SECONDS * 1_000,
    databasePath: result.data.DATABASE_PATH,
    ...(result.data.PHONE_IDENTITY_HMAC_SECRET
      ? { phoneIdentityHmacSecret: result.data.PHONE_IDENTITY_HMAC_SECRET }
      : {}),
    familyJwtIssuer: result.data.FAMILY_JWT_ISSUER,
    familyJwtAudience: result.data.FAMILY_JWT_AUDIENCE,
    ...(result.data.FAMILY_JWT_SECRET
      ? { familyJwtSecret: result.data.FAMILY_JWT_SECRET }
      : {}),
    ...(result.data.FAMILY_JWT_PUBLIC_KEY
      ? { familyJwtPublicKey: result.data.FAMILY_JWT_PUBLIC_KEY.replace(/\\n/g, "\n") }
      : {}),
  };
}

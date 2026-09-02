import { z } from "zod";

const e164PhoneNumber = z.string().regex(/^\+[1-9]\d{7,14}$/);

const commonEnvironmentSchema = z.object({
  // Bind to all interfaces by default so platform-provided PORTs (for example,
  // Render) are reachable even when HOST is not configured explicitly.
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(5_050),
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_REALTIME_MODEL: z.string().min(1).default("gpt-realtime-2.1"),
  OPENAI_REALTIME_VOICE: z.string().min(1).default("marin"),
  OPENAI_TRANSCRIPTION_MODEL: z.string().min(1).default("gpt-4o-mini-transcribe"),
  OPENAI_ANALYSIS_MODEL: z.string().min(1).default("gpt-5-mini"),
  AUTO_ANALYZE_TRANSCRIPTS: z.enum(["true", "false"]).default("false"),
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
  FAMILY_JWT_ISSUER: z.string().min(1).default("tsunagu-family-auth"),
  FAMILY_JWT_AUDIENCE: z.string().min(1).default("tsunagu-voice-family-api"),
});

const browserEnvironmentSchema = commonEnvironmentSchema.extend({
  PUBLIC_BASE_URL: z.string().url().optional().default("http://127.0.0.1:5050"),
  TWILIO_AUTH_TOKEN: z.string().optional().default(""),
  TWILIO_ALLOWED_PHONE_NUMBERS: z.string().optional().default(""),
});

const twilioEnvironmentSchema = commonEnvironmentSchema.extend({
  PUBLIC_BASE_URL: z
    .string()
    .url()
    .refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:" && url.pathname === "/" && !url.search && !url.hash;
    }, "must be an HTTPS origin without a path, query, or fragment"),
  TWILIO_AUTH_TOKEN: z.string().min(1),
  TWILIO_ALLOWED_PHONE_NUMBERS: z.string().min(1),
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
  maxCallDurationMs: number;
  databasePath: string;
  phoneIdentityHmacSecret?: string;
  familyJwtSecret?: string;
  familyJwtIssuer: string;
  familyJwtAudience: string;
}

export class ConfigurationError extends Error {
  constructor(variableNames: readonly string[]) {
    super(`Invalid configuration: ${variableNames.join(", ")}`);
    this.name = "ConfigurationError";
  }
}

function validateAllowedPhoneNumbers(value: string): ReadonlySet<string> {
  const allowedPhoneNumbers = new Set(
    value.split(",").map((phoneNumber) => phoneNumber.trim()).filter(Boolean),
  );
  for (const phoneNumber of allowedPhoneNumbers) {
    if (!e164PhoneNumber.safeParse(phoneNumber).success) {
      throw new ConfigurationError(["TWILIO_ALLOWED_PHONE_NUMBERS"]);
    }
  }
  return allowedPhoneNumbers;
}

function createVoiceGatewayConfig(data: {
  HOST: string;
  PORT: number;
  PUBLIC_BASE_URL: string;
  TWILIO_AUTH_TOKEN: string | undefined;
  TWILIO_ALLOWED_PHONE_NUMBERS: string | undefined;
  OPENAI_API_KEY: string;
  OPENAI_REALTIME_MODEL: string;
  OPENAI_REALTIME_VOICE: string;
  OPENAI_TRANSCRIPTION_MODEL: string;
  OPENAI_ANALYSIS_MODEL: string;
  AUTO_ANALYZE_TRANSCRIPTS: "true" | "false";
  MAX_CALL_DURATION_SECONDS: number;
  DATABASE_PATH: string;
  PHONE_IDENTITY_HMAC_SECRET?: string | undefined;
  FAMILY_JWT_SECRET?: string | undefined;
  FAMILY_JWT_ISSUER: string;
  FAMILY_JWT_AUDIENCE: string;
}): VoiceGatewayConfig {
  const twilioAuthToken = data.TWILIO_AUTH_TOKEN ?? "";
  const allowedPhoneNumbers = validateAllowedPhoneNumbers(data.TWILIO_ALLOWED_PHONE_NUMBERS ?? "");

  return {
    host: data.HOST,
    port: data.PORT,
    publicBaseUrl: data.PUBLIC_BASE_URL.replace(/\/$/, ""),
    twilioAuthToken,
    allowedPhoneNumbers,
    openAiApiKey: data.OPENAI_API_KEY,
    openAiRealtimeModel: data.OPENAI_REALTIME_MODEL,
    openAiRealtimeVoice: data.OPENAI_REALTIME_VOICE,
    openAiTranscriptionModel: data.OPENAI_TRANSCRIPTION_MODEL,
    openAiAnalysisModel: data.OPENAI_ANALYSIS_MODEL,
    autoAnalyzeTranscripts: data.AUTO_ANALYZE_TRANSCRIPTS === "true",
    maxCallDurationMs: data.MAX_CALL_DURATION_SECONDS * 1_000,
    databasePath: data.DATABASE_PATH,
    ...(data.PHONE_IDENTITY_HMAC_SECRET
      ? { phoneIdentityHmacSecret: data.PHONE_IDENTITY_HMAC_SECRET }
      : {}),
    familyJwtIssuer: data.FAMILY_JWT_ISSUER,
    familyJwtAudience: data.FAMILY_JWT_AUDIENCE,
    ...(data.FAMILY_JWT_SECRET ? { familyJwtSecret: data.FAMILY_JWT_SECRET } : {}),
  };
}

export function loadBrowserRealtimeConfig(
  environment: NodeJS.ProcessEnv = process.env,
): VoiceGatewayConfig {
  const result = browserEnvironmentSchema.safeParse(environment);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))]
      .sort();
    throw new ConfigurationError(names);
  }

  return createVoiceGatewayConfig({
    HOST: result.data.HOST,
    PORT: result.data.PORT,
    PUBLIC_BASE_URL: result.data.PUBLIC_BASE_URL ?? "http://127.0.0.1:5050",
    TWILIO_AUTH_TOKEN: result.data.TWILIO_AUTH_TOKEN ?? "",
    TWILIO_ALLOWED_PHONE_NUMBERS: result.data.TWILIO_ALLOWED_PHONE_NUMBERS ?? "",
    OPENAI_API_KEY: result.data.OPENAI_API_KEY,
    OPENAI_REALTIME_MODEL: result.data.OPENAI_REALTIME_MODEL,
    OPENAI_REALTIME_VOICE: result.data.OPENAI_REALTIME_VOICE,
    OPENAI_TRANSCRIPTION_MODEL: result.data.OPENAI_TRANSCRIPTION_MODEL,
    OPENAI_ANALYSIS_MODEL: result.data.OPENAI_ANALYSIS_MODEL,
    AUTO_ANALYZE_TRANSCRIPTS: result.data.AUTO_ANALYZE_TRANSCRIPTS,
    MAX_CALL_DURATION_SECONDS: result.data.MAX_CALL_DURATION_SECONDS,
    DATABASE_PATH: result.data.DATABASE_PATH,
    PHONE_IDENTITY_HMAC_SECRET: result.data.PHONE_IDENTITY_HMAC_SECRET,
    FAMILY_JWT_SECRET: result.data.FAMILY_JWT_SECRET,
    FAMILY_JWT_ISSUER: result.data.FAMILY_JWT_ISSUER,
    FAMILY_JWT_AUDIENCE: result.data.FAMILY_JWT_AUDIENCE,
  });
}

export function loadVoiceGatewayConfig(
  environment: NodeJS.ProcessEnv = process.env,
): VoiceGatewayConfig {
  const result = twilioEnvironmentSchema.safeParse(environment);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))]
      .sort();
    throw new ConfigurationError(names);
  }

  return createVoiceGatewayConfig(result.data);
}

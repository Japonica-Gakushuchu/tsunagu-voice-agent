import { z } from "zod";

import {
  conversationPresetNameSchema,
  DEFAULT_MOCK_MEMORY,
  mockMemorySchema,
  type ConversationPresetName,
  type MockMemory,
} from "../../../packages/conversation/src/tsunagu-conversation.js";
import type { SubjectIdentityV1 } from "../../../packages/contracts/src/subject-identity-v1.js";
import {
  isValidEncryptionKey,
  type SensitiveDataCipherConfig,
} from "./security/sensitive-data-cipher.js";

const e164PhoneNumber = z.string().regex(/^\+[1-9]\d{7,14}$/);

const optionalEncryptionKey = z.preprocess(
  (value) => value === "" ? undefined : value,
  z.string().refine(isValidEncryptionKey, "must be a canonical base64-encoded 32-byte key").optional(),
);
const optionalRetentionDays = z.preprocess(
  (value) => value === "" ? undefined : value,
  z.coerce.number().int().min(1).max(365).optional(),
);
const storageEnvironmentFields = {
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATA_ENCRYPTION_KEY: optionalEncryptionKey,
  TSUNAGU_ALLOW_PLAINTEXT_STORAGE: z.enum(["true", "false"]).default("false"),
  TSUNAGU_ALLOW_LEGACY_PLAINTEXT_READ: z.enum(["true", "false"]).default("false"),
  TSUNAGU_CONVERSATION_RETENTION_DAYS: optionalRetentionDays,
  TSUNAGU_DEAD_LETTER_RETENTION_DAYS: optionalRetentionDays,
  TSUNAGU_RETENTION_SWEEP_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .max(86_400_000)
    .default(21_600_000),
};

type StorageEnvironment = {
  NODE_ENV: "development" | "test" | "production";
  DATA_ENCRYPTION_KEY?: string | undefined;
  TSUNAGU_ALLOW_PLAINTEXT_STORAGE: "true" | "false";
  TSUNAGU_ALLOW_LEGACY_PLAINTEXT_READ: "true" | "false";
  TSUNAGU_CONVERSATION_RETENTION_DAYS?: number | undefined;
  TSUNAGU_DEAD_LETTER_RETENTION_DAYS?: number | undefined;
};

function addStorageConfigurationIssues(
  value: StorageEnvironment,
  context: z.RefinementCtx,
) {
  if (
    !value.DATA_ENCRYPTION_KEY
    && (
      value.NODE_ENV === "production"
      || value.TSUNAGU_ALLOW_PLAINTEXT_STORAGE !== "true"
    )
  ) {
    context.addIssue({
      code: "custom",
      path: [value.NODE_ENV === "production"
        ? "DATA_ENCRYPTION_KEY"
        : "TSUNAGU_ALLOW_PLAINTEXT_STORAGE"],
      message: value.NODE_ENV === "production"
        ? "production storage requires encryption"
        : "set true explicitly when plaintext development/test storage is intended",
    });
  }
  if (
    value.NODE_ENV === "production"
    && value.TSUNAGU_ALLOW_PLAINTEXT_STORAGE === "true"
  ) {
    context.addIssue({
      code: "custom",
      path: ["TSUNAGU_ALLOW_PLAINTEXT_STORAGE"],
      message: "production plaintext storage is forbidden",
    });
  }
  if (
    value.NODE_ENV === "production"
    && value.TSUNAGU_CONVERSATION_RETENTION_DAYS === undefined
  ) {
    context.addIssue({
      code: "custom",
      path: ["TSUNAGU_CONVERSATION_RETENTION_DAYS"],
      message: "production retention must be selected explicitly",
    });
  }
  if (
    value.NODE_ENV === "production"
    && value.TSUNAGU_DEAD_LETTER_RETENTION_DAYS === undefined
  ) {
    context.addIssue({
      code: "custom",
      path: ["TSUNAGU_DEAD_LETTER_RETENTION_DAYS"],
      message: "production dead-letter retention must be selected explicitly",
    });
  }
}

const storageEnvironmentSchema = z
  .object(storageEnvironmentFields)
  .superRefine(addStorageConfigurationIssues);

const environmentSchema = z.object({
  ...storageEnvironmentFields,
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(5_050),
  PUBLIC_BASE_URL: z
    .string()
    .url()
    .refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:"
        && !url.username
        && !url.password
        && url.pathname === "/"
        && !url.search
        && !url.hash;
    }, "must be an HTTPS origin without a path, query, or fragment"),
  TWILIO_AUTH_TOKEN: z.string().min(1),
  TWILIO_ACCOUNT_SID: z.string().min(1).optional(),
  TWILIO_FROM_NUMBER: e164PhoneNumber.optional(),
  TWILIO_ALLOWED_PHONE_NUMBERS: z.string().min(1),
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_REALTIME_MODEL: z.string().min(1).default("gpt-realtime-2.1"),
  OPENAI_REALTIME_VOICE: z.string().min(1).default("marin"),
  OPENAI_ANALYSIS_MODEL: z.string().min(1).default("gpt-4.1-mini"),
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
  TSUNAGU_OBSERVATION_API_URL: z
    .string()
    .url()
    .refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:"
        && !url.username
        && !url.password
        && url.pathname === "/api/internal/observations"
        && !url.search
        && !url.hash;
    }, "must be the HTTPS Observation endpoint")
    .optional(),
  TSUNAGU_OBSERVATION_INGEST_KEY: z.string().min(32).optional(),
  TSUNAGU_FAMILY_ID: z.string().uuid().optional(),
  TSUNAGU_PERSON_ID: z.string().uuid().optional(),
  TSUNAGU_PARTICIPANT_MAP_JSON: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(1).optional(),
  ),
  TSUNAGU_POST_CALL_ANALYSIS_ENABLED: z
    .enum(["true", "false"])
    .default("false"),
  TSUNAGU_DELIVERY_OUTBOX_MAX_ATTEMPTS: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(10),
  TSUNAGU_DELIVERY_OUTBOX_BASE_DELAY_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60_000)
    .default(1_000),
  TSUNAGU_DELIVERY_OUTBOX_MAX_DELAY_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(3_600_000)
    .default(300_000),
  TSUNAGU_DELIVERY_OUTBOX_POLL_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(250)
    .max(300_000)
    .default(5_000),
  TSUNAGU_DELIVERY_OUTBOX_BATCH_SIZE: z.coerce
    .number()
    .int()
    .min(1)
    .max(500)
    .default(25),
  DATABASE_PATH: z.string().min(1).default("data/tsunagu.db"),
  TSUNAGU_DATA_API_URL: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().url().refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:"
        && !url.username
        && !url.password
        && url.pathname === "/"
        && !url.search
        && !url.hash;
    }, "must be an HTTPS origin without credentials, path, query, or fragment").optional(),
  ),
  TSUNAGU_DATA_API_KEY: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(32).optional(),
  ),
  FAMILY_API_TOKEN: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(32).optional(),
  ),
  DEVICE_AUTH_TOKEN: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(32).optional(),
  ),
  GOOGLE_CLIENT_IDS: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(1).optional(),
  ),
  TSUNAGU_TEST_CONTROL_ENABLED: z.enum(["true", "false"]).default("false"),
  TSUNAGU_TEST_CONTROL_TOKEN: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(32).optional(),
  ),
  TSUNAGU_IDENTITY_SYNC_TOKEN: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().min(32).optional(),
  ),
  SYSTEM_ERROR_AUDIO_PATH: z.preprocess((value) => value === "" ? undefined : value, z.string().min(1).optional()),
  TSUNAGU_OUTBOUND_CALLING_ENABLED: z.enum(["true", "false"]).default("false"),
  TSUNAGU_OUTBOUND_TRIGGER_TOKEN: z.preprocess((value) => value === "" ? undefined : value, z.string().min(32).optional()),
  TSUNAGU_OUTBOUND_MAX_CONCURRENT: z.coerce.number().int().min(1).max(20).default(2),
  TSUNAGU_OUTBOUND_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  TSUNAGU_OUTBOUND_TIMEZONE: z.string().min(1).default("Asia/Tokyo"),
  TSUNAGU_OUTBOUND_ALLOWED_START_HOUR: z.coerce.number().int().min(0).max(23).default(9),
  TSUNAGU_OUTBOUND_ALLOWED_END_HOUR: z.coerce.number().int().min(1).max(24).default(20),
}).superRefine((value, context) => {
  addStorageConfigurationIssues(value, context);
  if (value.TSUNAGU_TEST_CONTROL_ENABLED === "true") {
    if (value.NODE_ENV === "production") {
      context.addIssue({ code: "custom", path: ["TSUNAGU_TEST_CONTROL_ENABLED"], message: "test controls are forbidden in production" });
    }
    if (!value.TSUNAGU_TEST_CONTROL_TOKEN) {
      context.addIssue({ code: "custom", path: ["TSUNAGU_TEST_CONTROL_TOKEN"], message: "test controls require an API token" });
    }
  }
  if (value.TSUNAGU_OUTBOUND_CALLING_ENABLED === "true") {
    for (const [key, configured] of [["TWILIO_ACCOUNT_SID", value.TWILIO_ACCOUNT_SID], ["TWILIO_FROM_NUMBER", value.TWILIO_FROM_NUMBER], ["TSUNAGU_OUTBOUND_TRIGGER_TOKEN", value.TSUNAGU_OUTBOUND_TRIGGER_TOKEN]] as const) {
      if (!configured) context.addIssue({ code: "custom", path: [key], message: "required when outbound calling is enabled" });
    }
    if (value.TSUNAGU_OUTBOUND_ALLOWED_START_HOUR >= value.TSUNAGU_OUTBOUND_ALLOWED_END_HOUR) context.addIssue({ code: "custom", path: ["TSUNAGU_OUTBOUND_ALLOWED_START_HOUR"], message: "must be before the end hour" });
  }
  if (Boolean(value.TSUNAGU_DATA_API_URL) !== Boolean(value.TSUNAGU_DATA_API_KEY)) {
    context.addIssue({
      code: "custom",
      path: ["TSUNAGU_DATA_API_URL"],
      message: "the data API URL and key must be configured together",
    });
  }
  const destinationValues = [
    value.TSUNAGU_OBSERVATION_API_URL,
    value.TSUNAGU_OBSERVATION_INGEST_KEY,
  ];
  const destinationCount = destinationValues.filter(Boolean).length;
  if (destinationCount !== 0 && destinationCount !== destinationValues.length) {
    context.addIssue({
      code: "custom",
      path: ["TSUNAGU_OBSERVATION_API_URL"],
      message: "the Observation URL and ingest key must be configured together",
    });
  }
  const legacyIdentityValues = [
    value.TSUNAGU_FAMILY_ID,
    value.TSUNAGU_PERSON_ID,
  ];
  const legacyIdentityCount = legacyIdentityValues.filter(Boolean).length;
  if (
    legacyIdentityCount !== 0
    && legacyIdentityCount !== legacyIdentityValues.length
  ) {
    context.addIssue({
      code: "custom",
      path: ["TSUNAGU_FAMILY_ID"],
      message: "the legacy family and person IDs must be configured together",
    });
  }
  if (
    value.TSUNAGU_POST_CALL_ANALYSIS_ENABLED === "true"
    && (
      destinationCount !== destinationValues.length
      || (
        legacyIdentityCount !== legacyIdentityValues.length
        && !value.TSUNAGU_PARTICIPANT_MAP_JSON
        && !value.GOOGLE_CLIENT_IDS
      )
    )
  ) {
    context.addIssue({
      code: "custom",
      path: ["TSUNAGU_POST_CALL_ANALYSIS_ENABLED"],
      message: "post-call analysis requires a destination and participant identity configuration",
    });
  }
  if (
    value.TSUNAGU_DELIVERY_OUTBOX_BASE_DELAY_MS
    > value.TSUNAGU_DELIVERY_OUTBOX_MAX_DELAY_MS
  ) {
    context.addIssue({
      code: "custom",
      path: ["TSUNAGU_DELIVERY_OUTBOX_BASE_DELAY_MS"],
      message: "the base retry delay must not exceed the maximum retry delay",
    });
  }
});

export interface VoiceGatewayConfig {
  host: string;
  port: number;
  publicBaseUrl: string;
  twilioAuthToken: string;
  allowedPhoneNumbers: ReadonlySet<string>;
  participantIdentities: ReadonlyMap<string, SubjectIdentityV1>;
  openAiApiKey: string;
  openAiRealtimeModel: string;
  openAiRealtimeVoice: string;
  openAiAnalysisModel: string;
  conversationPresetName: ConversationPresetName;
  mockMemory: MockMemory;
  writeEvaluationArtifacts: boolean;
  evaluationArtifactDirectory: string;
  debugRealtimeEventLogs: boolean;
  debugServerVad: boolean;
  debugSimplePrompt: boolean;
  debugDisableBargeIn: boolean;
  maxCallDurationMs: number;
  postCallAnalysisEnabled: boolean;
  observationHandoff?: {
    apiUrl: string;
    ingestKey: string;
    defaultIdentity?: SubjectIdentityV1;
  };
  familyContextApi?: {
    apiUrl: string;
    apiToken: string;
  };
  familyCareSettingsApi?: {
    apiUrl: string;
    apiToken: string;
  };
  databasePath: string;
  dataService?: { baseUrl: string; apiKey: string };
  storageSecurity: SensitiveDataCipherConfig;
  retention: {
    conversationDays: number;
    deadLetterDays: number;
    sweepIntervalMs: number;
  };
  deliveryOutbox: {
    maxAttempts: number;
    baseDelayMs: number;
    maxDelayMs: number;
    pollIntervalMs: number;
    batchSize: number;
  };
  familyApiToken?: string;
  deviceAuthToken?: string;
  systemErrorAudioPath?: string;
  googleClientIds: readonly string[];
  testControl?: { apiToken: string };
  identitySyncToken?: string;
  outboundCalling?: { accountSid: string; fromNumber: string; triggerToken: string; maxConcurrent: number; maxAttempts: number; timezone: string; allowedStartHour: number; allowedEndHour: number };
}

export class ConfigurationError extends Error {
  constructor(variableNames: readonly string[]) {
    super(`Invalid configuration: ${variableNames.join(", ")}`);
    this.name = "ConfigurationError";
  }
}

function storageConfiguration(
  value: z.infer<typeof storageEnvironmentSchema>,
): SensitiveDataCipherConfig {
  return {
    ...(value.DATA_ENCRYPTION_KEY
      ? { encryptionKey: value.DATA_ENCRYPTION_KEY }
      : {}),
    allowPlaintextStorage:
      value.TSUNAGU_ALLOW_PLAINTEXT_STORAGE === "true",
    allowLegacyPlaintextRead:
      value.TSUNAGU_ALLOW_LEGACY_PLAINTEXT_READ === "true",
  };
}

export function loadStorageSecurityConfig(
  environment: NodeJS.ProcessEnv = process.env,
): SensitiveDataCipherConfig {
  const result = storageEnvironmentSchema.safeParse(environment);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))]
      .sort();
    throw new ConfigurationError(names);
  }
  return storageConfiguration(result.data);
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

  const defaultIdentity = result.data.TSUNAGU_FAMILY_ID
    && result.data.TSUNAGU_PERSON_ID
    ? {
        family_id: result.data.TSUNAGU_FAMILY_ID,
        person_id: result.data.TSUNAGU_PERSON_ID,
      }
    : undefined;
  const participantIdentities = new Map<string, SubjectIdentityV1>();
  if (defaultIdentity) {
    for (const phoneNumber of allowedPhoneNumbers) {
      participantIdentities.set(phoneNumber, defaultIdentity);
    }
  }
  if (result.data.TSUNAGU_PARTICIPANT_MAP_JSON) {
    const participantIdentitySchema = z.object({
      family_id: z.string().uuid(),
      person_id: z.string().uuid(),
    }).strict();
    try {
      const parsed = z.record(z.string(), participantIdentitySchema).parse(
        JSON.parse(result.data.TSUNAGU_PARTICIPANT_MAP_JSON),
      );
      for (const [phoneNumber, identity] of Object.entries(parsed)) {
        if (
          !e164PhoneNumber.safeParse(phoneNumber).success
          || !allowedPhoneNumbers.has(phoneNumber)
        ) {
          throw new Error("participant mapping is outside the allowlist");
        }
        participantIdentities.set(phoneNumber, identity);
      }
    } catch {
      throw new ConfigurationError(["TSUNAGU_PARTICIPANT_MAP_JSON"]);
    }
  }
  if (
    result.data.TSUNAGU_POST_CALL_ANALYSIS_ENABLED === "true"
    && [...allowedPhoneNumbers].some(
      (phoneNumber) => !participantIdentities.has(phoneNumber),
    )
    && !result.data.GOOGLE_CLIENT_IDS
  ) {
    throw new ConfigurationError(["TSUNAGU_PARTICIPANT_MAP_JSON"]);
  }

  return {
    host: result.data.HOST,
    port: result.data.PORT,
    publicBaseUrl: result.data.PUBLIC_BASE_URL.replace(/\/$/, ""),
    twilioAuthToken: result.data.TWILIO_AUTH_TOKEN,
    allowedPhoneNumbers,
    participantIdentities,
    openAiApiKey: result.data.OPENAI_API_KEY,
    openAiRealtimeModel: result.data.OPENAI_REALTIME_MODEL,
    openAiRealtimeVoice: result.data.OPENAI_REALTIME_VOICE,
    openAiAnalysisModel: result.data.OPENAI_ANALYSIS_MODEL,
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
    postCallAnalysisEnabled:
      result.data.TSUNAGU_POST_CALL_ANALYSIS_ENABLED === "true",
    databasePath: result.data.DATABASE_PATH,
    ...(result.data.TSUNAGU_DATA_API_URL && result.data.TSUNAGU_DATA_API_KEY
      ? {
          dataService: {
            baseUrl: result.data.TSUNAGU_DATA_API_URL,
            apiKey: result.data.TSUNAGU_DATA_API_KEY,
          },
        }
      : {}),
    storageSecurity: storageConfiguration(result.data),
    retention: {
      conversationDays:
        result.data.TSUNAGU_CONVERSATION_RETENTION_DAYS ?? 30,
      deadLetterDays:
        result.data.TSUNAGU_DEAD_LETTER_RETENTION_DAYS ?? 30,
      sweepIntervalMs: result.data.TSUNAGU_RETENTION_SWEEP_INTERVAL_MS,
    },
    deliveryOutbox: {
      maxAttempts: result.data.TSUNAGU_DELIVERY_OUTBOX_MAX_ATTEMPTS,
      baseDelayMs: result.data.TSUNAGU_DELIVERY_OUTBOX_BASE_DELAY_MS,
      maxDelayMs: result.data.TSUNAGU_DELIVERY_OUTBOX_MAX_DELAY_MS,
      pollIntervalMs: result.data.TSUNAGU_DELIVERY_OUTBOX_POLL_INTERVAL_MS,
      batchSize: result.data.TSUNAGU_DELIVERY_OUTBOX_BATCH_SIZE,
    },
    ...(result.data.FAMILY_API_TOKEN
      ? { familyApiToken: result.data.FAMILY_API_TOKEN }
      : {}),
    ...(result.data.DEVICE_AUTH_TOKEN
      ? { deviceAuthToken: result.data.DEVICE_AUTH_TOKEN }
      : {}),
    googleClientIds: result.data.GOOGLE_CLIENT_IDS
      ?.split(",").map((value) => value.trim()).filter(Boolean) ?? [],
    ...(result.data.TSUNAGU_TEST_CONTROL_ENABLED === "true"
        && result.data.TSUNAGU_TEST_CONTROL_TOKEN
      ? { testControl: { apiToken: result.data.TSUNAGU_TEST_CONTROL_TOKEN } }
      : {}),
    ...(result.data.TSUNAGU_IDENTITY_SYNC_TOKEN
      ? { identitySyncToken: result.data.TSUNAGU_IDENTITY_SYNC_TOKEN }
      : {}),
    ...(result.data.SYSTEM_ERROR_AUDIO_PATH ? { systemErrorAudioPath: result.data.SYSTEM_ERROR_AUDIO_PATH } : {}),
    ...(result.data.TSUNAGU_OUTBOUND_CALLING_ENABLED === "true" && result.data.TWILIO_ACCOUNT_SID && result.data.TWILIO_FROM_NUMBER && result.data.TSUNAGU_OUTBOUND_TRIGGER_TOKEN ? { outboundCalling: {
      accountSid: result.data.TWILIO_ACCOUNT_SID, fromNumber: result.data.TWILIO_FROM_NUMBER, triggerToken: result.data.TSUNAGU_OUTBOUND_TRIGGER_TOKEN,
      maxConcurrent: result.data.TSUNAGU_OUTBOUND_MAX_CONCURRENT, maxAttempts: result.data.TSUNAGU_OUTBOUND_MAX_ATTEMPTS,
      timezone: result.data.TSUNAGU_OUTBOUND_TIMEZONE, allowedStartHour: result.data.TSUNAGU_OUTBOUND_ALLOWED_START_HOUR, allowedEndHour: result.data.TSUNAGU_OUTBOUND_ALLOWED_END_HOUR,
    }} : {}),
    ...(result.data.TSUNAGU_OBSERVATION_API_URL
      && result.data.TSUNAGU_OBSERVATION_INGEST_KEY
      ? {
          observationHandoff: {
            apiUrl: result.data.TSUNAGU_OBSERVATION_API_URL,
            ingestKey: result.data.TSUNAGU_OBSERVATION_INGEST_KEY,
            ...(defaultIdentity ? { defaultIdentity } : {}),
          },
          familyContextApi: {
            apiUrl: new URL(
              "/api/internal/family-conversation-context",
              result.data.TSUNAGU_OBSERVATION_API_URL,
            ).toString(),
            apiToken: result.data.TSUNAGU_OBSERVATION_INGEST_KEY,
          },
          familyCareSettingsApi: {
            apiUrl: new URL(
              "/api/internal/family-care-settings",
              result.data.TSUNAGU_OBSERVATION_API_URL,
            ).toString(),
            apiToken: result.data.TSUNAGU_OBSERVATION_INGEST_KEY,
          },
        }
      : {}),
  };
}

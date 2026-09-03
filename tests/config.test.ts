import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  ConfigurationError,
  loadVoiceGatewayConfig,
} from "../apps/voice-gateway/src/config.js";

const requiredEnvironment: NodeJS.ProcessEnv = {
  NODE_ENV: "test",
  TSUNAGU_ALLOW_PLAINTEXT_STORAGE: "true",
  PUBLIC_BASE_URL: "https://voice.example.test",
  TWILIO_AUTH_TOKEN: "test-token",
  TWILIO_ALLOWED_PHONE_NUMBERS: "+815000000001",
  OPENAI_API_KEY: "test-openai-key",
};

describe("Voice Gateway conversation configuration", () => {
  it("defaults to A_STANDARD, the PoC memory, and a 330 second deadline", () => {
    const config = loadVoiceGatewayConfig(requiredEnvironment);

    expect(config.conversationPresetName).toBe("A_STANDARD");
    expect(config.maxCallDurationMs).toBe(330_000);
    expect(config.mockMemory).toMatchObject({
      display_name: "みつこさん",
      recent_topics: ["庭でトマトを育てている"],
    });
    expect(config.deliveryOutbox).toEqual({
      maxAttempts: 10,
      baseDelayMs: 1_000,
      maxDelayMs: 300_000,
      pollIntervalMs: 5_000,
      batchSize: 25,
    });
    expect(config.storageSecurity).toEqual({
      allowPlaintextStorage: true,
      allowLegacyPlaintextRead: false,
    });
    expect(config.retention).toEqual({
      conversationDays: 30,
      deadLetterDays: 30,
      sweepIntervalMs: 21_600_000,
    });
  });

  it("requires encryption and explicit retention in production", () => {
    const production = {
      ...requiredEnvironment,
      NODE_ENV: "production",
      TSUNAGU_ALLOW_PLAINTEXT_STORAGE: "false",
    };
    expect(() => loadVoiceGatewayConfig(production)).toThrowError(
      new ConfigurationError([
        "DATA_ENCRYPTION_KEY",
        "TSUNAGU_CONVERSATION_RETENTION_DAYS",
        "TSUNAGU_DEAD_LETTER_RETENTION_DAYS",
      ]),
    );

    const key = randomBytes(32).toString("base64");
    const config = loadVoiceGatewayConfig({
      ...production,
      DATA_ENCRYPTION_KEY: key,
      TSUNAGU_CONVERSATION_RETENTION_DAYS: "45",
      TSUNAGU_DEAD_LETTER_RETENTION_DAYS: "14",
      TSUNAGU_RETENTION_SWEEP_INTERVAL_MS: "3600000",
    });
    expect(config.storageSecurity).toMatchObject({
      encryptionKey: key,
      allowPlaintextStorage: false,
    });
    expect(config.retention).toEqual({
      conversationDays: 45,
      deadLetterDays: 14,
      sweepIntervalMs: 3_600_000,
    });
  });

  it("allows plaintext outside production only through an explicit flag", () => {
    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_ALLOW_PLAINTEXT_STORAGE: undefined,
    })).toThrowError(
      new ConfigurationError(["TSUNAGU_ALLOW_PLAINTEXT_STORAGE"]),
    );
    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      NODE_ENV: "production",
      DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      TSUNAGU_ALLOW_PLAINTEXT_STORAGE: "true",
      TSUNAGU_CONVERSATION_RETENTION_DAYS: "30",
      TSUNAGU_DEAD_LETTER_RETENTION_DAYS: "30",
    })).toThrowError(
      new ConfigurationError(["TSUNAGU_ALLOW_PLAINTEXT_STORAGE"]),
    );
  });

  it("rejects malformed encryption keys and retention values", () => {
    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      DATA_ENCRYPTION_KEY: "not-a-32-byte-key",
    })).toThrowError(new ConfigurationError(["DATA_ENCRYPTION_KEY"]));
    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_CONVERSATION_RETENTION_DAYS: "0",
    })).toThrowError(
      new ConfigurationError(["TSUNAGU_CONVERSATION_RETENTION_DAYS"]),
    );
  });

  it("validates delivery Outbox retry settings", () => {
    const config = loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_DELIVERY_OUTBOX_MAX_ATTEMPTS: "4",
      TSUNAGU_DELIVERY_OUTBOX_BASE_DELAY_MS: "500",
      TSUNAGU_DELIVERY_OUTBOX_MAX_DELAY_MS: "5000",
      TSUNAGU_DELIVERY_OUTBOX_POLL_INTERVAL_MS: "750",
      TSUNAGU_DELIVERY_OUTBOX_BATCH_SIZE: "12",
    });
    expect(config.deliveryOutbox).toEqual({
      maxAttempts: 4,
      baseDelayMs: 500,
      maxDelayMs: 5_000,
      pollIntervalMs: 750,
      batchSize: 12,
    });

    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_DELIVERY_OUTBOX_BASE_DELAY_MS: "6000",
      TSUNAGU_DELIVERY_OUTBOX_MAX_DELAY_MS: "5000",
    })).toThrowError(
      new ConfigurationError(["TSUNAGU_DELIVERY_OUTBOX_BASE_DELAY_MS"]),
    );
  });

  it("accepts Render's public bind address and injected port", () => {
    const config = loadVoiceGatewayConfig({
      ...requiredEnvironment,
      HOST: "0.0.0.0",
      PORT: "10000",
      DATABASE_PATH: "/opt/render/project/src/data/tsunagu.db",
    });

    expect(config.host).toBe("0.0.0.0");
    expect(config.port).toBe(10_000);
    expect(config.databasePath).toBe(
      "/opt/render/project/src/data/tsunagu.db",
    );
  });

  it("switches presets and accepts a validated mock memory JSON", () => {
    const config = loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_CONVERSATION_PRESET: "B_SLOW_PATIENT",
      TSUNAGU_MOCK_MEMORY_JSON: JSON.stringify({
        display_name: "テストさん",
        recent_topics: [],
        hobbies: ["読書"],
        routine: [],
      }),
    });

    expect(config.conversationPresetName).toBe("B_SLOW_PATIENT");
    expect(config.mockMemory.hobbies).toEqual(["読書"]);
  });

  it("accepts the A_STANDARD low-eagerness debug preset", () => {
    const config = loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_CONVERSATION_PRESET: "DEBUG_A_LOW_EAGERNESS",
    });

    expect(config.conversationPresetName).toBe("DEBUG_A_LOW_EAGERNESS");
  });

  it("enables the device stream only with a sufficiently long token", () => {
    const token = "test-device-token-at-least-32-chars";
    expect(loadVoiceGatewayConfig({
      ...requiredEnvironment,
      DEVICE_AUTH_TOKEN: token,
    }).deviceAuthToken).toBe(token);
    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      DEVICE_AUTH_TOKEN: "too-short",
    })).toThrowError(new ConfigurationError(["DEVICE_AUTH_TOKEN"]));
  });

  it("fails closed for malformed memory instead of injecting it into a prompt", () => {
    expect(() =>
      loadVoiceGatewayConfig({
        ...requiredEnvironment,
        TSUNAGU_MOCK_MEMORY_JSON: "not-json",
      }),
    ).toThrowError(
      new ConfigurationError(["TSUNAGU_MOCK_MEMORY_JSON"]),
    );
  });

  it("enables Observation handoff only when all identity and credential values are valid", () => {
    const config = loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_OBSERVATION_API_URL:
        "https://family.example.test/api/internal/observations",
      TSUNAGU_OBSERVATION_INGEST_KEY: "x".repeat(32),
      TSUNAGU_FAMILY_ID: "00000000-0000-4000-8000-000000000010",
      TSUNAGU_PERSON_ID: "00000000-0000-4000-8000-000000000011",
    });

    expect(config.observationHandoff).toMatchObject({
      apiUrl: "https://family.example.test/api/internal/observations",
      defaultIdentity: {
        family_id: "00000000-0000-4000-8000-000000000010",
        person_id: "00000000-0000-4000-8000-000000000011",
      },
    });
    expect(config.familyContextApi).toMatchObject({
      apiUrl:
        "https://family.example.test/api/internal/family-conversation-context",
      apiToken: "x".repeat(32),
    });
    expect(config.familyCareSettingsApi).toMatchObject({
      apiUrl:
        "https://family.example.test/api/internal/family-care-settings",
      apiToken: "x".repeat(32),
    });
    expect(config.participantIdentities.get("+815000000001")).toEqual({
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    });
  });

  it("rejects partially configured Observation handoff", () => {
    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_OBSERVATION_API_URL:
        "https://family.example.test/api/internal/observations",
    })).toThrowError(new ConfigurationError(["TSUNAGU_OBSERVATION_API_URL"]));
  });

  it("rejects credentials embedded in externally used URL configuration", () => {
    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      PUBLIC_BASE_URL: "https://user:secret@voice.example.test",
    })).toThrowError(new ConfigurationError(["PUBLIC_BASE_URL"]));

    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_OBSERVATION_API_URL:
        "https://user:secret@family.example.test/api/internal/observations",
      TSUNAGU_OBSERVATION_INGEST_KEY: "x".repeat(32),
    })).toThrowError(new ConfigurationError(["TSUNAGU_OBSERVATION_API_URL"]));
  });

  it("enables test controls only outside production with a separate token", () => {
    const testConfig = loadVoiceGatewayConfig({
      ...requiredEnvironment,
      GOOGLE_CLIENT_IDS: "client-a,client-b",
      TSUNAGU_TEST_CONTROL_ENABLED: "true",
      TSUNAGU_TEST_CONTROL_TOKEN: "test-control-token-at-least-32-characters",
    });
    expect(testConfig.googleClientIds).toEqual(["client-a", "client-b"]);
    expect(testConfig.testControl).toBeDefined();
    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      NODE_ENV: "production",
      DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      TSUNAGU_ALLOW_PLAINTEXT_STORAGE: "false",
      TSUNAGU_CONVERSATION_RETENTION_DAYS: "30",
      TSUNAGU_DEAD_LETTER_RETENTION_DAYS: "30",
      TSUNAGU_TEST_CONTROL_ENABLED: "true",
      TSUNAGU_TEST_CONTROL_TOKEN: "test-control-token-at-least-32-characters",
    })).toThrowError(new ConfigurationError(["TSUNAGU_TEST_CONTROL_ENABLED"]));
  });

  it("configures the remote analysis data service as an authenticated pair", () => {
    const config = loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_DATA_API_URL: "https://data.example.test",
      TSUNAGU_DATA_API_KEY: "d".repeat(32),
    });
    expect(config.dataService).toEqual({
      baseUrl: "https://data.example.test",
      apiKey: "d".repeat(32),
    });
    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_DATA_API_URL: "https://data.example.test",
    })).toThrowError(new ConfigurationError(["TSUNAGU_DATA_API_URL"]));
  });

  it("enables post-call analysis only with a complete Observation handoff", () => {
    const config = loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_OBSERVATION_API_URL:
        "https://family.example.test/api/internal/observations",
      TSUNAGU_OBSERVATION_INGEST_KEY: "x".repeat(32),
      TSUNAGU_FAMILY_ID: "00000000-0000-4000-8000-000000000010",
      TSUNAGU_PERSON_ID: "00000000-0000-4000-8000-000000000011",
      TSUNAGU_POST_CALL_ANALYSIS_ENABLED: "true",
    });

    expect(config.postCallAnalysisEnabled).toBe(true);
    expect(config.openAiAnalysisModel).toBe("gpt-4.1-mini");
  });

  it("rejects post-call analysis without an Observation destination", () => {
    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TSUNAGU_POST_CALL_ANALYSIS_ENABLED: "true",
    })).toThrowError(
      new ConfigurationError(["TSUNAGU_POST_CALL_ANALYSIS_ENABLED"]),
    );
  });

  it("maps each allowlisted phone number to its own family person", () => {
    const secondPhoneNumber = "+815000000002";
    const config = loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TWILIO_ALLOWED_PHONE_NUMBERS:
        `${requiredEnvironment.TWILIO_ALLOWED_PHONE_NUMBERS},${secondPhoneNumber}`,
      TSUNAGU_OBSERVATION_API_URL:
        "https://family.example.test/api/internal/observations",
      TSUNAGU_OBSERVATION_INGEST_KEY: "x".repeat(32),
      TSUNAGU_PARTICIPANT_MAP_JSON: JSON.stringify({
        "+815000000001": {
          family_id: "00000000-0000-4000-8000-000000000010",
          person_id: "00000000-0000-4000-8000-000000000011",
        },
        [secondPhoneNumber]: {
          family_id: "00000000-0000-4000-8000-000000000020",
          person_id: "00000000-0000-4000-8000-000000000021",
        },
      }),
      TSUNAGU_POST_CALL_ANALYSIS_ENABLED: "true",
    });

    expect(config.participantIdentities.get(secondPhoneNumber)).toEqual({
      family_id: "00000000-0000-4000-8000-000000000020",
      person_id: "00000000-0000-4000-8000-000000000021",
    });
    expect(config.observationHandoff?.defaultIdentity).toBeUndefined();
  });

  it("rejects post-call analysis when an allowlisted number has no identity", () => {
    expect(() => loadVoiceGatewayConfig({
      ...requiredEnvironment,
      TWILIO_ALLOWED_PHONE_NUMBERS: "+815000000001,+815000000002",
      TSUNAGU_OBSERVATION_API_URL:
        "https://family.example.test/api/internal/observations",
      TSUNAGU_OBSERVATION_INGEST_KEY: "x".repeat(32),
      TSUNAGU_PARTICIPANT_MAP_JSON: JSON.stringify({
        "+815000000001": {
          family_id: "00000000-0000-4000-8000-000000000010",
          person_id: "00000000-0000-4000-8000-000000000011",
        },
      }),
      TSUNAGU_POST_CALL_ANALYSIS_ENABLED: "true",
    })).toThrowError(new ConfigurationError(["TSUNAGU_PARTICIPANT_MAP_JSON"]));
  });
});

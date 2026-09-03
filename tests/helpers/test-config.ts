import type { VoiceGatewayConfig } from "../../apps/voice-gateway/src/config.js";
import { DEFAULT_MOCK_MEMORY } from "../../packages/conversation/src/tsunagu-conversation.js";

export function createTestConfig(): VoiceGatewayConfig {
  return {
    host: "127.0.0.1",
    port: 5_050,
    publicBaseUrl: "https://voice.example.test",
    twilioAuthToken: "test-token-never-used-outside-tests",
    allowedPhoneNumbers: new Set(["+815000000001"]),
    participantIdentities: new Map(),
    openAiApiKey: "test-openai-key",
    openAiRealtimeModel: "gpt-realtime-test",
    openAiRealtimeVoice: "marin",
    openAiAnalysisModel: "gpt-4.1-mini",
    conversationPresetName: "A_STANDARD",
    mockMemory: DEFAULT_MOCK_MEMORY,
    writeEvaluationArtifacts: false,
    evaluationArtifactDirectory: "artifacts/test-realtime-evaluations",
    debugRealtimeEventLogs: false,
    debugServerVad: false,
    debugSimplePrompt: false,
    debugDisableBargeIn: false,
    maxCallDurationMs: 330_000,
    postCallAnalysisEnabled: false,
    databasePath: "data/test.db",
    storageSecurity: {
      allowPlaintextStorage: true,
      allowLegacyPlaintextRead: false,
    },
    retention: {
      conversationDays: 30,
      deadLetterDays: 30,
      sweepIntervalMs: 21_600_000,
    },
    deliveryOutbox: {
      maxAttempts: 10,
      baseDelayMs: 1_000,
      maxDelayMs: 300_000,
      pollIntervalMs: 5_000,
      batchSize: 25,
    },
    deviceAuthToken: "test-device-token-at-least-32-chars",
    googleClientIds: [],
  };
}

import type { VoiceGatewayConfig } from "../../apps/voice-gateway/src/config.js";

export function createTestConfig(): VoiceGatewayConfig {
  return {
    host: "127.0.0.1",
    port: 5_050,
    publicBaseUrl: "https://voice.example.test",
    twilioAuthToken: "test-token-never-used-outside-tests",
    allowedPhoneNumbers: new Set(["+815000000001"]),
    openAiApiKey: "test-openai-key",
    openAiRealtimeModel: "gpt-realtime-test",
  openAiRealtimeVoice: "marin",
  openAiTranscriptionModel: "gpt-4o-mini-transcribe",
    openAiAnalysisModel: "gpt-5-mini",
    autoAnalyzeTranscripts: false,
    maxCallDurationMs: 180_000,
    databasePath: "data/test.db",
    familyJwtIssuer: "tsunagu-family-auth",
    familyJwtAudience: "tsunagu-voice-family-api",
  };
}

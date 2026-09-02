import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ConfigurationError, loadVoiceGatewayConfig } from "../apps/voice-gateway/src/config.js";

const baseEnvironment = {
  PUBLIC_BASE_URL: "https://voice.example.test",
  TWILIO_AUTH_TOKEN: "test-token",
  TWILIO_ALLOWED_PHONE_NUMBERS: "+815000000001",
  OPENAI_API_KEY: "test-openai-key",
};

describe("production configuration", () => {
  it("fails closed when production security settings are missing", () => {
    expect(() => loadVoiceGatewayConfig({ ...baseEnvironment, NODE_ENV: "production" }))
      .toThrow(ConfigurationError);
    try {
      loadVoiceGatewayConfig({ ...baseEnvironment, NODE_ENV: "production" });
    } catch (error) {
      expect(String(error)).toContain("DATA_ENCRYPTION_KEY");
      expect(String(error)).toContain("FAMILY_JWT_PUBLIC_KEY");
      expect(String(error)).toContain("SAFE_FALLBACK_AUDIO_PATH");
    }
  });

  it("accepts production only when required controls are configured", () => {
    const config = loadVoiceGatewayConfig({
      ...baseEnvironment,
      NODE_ENV: "production",
      DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      PHONE_IDENTITY_HMAC_SECRET: "production-phone-hmac-secret-at-least-32-chars",
      FAMILY_JWT_PUBLIC_KEY: "test-public-key-placeholder",
      SAFE_FALLBACK_AUDIO_PATH: "assets/safe-fallback.ulaw",
      EMERGENCY_GUIDANCE_AUDIO_PATH: "assets/emergency-guidance.ulaw",
      SYSTEM_ERROR_AUDIO_PATH: "assets/system-error.ulaw",
      AUTO_ANALYZE_TRANSCRIPTS: "true",
    });
    expect(config.autoAnalyzeTranscripts).toBe(true);
    expect(config.familyJwtSecret).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";

import {
  ConfigurationError,
  loadVoiceGatewayConfig,
} from "../apps/voice-gateway/src/config.js";

const requiredEnvironment: NodeJS.ProcessEnv = {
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
});

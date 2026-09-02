import { describe, expect, it } from "vitest";

import { loadBrowserRealtimeConfig } from "../../apps/voice-gateway/src/config.js";

describe("loadBrowserRealtimeConfig", () => {
  it("uses Render's PORT and binds to all interfaces when HOST is unset", () => {
    const config = loadBrowserRealtimeConfig({
      OPENAI_API_KEY: "test-openai-key",
      PORT: "10000",
    });

    expect(config.host).toBe("0.0.0.0");
    expect(config.port).toBe(10_000);
  });
});

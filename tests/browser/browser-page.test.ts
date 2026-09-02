import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildVoiceGateway } from "../../apps/voice-gateway/src/server.js";
import { createTestConfig } from "../helpers/test-config.js";

describe("Browser voice UI", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it("clears a transient error when a user transcription completes", async () => {
    app = await buildVoiceGateway(createTestConfig());

    const response = await app.inject({ method: "GET", url: "/browser" });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('if (message.type === "error") {');
    expect(response.body).toContain('setError(message.message || "接続エラーが発生しました");');
    const transcriptionHandlerIndex = response.body.indexOf('if (message.type === "transcript_turn") {');
    const userTranscriptIndex = response.body.indexOf('if (message.speaker === "user") {', transcriptionHandlerIndex);

    expect(userTranscriptIndex).toBeGreaterThan(transcriptionHandlerIndex);
    expect(response.body.indexOf('setError("");', userTranscriptIndex)).toBeGreaterThan(userTranscriptIndex);
  });

  it("does not clear errors for non-user transcript updates", async () => {
    app = await buildVoiceGateway(createTestConfig());

    const response = await app.inject({ method: "GET", url: "/browser" });

    expect(response.body).not.toContain('if (message.speaker === "assistant") {\n              setError("");');
  });
});

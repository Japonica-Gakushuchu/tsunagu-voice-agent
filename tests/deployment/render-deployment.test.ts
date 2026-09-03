import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { buildVoiceGateway } from "../../apps/voice-gateway/src/server.js";
import { createTestConfig } from "../helpers/test-config.js";

const blueprint = readFileSync(resolve(process.cwd(), "render.yaml"), "utf8");

describe("Render deployment", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it("binds the hosted gateway to Render's network and injected port", () => {
    expect(blueprint).toContain("value: 0.0.0.0");
    expect(blueprint).not.toMatch(/- key: PORT\s/);
    expect(blueprint).toContain("startCommand: npm start");
  });

  it("keeps SQLite under the attached persistent disk", () => {
    expect(blueprint).toContain("mountPath: /opt/render/project/src/data");
    expect(blueprint).toContain(
      "value: /opt/render/project/src/data/tsunagu.db",
    );
    expect(blueprint).toContain("numInstances: 1");
    expect(blueprint).not.toContain("plan: free");
  });

  it("prompts for every required production credential", () => {
    const protectedSettings = [
      "PUBLIC_BASE_URL",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_ALLOWED_PHONE_NUMBERS",
      "OPENAI_API_KEY",
      "DATA_ENCRYPTION_KEY",
      "TSUNAGU_OBSERVATION_INGEST_KEY",
      "TSUNAGU_PARTICIPANT_MAP_JSON",
    ];

    for (const key of protectedSettings) {
      expect(blueprint).toMatch(
        new RegExp(`- key: ${key}\\r?\\n\\s+sync: false`),
      );
    }
  });

  it("fails closed with encrypted storage and explicit production retention", () => {
    expect(blueprint).toMatch(/- key: NODE_ENV\r?\n\s+value: production/);
    expect(blueprint).toMatch(
      /- key: TSUNAGU_ALLOW_PLAINTEXT_STORAGE\r?\n\s+value: "false"/,
    );
    expect(blueprint).toMatch(
      /- key: TSUNAGU_ALLOW_LEGACY_PLAINTEXT_READ\r?\n\s+value: "false"/,
    );
    expect(blueprint).toContain("TSUNAGU_CONVERSATION_RETENTION_DAYS");
    expect(blueprint).toContain("TSUNAGU_DEAD_LETTER_RETENTION_DAYS");
  });

  it("serves the configured liveness endpoint", async () => {
    app = await buildVoiceGateway(createTestConfig());
    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    expect(blueprint).toContain("healthCheckPath: /health");
  });
});

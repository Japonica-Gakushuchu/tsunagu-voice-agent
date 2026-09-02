import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import type { SafeLogger } from "../../apps/voice-gateway/src/observability/safe-logger.js";
import { registerConfidentialErrorHandling } from "../../apps/voice-gateway/src/security/confidential-error-handler.js";

describe("confidential API error handling", () => {
  it("does not expose database or conversation details in a server failure", async () => {
    const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
    const app = Fastify({ logger: false });
    registerConfidentialErrorHandling(app, logger);
    app.get("/failure", async () => {
      throw new Error("SQLITE_ERROR SELECT transcript FROM conversations at D:\\data\\tsunagu.db: secret conversation");
    });

    const response = await app.inject({ method: "GET", url: "/failure" });
    const body = response.json();

    expect(response.statusCode).toBe(503);
    expect(body).toEqual({
      error: "temporarily_unavailable",
      message: "一時的な問題が発生しました。時間をおいて再度お試しください。",
      request_id: expect.any(String),
    });
    expect(response.body).not.toContain("SQLITE");
    expect(response.body).not.toContain("tsunagu.db");
    expect(response.body).not.toContain("secret conversation");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(logger.error).toHaveBeenCalledWith("api_request_failed", {
      requestId: body.request_id,
      reason: "internal_error",
    });
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("SQLITE");
    await app.close();
  });

  it("returns a fixed message and request ID for unknown routes", async () => {
    const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
    const app = Fastify({ logger: false });
    registerConfidentialErrorHandling(app, logger);

    const response = await app.inject({ method: "GET", url: "/unknown" });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      error: "not_found",
      message: "対象が見つかりません。",
      request_id: expect.any(String),
    });
    await app.close();
  });
});

import type { FastifyInstance } from "fastify";
import type { SafeLogger } from "../observability/safe-logger.js";

type PublicErrorCode =
  | "invalid_request"
  | "not_found"
  | "payload_too_large"
  | "rate_limited"
  | "temporarily_unavailable";

const PUBLIC_MESSAGES: Record<PublicErrorCode, string> = {
  invalid_request: "入力内容を確認してください。",
  not_found: "対象が見つかりません。",
  payload_too_large: "送信内容が大きすぎます。",
  rate_limited: "操作が集中しています。しばらくしてから再度お試しください。",
  temporarily_unavailable: "一時的な問題が発生しました。時間をおいて再度お試しください。",
};

function publicError(statusCode: number): { statusCode: number; code: PublicErrorCode } {
  if (statusCode === 400) return { statusCode, code: "invalid_request" };
  if (statusCode === 404 || statusCode === 405) return { statusCode, code: "not_found" };
  if (statusCode === 413) return { statusCode, code: "payload_too_large" };
  if (statusCode === 429) return { statusCode, code: "rate_limited" };
  return { statusCode: 503, code: "temporarily_unavailable" };
}

/**
 * Prevents database, provider and validation exception details from crossing the API boundary.
 * The original error object is intentionally neither serialized nor logged here.
 */
export function registerConfidentialErrorHandling(app: FastifyInstance, logger: SafeLogger): void {
  app.addHook("onSend", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    reply.header("pragma", "no-cache");
    reply.header("x-content-type-options", "nosniff");
  });

  app.setNotFoundHandler(async (request, reply) => {
    return reply.code(404).send({
      error: "not_found",
      message: PUBLIC_MESSAGES.not_found,
      request_id: request.id,
    });
  });

  app.setErrorHandler(async (error, request, reply) => {
    const errorStatusCode = typeof error === "object" && error !== null && "statusCode" in error
      && typeof error.statusCode === "number"
      ? error.statusCode
      : 500;
    const status = publicError(errorStatusCode);
    if (status.statusCode >= 500) {
      logger.error("api_request_failed", { requestId: request.id, reason: "internal_error" });
    }
    if (reply.sent) return;
    return reply.code(status.statusCode).send({
      error: status.code,
      message: PUBLIC_MESSAGES[status.code],
      request_id: request.id,
    });
  });
}

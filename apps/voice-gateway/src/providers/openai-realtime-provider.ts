import WebSocket, { type ClientOptions, type RawData } from "ws";

import type {
  RealtimeProviderEvent,
  RealtimeProviderErrorCode,
  RealtimeProviderErrorDetails,
  RealtimeProviderErrorParam,
  RealtimeProviderErrorType,
  RealtimeProviderEventListener,
  RealtimeProviderSession,
} from "./realtime-provider.js";

export interface OpenAiRealtimeProviderConfig {
  apiKey: string;
  model: string;
  voice: string;
}

interface RealtimeWebSocket {
  readonly readyState: number;
  on(event: "open", listener: () => void): this;
  on(event: "error", listener: () => void): this;
  on(event: "message", listener: (data: RawData) => void): this;
  on(event: "close", listener: () => void): this;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
}

export type RealtimeWebSocketFactory = (
  url: URL,
  options: ClientOptions,
) => RealtimeWebSocket;

export interface OpenAiRealtimeProviderDependencies {
  createWebSocket?: RealtimeWebSocketFactory;
  connectionTimeoutMs?: number;
}

const SYSTEM_INSTRUCTIONS = `
あなたは「つなぐAI」というAIの話し相手です。日本語で、短く、ゆっくり、親しみやすく話してください。
質問攻めにせず、相手の話を遮らず、聞き取れないときは決めつけずに聞き返してください。
医療診断、病名の推定、治療指示、緊急通報、家族への自動連絡は行わないでください。
自分を人間、家族、医療従事者として表現しないでください。
`.trim();

type OpenAiServerEvent = {
  type?: unknown;
  delta?: unknown;
  error?: unknown;
};

const SAFE_ERROR_TYPES = new Set<RealtimeProviderErrorType>([
  "authentication_error",
  "connection_error",
  "connection_timeout",
  "invalid_request_error",
  "permission_error",
  "rate_limit_error",
  "server_error",
]);

const SAFE_ERROR_CODES = new Set<RealtimeProviderErrorCode>([
  "insufficient_quota",
  "invalid_api_key",
  "invalid_value",
  "missing_required_parameter",
  "model_not_found",
  "rate_limit_exceeded",
  "server_error",
  "unknown_parameter",
  "unsupported_value",
]);

const SAFE_ERROR_PARAMS = new Set<RealtimeProviderErrorParam>([
  "model",
  "session",
  "session.audio.input.format.type",
  "session.audio.input.turn_detection.create_response",
  "session.audio.input.turn_detection.interrupt_response",
  "session.audio.input.turn_detection.type",
  "session.audio.output.format.type",
  "session.audio.output.voice",
  "session.instructions",
  "session.model",
  "session.output_modalities",
  "session.type",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function selectAllowlistedValue<T extends string>(
  value: unknown,
  allowlist: ReadonlySet<T>,
): T | undefined {
  return typeof value === "string" && allowlist.has(value as T)
    ? (value as T)
    : undefined;
}

function extractSafeErrorDetails(error: unknown): RealtimeProviderErrorDetails {
  if (!isRecord(error)) return {};
  const errorType = selectAllowlistedValue(error.type, SAFE_ERROR_TYPES);
  const errorCode = selectAllowlistedValue(error.code, SAFE_ERROR_CODES);
  const errorParam = selectAllowlistedValue(error.param, SAFE_ERROR_PARAMS);
  return {
    ...(errorType === undefined ? {} : { errorType }),
    ...(errorCode === undefined ? {} : { errorCode }),
    ...(errorParam === undefined ? {} : { errorParam }),
  };
}

export class OpenAiRealtimeProvider implements RealtimeProviderSession {
  readonly #config: OpenAiRealtimeProviderConfig;
  readonly #createWebSocket: RealtimeWebSocketFactory;
  readonly #connectionTimeoutMs: number;
  readonly #listeners = new Set<RealtimeProviderEventListener>();
  #socket: RealtimeWebSocket | undefined;
  #closedIntentionally = false;

  constructor(
    config: OpenAiRealtimeProviderConfig,
    dependencies: OpenAiRealtimeProviderDependencies = {},
  ) {
    this.#config = config;
    this.#createWebSocket =
      dependencies.createWebSocket ??
      ((url, options) => new WebSocket(url, options));
    this.#connectionTimeoutMs = dependencies.connectionTimeoutMs ?? 10_000;
  }

  async connect(): Promise<void> {
    const url = new URL("wss://api.openai.com/v1/realtime");
    url.searchParams.set("model", this.#config.model);
    const socket = this.#createWebSocket(url, {
      headers: { Authorization: `Bearer ${this.#config.apiKey}` },
    });
    this.#socket = socket;

    await new Promise<void>((resolve, reject) => {
      let connectionSettled = false;
      const timeout = setTimeout(() => {
        if (connectionSettled) return;
        connectionSettled = true;
        this.#emit({
          type: "provider_error",
          errorType: "connection_timeout",
        });
        reject(new Error("Realtime provider connection timed out"));
      }, this.#connectionTimeoutMs);

      const resolveConnection = (): void => {
        if (connectionSettled) return;
        connectionSettled = true;
        clearTimeout(timeout);
        resolve();
      };

      const rejectConnection = (details: RealtimeProviderErrorDetails): void => {
        if (connectionSettled) {
          this.#emit({ type: "provider_error", ...details });
          return;
        }
        connectionSettled = true;
        clearTimeout(timeout);
        this.#emit({ type: "provider_error", ...details });
        reject(new Error("Realtime provider connection failed"));
      };

      socket.on("error", () =>
        rejectConnection({ errorType: "connection_error" }),
      );
      socket.on("message", (data) => {
        const result = this.#handleMessage(data.toString());
        if (result.type === "session_updated") {
          resolveConnection();
        } else if (result.type === "provider_error") {
          rejectConnection(result.details);
        }
      });
      socket.on("close", () => {
        if (this.#closedIntentionally) return;
        if (!connectionSettled) {
          rejectConnection({ errorType: "connection_error" });
        } else {
          this.#emit({ type: "provider_disconnected" });
        }
      });
      socket.on("open", () => {
        this.#send({
          type: "session.update",
          session: {
            type: "realtime",
            model: this.#config.model,
            output_modalities: ["audio"],
            audio: {
              input: {
                format: { type: "audio/pcmu" },
                turn_detection: {
                  type: "semantic_vad",
                  create_response: true,
                  interrupt_response: false,
                },
              },
              output: {
                format: { type: "audio/pcmu" },
                voice: this.#config.voice,
              },
            },
            instructions: SYSTEM_INSTRUCTIONS,
          },
        });
      });
    });
  }

  appendInputAudio(base64Audio: string): void {
    this.#send({ type: "input_audio_buffer.append", audio: base64Audio });
  }

  cancelResponse(): void {
    this.#send({ type: "response.cancel" });
  }

  onEvent(listener: RealtimeProviderEventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  close(): void {
    this.#closedIntentionally = true;
    const socket = this.#socket;
    if (socket?.readyState === WebSocket.CONNECTING) {
      socket.terminate();
    } else if (socket?.readyState === WebSocket.OPEN) {
      socket.close(1000, "gateway session ended");
    }
  }

  #send(event: object): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(event));
    }
  }

  #handleMessage(rawMessage: string):
    | { type: "handled" }
    | { type: "session_updated" }
    | { type: "provider_error"; details: RealtimeProviderErrorDetails } {
    let event: OpenAiServerEvent;
    try {
      event = JSON.parse(rawMessage) as OpenAiServerEvent;
    } catch {
      return {
        type: "provider_error",
        details: { errorType: "invalid_request_error" },
      };
    }

    if (event.type === "session.updated") {
      return { type: "session_updated" };
    } else if (
      event.type === "response.output_audio.delta" &&
      typeof event.delta === "string"
    ) {
      this.#emit({ type: "output_audio", payload: event.delta });
    } else if (event.type === "input_audio_buffer.speech_started") {
      this.#emit({ type: "input_speech_started" });
    } else if (event.type === "response.done") {
      this.#emit({ type: "response_finished" });
    } else if (event.type === "error") {
      return {
        type: "provider_error",
        details: extractSafeErrorDetails(event.error),
      };
    }
    return { type: "handled" };
  }

  #emit(event: RealtimeProviderEvent): void {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }
}

import WebSocket, { type ClientOptions, type RawData } from "ws";

import {
  buildDebugSimplePrompt,
  buildConversationResponseInstructions,
  buildTsunaguPrompt,
  type ConversationPreset,
  type MockMemory,
  type ConversationFollowUpTopic,
} from "../../../../packages/conversation/src/tsunagu-conversation.js";
import type {
  RealtimeProviderEvent,
  RealtimeProviderErrorCode,
  RealtimeProviderErrorDetails,
  RealtimeProviderErrorParam,
  RealtimeProviderErrorType,
  RealtimeProviderEventListener,
  RealtimeLifecycleEventType,
  RealtimeResponseStatus,
  RealtimeResponseStatusReason,
  RealtimeProviderSession,
  ConversationResponseContext,
} from "./realtime-provider.js";
import type { FamilyConversationContext } from "../family/family-conversation-context-client.js";

export interface OpenAiRealtimeProviderConfig {
  apiKey: string;
  model: string;
  voice: string;
  preset: ConversationPreset;
  memory: MockMemory;
  familyContext: readonly FamilyConversationContext[];
  followUpTopics?: readonly ConversationFollowUpTopic[];
  callSequenceNumber: number;
  debugRealtimeEventLogs: boolean;
  debugServerVad: boolean;
  debugSimplePrompt: boolean;
  audioFormat?: "pcmu" | "pcm24";
  manualTurnDetection?: boolean;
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

type OpenAiServerEvent = {
  type?: unknown;
  event_id?: unknown;
  delta?: unknown;
  transcript?: unknown;
  item_id?: unknown;
  response?: unknown;
  item?: unknown;
  error?: unknown;
};

const RESPONSE_STATUSES = new Set<RealtimeResponseStatus>([
  "completed",
  "cancelled",
  "failed",
  "incomplete",
]);

const RESPONSE_STATUS_REASONS = new Set<RealtimeResponseStatusReason>([
  "turn_detected",
  "client_cancelled",
  "max_output_tokens",
  "content_filter",
]);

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
  "session.audio.input.turn_detection.eagerness",
  "session.audio.input.turn_detection.interrupt_response",
  "session.audio.input.turn_detection.type",
  "session.audio.input.transcription.language",
  "session.audio.input.transcription.model",
  "session.audio.output.format.type",
  "session.audio.output.speed",
  "session.audio.output.voice",
  "session.instructions",
  "session.max_output_tokens",
  "session.model",
  "session.output_modalities",
  "session.reasoning.effort",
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
  #initialSessionAcknowledged = false;
  #greetingRequested = false;
  #activeResponse = false;
  #activeResponseId: string | undefined;
  #responseCancellationRequested = false;
  #responseCancellationSent = false;
  #cancellationSequence = 0;
  readonly #recoverableCancellationEventIds = new Set<string>();
  #responseAudioDeltaLogged = false;
  #inputAudioAppendCount = 0;
  #conversationItemSequence = 0;
  readonly #assistantTranscriptItemIds = new Set<string>();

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
        const turnDetection = this.#config.manualTurnDetection
          ? null
          : this.#config.debugServerVad
          ? {
              type: "server_vad",
              create_response: false,
              interrupt_response: false,
            }
          : {
              type: "semantic_vad",
              eagerness: this.#config.preset.semanticVadEagerness,
              create_response: false,
              interrupt_response: false,
            };
        this.#send({
          type: "session.update",
          session: {
            type: "realtime",
            model: this.#config.model,
            output_modalities: ["audio"],
            audio: {
              input: {
                format: this.#audioFormat(),
                transcription: {
                  model: "gpt-transcribe",
                  language: "ja",
                },
                turn_detection: turnDetection,
              },
              output: {
                format: this.#audioFormat(),
                voice: this.#config.voice,
                speed: this.#config.preset.audioOutputSpeed,
              },
            },
            instructions: this.#config.debugSimplePrompt
              ? buildDebugSimplePrompt()
              : buildTsunaguPrompt({
                  preset: this.#config.preset,
                  memory: this.#config.memory,
                  familyContext: this.#config.familyContext,
                  followUpTopics: this.#config.followUpTopics ?? [],
                  callSequenceNumber: this.#config.callSequenceNumber,
                }),
            max_output_tokens: this.#config.preset.maxOutputTokens,
            reasoning: { effort: "low" },
          },
        });
      });
    });
  }

  startConversation(): void {
    if (this.#greetingRequested || this.#activeResponse) return;
    if (!this.#sendResponseCreate({
      type: "response.create",
      response: {
        output_modalities: ["audio"],
        instructions: this.#config.callSequenceNumber === 1
          ? "明るく落ち着いた親しみのある声色で、Greetingとして「こんにちは。ご家族からお願いされている、AIのミモリアです。今日は少しお話ししませんか？」とだけ話す。長い機能説明や追加の自己紹介をしない。"
          : "明るく落ち着いた親しみのある声色で、Greetingとして「こんにちは、ミモリアです。今日はどんな一日でしたか？」とだけ話す。長いAI説明や追加の自己紹介をしない。",
      },
    })) return;
    this.#greetingRequested = true;
  }

  requestResponse(context: ConversationResponseContext): boolean {
    return this.#sendResponseCreate({
      type: "response.create",
      response: {
        output_modalities: ["audio"],
        instructions: buildConversationResponseInstructions(
          context.goalState,
          context.endingAction,
        ),
      },
    });
  }

  requestBackchannel(): boolean {
    return this.#sendResponseCreate({
      type: "response.create",
      response: {
        conversation: "none",
        input: [],
        metadata: { purpose: "backchannel" },
        output_modalities: ["audio"],
        instructions:
          "日本語で、ごく短い相槌を1つだけ話す。「うんうん」「はい」「ええ」のいずれかだけにする。質問、要約、回答、話題の追加はしない。",
      },
    });
  }

  #sendResponseCreate(event: Record<string, unknown>): boolean {
    if (this.#activeResponse || !this.#send(event)) return false;
    this.#activeResponse = true;
    this.#activeResponseId = undefined;
    this.#responseCancellationRequested = false;
    this.#responseCancellationSent = false;
    return true;
  }

  activateClosing(): void {
    this.#send({
      type: "session.update",
      session: {
        type: "realtime",
        instructions: buildTsunaguPrompt({
          preset: this.#config.preset,
          memory: this.#config.memory,
          familyContext: this.#config.familyContext,
          followUpTopics: this.#config.followUpTopics ?? [],
          callSequenceNumber: this.#config.callSequenceNumber,
          closingRequested: true,
        }),
      },
    });
  }

  resumeConversation(): void {
    this.#send({
      type: "session.update",
      session: {
        type: "realtime",
        instructions: buildTsunaguPrompt({
          preset: this.#config.preset,
          memory: this.#config.memory,
          familyContext: this.#config.familyContext,
          followUpTopics: this.#config.followUpTopics ?? [],
          callSequenceNumber: this.#config.callSequenceNumber,
        }),
      },
    });
  }

  appendInputAudio(base64Audio: string): boolean {
    if (!this.#send({ type: "input_audio_buffer.append", audio: base64Audio })) {
      return false;
    }
    this.#inputAudioAppendCount += 1;
    if (
      this.#inputAudioAppendCount === 1 ||
      this.#inputAudioAppendCount % 50 === 0
    ) {
      this.#emitLifecycle("input_audio_buffer.append");
    }
    return true;
  }

  commitInputAudio(): boolean {
    return this.#send({ type: "input_audio_buffer.commit" });
  }

  requestManualResponse(): boolean {
    return this.#sendResponseCreate({
      type: "response.create",
      response: { output_modalities: ["audio"] },
    });
  }

  cancelResponse(): void {
    if (!this.#activeResponse) return;
    this.#responseCancellationRequested = true;
    this.#sendResponseCancellationIfReady();
  }

  #sendResponseCancellationIfReady(): void {
    if (
      !this.#activeResponse ||
      !this.#responseCancellationRequested ||
      this.#responseCancellationSent ||
      this.#activeResponseId === undefined
    ) {
      return;
    }
    this.#cancellationSequence += 1;
    const eventId = `response-cancel-${this.#cancellationSequence}`;
    if (
      this.#send({
        type: "response.cancel",
        event_id: eventId,
        response_id: this.#activeResponseId,
      })
    ) {
      this.#responseCancellationSent = true;
      this.#recoverableCancellationEventIds.add(eventId);
    }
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

  #send(event: object): boolean {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(event));
      return true;
    }
    return false;
  }

  #audioFormat():
    | { type: "audio/pcmu" }
    | { type: "audio/pcm"; rate: 24_000 } {
    return this.#config.audioFormat === "pcm24"
      ? { type: "audio/pcm", rate: 24_000 }
      : { type: "audio/pcmu" };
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
      this.#emitLifecycle("session.updated");
      if (!this.#initialSessionAcknowledged) {
        this.#initialSessionAcknowledged = true;
        this.#emit({
          type: "session_configured",
          preset: this.#config.preset.name,
        });
      }
      return { type: "session_updated" };
    } else if (
      event.type === "response.output_audio.delta" &&
      typeof event.delta === "string"
    ) {
      if (!this.#responseAudioDeltaLogged) {
        this.#responseAudioDeltaLogged = true;
        this.#emitLifecycle("response.output_audio.delta");
      }
      this.#emit({ type: "output_audio", payload: event.delta });
    } else if (event.type === "response.output_audio.done") {
      this.#emitLifecycle("response.output_audio.done");
      this.#emit({ type: "output_audio_done" });
    } else if (event.type === "input_audio_buffer.speech_started") {
      this.#emitLifecycle("input_audio_buffer.speech_started");
      this.#emit({ type: "input_speech_started" });
    } else if (event.type === "input_audio_buffer.speech_stopped") {
      this.#emitLifecycle("input_audio_buffer.speech_stopped");
      this.#emit({ type: "input_speech_stopped" });
    } else if (event.type === "conversation.item.added") {
      const role = this.#extractConversationItemRole(event.item);
      this.#conversationItemSequence += 1;
      this.#emitLifecycle("conversation.item.added", {
        ...(role === undefined ? {} : { itemRole: role }),
        itemSequence: this.#conversationItemSequence,
      });
    } else if (
      event.type === "conversation.item.input_audio_transcription.completed" &&
      typeof event.transcript === "string"
    ) {
      this.#emitLifecycle(
        "conversation.item.input_audio_transcription.completed",
      );
      this.#emitTranscript("user_transcript", event.transcript);
    } else if (event.type === "response.created") {
      this.#activeResponse = true;
      this.#activeResponseId = this.#extractResponseId(event.response);
      this.#responseAudioDeltaLogged = false;
      this.#emitLifecycle("response.created");
      this.#emit({ type: "response_started" });
      this.#sendResponseCancellationIfReady();
    } else if (
      event.type === "response.output_audio_transcript.done" &&
      typeof event.transcript === "string"
    ) {
      this.#emitLifecycle("response.output_audio_transcript.done");
      this.#emitAssistantTranscript(event.transcript, event.item_id);
    } else if (event.type === "response.done") {
      const { status, reason } = this.#extractResponseStatus(event.response);
      this.#activeResponse = false;
      this.#activeResponseId = undefined;
      this.#responseCancellationRequested = false;
      this.#responseCancellationSent = false;
      this.#emitLifecycle("response.done", {
        responseStatus: status,
        ...(reason === undefined ? {} : { responseReason: reason }),
      });
      this.#extractAssistantTranscripts(event.response);
      this.#emit({
        type: "response_finished",
        status,
        ...(reason === undefined ? {} : { reason }),
      });
    } else if (event.type === "error") {
      this.#emitLifecycle("error");
      const sourceEventId = this.#extractErrorSourceEventId(event.error);
      if (
        sourceEventId !== undefined &&
        this.#recoverableCancellationEventIds.delete(sourceEventId)
      ) {
        return { type: "handled" };
      }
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

  #emitTranscript(
    type: "user_transcript" | "assistant_transcript",
    transcript: string,
  ): void {
    const text = transcript.trim();
    if (text.length > 0) this.#emit({ type, text });
  }

  #emitAssistantTranscript(transcript: string, itemId: unknown): void {
    if (typeof itemId === "string") {
      if (this.#assistantTranscriptItemIds.has(itemId)) return;
      this.#assistantTranscriptItemIds.add(itemId);
    }
    this.#emitTranscript("assistant_transcript", transcript);
  }

  #extractAssistantTranscripts(response: unknown): void {
    if (!isRecord(response) || !Array.isArray(response.output)) return;
    for (const output of response.output) {
      if (!isRecord(output) || !Array.isArray(output.content)) continue;
      const transcript = output.content
        .filter(isRecord)
        .map((content) => content.transcript)
        .find((value): value is string => typeof value === "string");
      if (transcript !== undefined) {
        this.#emitAssistantTranscript(transcript, output.id);
      }
    }
  }

  #extractConversationItemRole(
    item: unknown,
  ): "user" | "assistant" | "system" | undefined {
    if (!isRecord(item)) return undefined;
    return item.role === "user" ||
      item.role === "assistant" ||
      item.role === "system"
      ? item.role
      : undefined;
  }

  #extractResponseStatus(response: unknown): {
    status: RealtimeResponseStatus;
    reason?: RealtimeResponseStatusReason;
  } {
    if (!isRecord(response)) return { status: "unknown" };
    const status = selectAllowlistedValue(response.status, RESPONSE_STATUSES);
    const statusDetails = isRecord(response.status_details)
      ? response.status_details
      : undefined;
    const reason = selectAllowlistedValue(
      statusDetails?.reason,
      RESPONSE_STATUS_REASONS,
    );
    return {
      status: status ?? "unknown",
      ...(reason === undefined ? {} : { reason }),
    };
  }

  #extractResponseId(response: unknown): string | undefined {
    if (!isRecord(response)) return undefined;
    return typeof response.id === "string" ? response.id : undefined;
  }

  #extractErrorSourceEventId(error: unknown): string | undefined {
    if (!isRecord(error)) return undefined;
    return typeof error.event_id === "string" ? error.event_id : undefined;
  }

  #emitLifecycle(
    eventType: RealtimeLifecycleEventType,
    details: Omit<
      Extract<RealtimeProviderEvent, { type: "realtime_lifecycle" }>,
      "type" | "eventType" | "occurredAt"
    > = {},
  ): void {
    if (!this.#config.debugRealtimeEventLogs) return;
    this.#emit({
      type: "realtime_lifecycle",
      eventType,
      occurredAt: new Date().toISOString(),
      ...details,
    });
  }
}

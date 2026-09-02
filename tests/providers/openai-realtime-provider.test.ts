import WebSocket, { type RawData } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OpenAiRealtimeProvider } from "../../apps/voice-gateway/src/providers/openai-realtime-provider.js";
import type { RealtimeProviderEvent } from "../../apps/voice-gateway/src/providers/realtime-provider.js";
import {
  DEFAULT_MOCK_MEMORY,
  getConversationPreset,
  type ConversationPresetName,
} from "../../packages/conversation/src/tsunagu-conversation.js";
import { createConversationGoalState } from "../../packages/conversation/src/conversation-goals.js";
import type { FamilyConversationContext } from "../../apps/voice-gateway/src/family/family-conversation-context-client.js";

class FakeRealtimeSocket {
  readyState: number = WebSocket.CONNECTING;
  readonly sent: string[] = [];
  readonly close = vi.fn(() => {
    this.readyState = WebSocket.CLOSED;
  });
  readonly terminate = vi.fn(() => {
    this.readyState = WebSocket.CLOSED;
  });
  readonly #openListeners: Array<() => void> = [];
  readonly #errorListeners: Array<() => void> = [];
  readonly #messageListeners: Array<(data: RawData) => void> = [];
  readonly #closeListeners: Array<() => void> = [];

  on(event: "open", listener: () => void): this;
  on(event: "error", listener: () => void): this;
  on(event: "message", listener: (data: RawData) => void): this;
  on(event: "close", listener: () => void): this;
  on(
    event: "open" | "error" | "message" | "close",
    listener: (() => void) | ((data: RawData) => void),
  ): this {
    switch (event) {
      case "open":
        this.#openListeners.push(listener as () => void);
        break;
      case "error":
        this.#errorListeners.push(listener as () => void);
        break;
      case "message":
        this.#messageListeners.push(listener as (data: RawData) => void);
        break;
      case "close":
        this.#closeListeners.push(listener as () => void);
    }
    return this;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  emitOpen(): void {
    this.readyState = WebSocket.OPEN;
    for (const listener of this.#openListeners) listener();
  }

  emitError(): void {
    for (const listener of this.#errorListeners) listener();
  }

  emitMessage(event: object): void {
    const data = Buffer.from(JSON.stringify(event));
    for (const listener of this.#messageListeners) listener(data);
  }

  emitClose(): void {
    this.readyState = WebSocket.CLOSED;
    for (const listener of this.#closeListeners) listener();
  }
}

function createProvider(
  socket: FakeRealtimeSocket,
  connectionTimeoutMs = 10_000,
  debug: {
    realtimeEventLogs?: boolean;
    serverVad?: boolean;
    simplePrompt?: boolean;
    presetName?: ConversationPresetName;
    audioFormat?: "pcmu" | "pcm24";
    manualTurnDetection?: boolean;
    familyContext?: readonly FamilyConversationContext[];
    callSequenceNumber?: number;
  } = {},
): OpenAiRealtimeProvider {
  return new OpenAiRealtimeProvider(
    {
      apiKey: "test-key",
      model: "gpt-realtime-2.1",
      voice: "marin",
      preset: getConversationPreset(debug.presetName ?? "A_STANDARD"),
      memory: DEFAULT_MOCK_MEMORY,
      familyContext: debug.familyContext ?? [],
      callSequenceNumber: debug.callSequenceNumber ?? 1,
      debugRealtimeEventLogs: debug.realtimeEventLogs ?? false,
      debugServerVad: debug.serverVad ?? false,
      debugSimplePrompt: debug.simplePrompt ?? false,
      ...(debug.audioFormat ? { audioFormat: debug.audioFormat } : {}),
      ...(debug.manualTurnDetection === undefined
        ? {}
        : { manualTurnDetection: debug.manualTurnDetection }),
    },
    {
      createWebSocket: () => socket,
      connectionTimeoutMs,
    },
  );
}

describe("OpenAiRealtimeProvider", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for session.updated before resolving the connection", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket);
    const events: RealtimeProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    let connected = false;
    const connection = provider.connect().then(() => {
      connected = true;
    });

    socket.emitOpen();
    await Promise.resolve();

    expect(connected).toBe(false);
    expect(socket.sent).toHaveLength(1);
    expect(JSON.parse(socket.sent[0] ?? "{}")).toMatchObject({
      type: "session.update",
      session: {
        type: "realtime",
        model: "gpt-realtime-2.1",
        output_modalities: ["audio"],
        max_output_tokens: 400,
        reasoning: { effort: "low" },
        audio: {
          input: {
            transcription: { model: "gpt-transcribe", language: "ja" },
            turn_detection: {
              type: "semantic_vad",
              eagerness: "medium",
              create_response: false,
            },
          },
          output: { speed: 1, voice: "marin" },
        },
      },
    });

    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;
    expect(connected).toBe(true);
    expect(events).toContainEqual({
      type: "session_configured",
      preset: "A_STANDARD",
    });
    provider.startConversation();
    expect(JSON.parse(socket.sent[1] ?? "{}")).toMatchObject({
      type: "response.create",
      response: {
        output_modalities: ["audio"],
        instructions: expect.stringContaining(
          "ご家族からお願いされている、AIのミモリアです",
        ),
      },
    });
    socket.emitMessage({
      type: "response.done",
      response: { status: "completed" },
    });
    const goalState = createConversationGoalState();
    goalState.outing = "observed";
    expect(
      provider.requestResponse({ goalState, endingAction: "continue" }),
    ).toBe(true);
    expect(JSON.parse(socket.sent[2] ?? "{}")).toMatchObject({
      type: "response.create",
      response: {
        output_modalities: ["audio"],
        instructions: expect.stringContaining("1〜2文、40〜60日本語文字"),
      },
    });
    expect(JSON.parse(socket.sent[2] ?? "{}").response.instructions).toContain(
      "observed: outing",
    );
    expect(JSON.parse(socket.sent[2] ?? "{}").response.instructions).toContain(
      "質問のチェックリストではない",
    );
    socket.emitMessage({
      type: "response.done",
      response: { status: "completed" },
    });
    expect(provider.requestBackchannel()).toBe(true);
    expect(JSON.parse(socket.sent[3] ?? "{}")).toMatchObject({
      type: "response.create",
      response: {
        conversation: "none",
        input: [],
        metadata: { purpose: "backchannel" },
        output_modalities: ["audio"],
        instructions: expect.stringContaining("短い相槌"),
      },
    });
  });

  it("uses a short MIMORIA greeting after the first call", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket, 10_000, { callSequenceNumber: 2 });
    const connection = provider.connect();
    socket.emitOpen();
    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;
    provider.startConversation();
    const instructions = JSON.parse(socket.sent[1] ?? "{}").response.instructions;
    expect(instructions).toContain("こんにちは、ミモリアです");
    expect(instructions).not.toContain("ご家族からお願いされている、AIのミモリアです");
    provider.close();
  });

  it("injects family context into the Realtime session instructions", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket, 10_000, {
      familyContext: [{
        id: "00000000-0000-4000-8000-000000000001",
        content: "今週末、孫の水泳大会があります",
        status: "active",
        usage_mode: "one_time",
        expires_at: "2026-09-06T14:59:59.999Z",
        last_discussed_at: null,
      }],
    });

    const connection = provider.connect();
    socket.emitOpen();
    const sessionUpdate = JSON.parse(socket.sent[0] ?? "{}");
    expect(sessionUpdate.session.instructions).toContain("# Family Context");
    expect(sessionUpdate.session.instructions).toContain(
      "今週末、孫の水泳大会があります",
    );
    expect(sessionUpdate.session.instructions).toMatch(
      /家族(?:本人)?になりすまさ(?:ず|ない)/,
    );
    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;

    provider.activateClosing();
    const closingUpdate = JSON.parse(socket.sent[1] ?? "{}");
    expect(closingUpdate.session.instructions).toContain("# Family Context");
    expect(closingUpdate.session.instructions).toContain(
      "未使用のFamily Contextを最後に付け足さない",
    );

    provider.resumeConversation();
    const resumedUpdate = JSON.parse(socket.sent[2] ?? "{}");
    expect(resumedUpdate.session.instructions).toContain("# Family Context");
    expect(resumedUpdate.session.instructions).toContain(
      "Repeat中はFamily Contextや新しい観察Goalを出さない",
    );
    provider.close();
  });

  it("applies DEBUG_A_LOW_EAGERNESS to session.update without changing A_STANDARD controls", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket, 10_000, {
      presetName: "DEBUG_A_LOW_EAGERNESS",
    });

    const connection = provider.connect();
    socket.emitOpen();

    expect(JSON.parse(socket.sent[0] ?? "{}")).toMatchObject({
      type: "session.update",
      session: {
        output_modalities: ["audio"],
        max_output_tokens: 400,
        reasoning: { effort: "low" },
        audio: {
          input: {
            turn_detection: {
              type: "semantic_vad",
              eagerness: "low",
              create_response: false,
              interrupt_response: false,
            },
          },
          output: { speed: 1, voice: "marin" },
        },
      },
    });
    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;
    provider.close();
  });

  it("uses PCM24 and explicit commit/response only for manual device turns", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket, 10_000, {
      audioFormat: "pcm24",
      manualTurnDetection: true,
    });

    const connection = provider.connect();
    socket.emitOpen();
    expect(JSON.parse(socket.sent[0] ?? "{}")).toMatchObject({
      type: "session.update",
      session: {
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24_000 },
            turn_detection: null,
          },
          output: { format: { type: "audio/pcm", rate: 24_000 } },
        },
      },
    });
    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;

    expect(provider.appendInputAudio("dGVzdA==")).toBe(true);
    expect(provider.commitInputAudio()).toBe(true);
    expect(provider.requestManualResponse()).toBe(true);
    expect(JSON.parse(socket.sent.at(-2) ?? "{}")).toEqual({
      type: "input_audio_buffer.commit",
    });
    expect(JSON.parse(socket.sent.at(-1) ?? "{}")).toMatchObject({
      type: "response.create",
      response: { output_modalities: ["audio"] },
    });
  });

  it("sends at most one cancellation for an active response", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket);
    const events: RealtimeProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    const connection = provider.connect();
    socket.emitOpen();
    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;

    provider.startConversation();
    provider.cancelResponse();
    provider.cancelResponse();
    expect(
      socket.sent
        .map((message) => JSON.parse(message) as { type?: string })
        .filter((message) => message.type === "response.cancel"),
    ).toHaveLength(0);
    socket.emitMessage({
      type: "response.created",
      response: { id: "response-test" },
    });
    provider.cancelResponse();

    const cancellationEvents = socket.sent
      .map(
        (message) =>
          JSON.parse(message) as {
            type?: string;
            event_id?: string;
            response_id?: string;
          },
      )
      .filter((message) => message.type === "response.cancel");
    expect(cancellationEvents).toHaveLength(1);
    expect(cancellationEvents[0]).toMatchObject({
      type: "response.cancel",
      response_id: "response-test",
      event_id: expect.any(String),
    });

    socket.emitMessage({
      type: "error",
      error: {
        type: "invalid_request_error",
        event_id: cancellationEvents[0]?.event_id,
      },
    });
    expect(
      events.filter((event) => event.type === "provider_error"),
    ).toHaveLength(0);

    expect(
      socket.sent
        .map((message) => JSON.parse(message) as { type?: string })
        .filter((message) => message.type === "response.cancel"),
    ).toHaveLength(1);

    socket.emitMessage({
      type: "response.done",
      response: {
        status: "cancelled",
        status_details: { reason: "client_cancelled" },
      },
    });
    provider.cancelResponse();
    expect(
      socket.sent
        .map((message) => JSON.parse(message) as { type?: string })
        .filter((message) => message.type === "response.cancel"),
    ).toHaveLength(1);
    provider.close();
  });

  it("rejects an OpenAI error before session readiness with allowlisted details", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket);
    const events: RealtimeProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    const connection = provider.connect();
    const rejection = expect(connection).rejects.toThrow(
      "Realtime provider connection failed",
    );

    socket.emitOpen();
    socket.emitMessage({
      type: "error",
      error: {
        type: "invalid_request_error",
        code: "unsupported_value",
        param: "session.model",
        message: "not retained",
      },
    });

    await rejection;
    expect(events).toContainEqual({
      type: "provider_error",
      errorType: "invalid_request_error",
      errorCode: "unsupported_value",
      errorParam: "session.model",
    });
  });

  it("drops non-allowlisted restricted error fields", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket);
    const events: RealtimeProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    const connection = provider.connect();
    const rejection = expect(connection).rejects.toThrow();

    socket.emitOpen();
    socket.emitMessage({
      type: "error",
      error: {
        type: "restricted-type-value",
        code: "restricted-code-value",
        param: "restricted-param-value",
        message: "restricted-message-value",
      },
    });

    await rejection;
    const serializedEvents = JSON.stringify(events);
    expect(events).toEqual([{ type: "provider_error" }]);
    expect(serializedEvents).not.toContain("restricted-type-value");
    expect(serializedEvents).not.toContain("restricted-code-value");
    expect(serializedEvents).not.toContain("restricted-param-value");
    expect(serializedEvents).not.toContain("restricted-message-value");
  });

  it("fails closed when session.updated does not arrive before the timeout", async () => {
    vi.useFakeTimers();
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket, 1_000);
    const events: RealtimeProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    const connection = provider.connect();
    const rejection = expect(connection).rejects.toThrow(
      "Realtime provider connection timed out",
    );

    socket.emitOpen();
    await vi.advanceTimersByTimeAsync(1_000);

    await rejection;
    expect(events).toContainEqual({
      type: "provider_error",
      errorType: "connection_timeout",
    });
  });

  it("continues forwarding provider events after session readiness", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket);
    const events: RealtimeProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    const connection = provider.connect();

    socket.emitOpen();
    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;
    socket.emitMessage({
      type: "response.output_audio.delta",
      delta: "base64-audio",
    });

    expect(events).toContainEqual({
      type: "output_audio",
      payload: "base64-audio",
    });
    provider.close();
  });

  it("uses the official minimal server_vad shape and the simple debug prompt", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket, 10_000, {
      realtimeEventLogs: true,
      serverVad: true,
      simplePrompt: true,
    });
    const events: RealtimeProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    const connection = provider.connect();

    socket.emitOpen();
    const sessionUpdate = JSON.parse(socket.sent[0] ?? "{}");
    expect(sessionUpdate.session.audio.input.turn_detection).toEqual({
      type: "server_vad",
      create_response: false,
      interrupt_response: false,
    });
    expect(sessionUpdate.session.instructions).toContain("返答は通常2文");
    expect(sessionUpdate.session.instructions).not.toContain("Memory");

    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "realtime_lifecycle",
        eventType: "session.updated",
      }),
    );
  });

  it("emits the exact official response lifecycle and terminal status metadata", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket, 10_000, {
      realtimeEventLogs: true,
    });
    const events: RealtimeProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    const connection = provider.connect();

    socket.emitOpen();
    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;
    expect(provider.appendInputAudio("base64-audio")).toBe(true);
    socket.emitMessage({ type: "input_audio_buffer.speech_started" });
    socket.emitMessage({ type: "input_audio_buffer.speech_stopped" });
    socket.emitMessage({
      type: "conversation.item.added",
      item: { role: "user" },
    });
    socket.emitMessage({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "本文はライフサイクルログへ含めない",
    });
    socket.emitMessage({ type: "response.created", response: {} });
    socket.emitMessage({
      type: "response.output_audio.delta",
      delta: "base64-audio",
    });
    socket.emitMessage({ type: "response.output_audio.done" });
    socket.emitMessage({
      type: "response.output_audio_transcript.done",
      item_id: "assistant-item",
      transcript: "短い返答",
    });
    socket.emitMessage({
      type: "response.done",
      response: {
        status: "incomplete",
        status_details: { reason: "max_output_tokens" },
      },
    });

    const lifecycleTypes = events
      .filter((event) => event.type === "realtime_lifecycle")
      .map((event) => event.eventType);
    expect(lifecycleTypes).toEqual([
      "session.updated",
      "input_audio_buffer.append",
      "input_audio_buffer.speech_started",
      "input_audio_buffer.speech_stopped",
      "conversation.item.added",
      "conversation.item.input_audio_transcription.completed",
      "response.created",
      "response.output_audio.delta",
      "response.output_audio.done",
      "response.output_audio_transcript.done",
      "response.done",
    ]);
    expect(events).toContainEqual({
      type: "response_finished",
      status: "incomplete",
      reason: "max_output_tokens",
    });
    expect(
      events.find(
        (event) =>
          event.type === "realtime_lifecycle" &&
          event.eventType === "conversation.item.added",
      ),
    ).toMatchObject({ itemRole: "user", itemSequence: 1 });
  });

  it("does not create a second greeting response while one is active", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket);
    const connection = provider.connect();

    socket.emitOpen();
    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;
    provider.startConversation();
    provider.startConversation();
    socket.emitMessage({ type: "response.created", response: {} });
    provider.startConversation();

    expect(
      socket.sent
        .map((message) => JSON.parse(message))
        .filter((event) => event.type === "response.create"),
    ).toHaveLength(1);
  });

  it.each([
    { label: "semantic_vad", serverVad: false },
    { label: "server_vad", serverVad: true },
  ])(
    "keeps five simulated turns ordered with $label",
    async ({ serverVad }) => {
      const socket = new FakeRealtimeSocket();
      const provider = createProvider(socket, 10_000, {
        realtimeEventLogs: true,
        serverVad,
        simplePrompt: true,
      });
      const events: RealtimeProviderEvent[] = [];
      provider.onEvent((event) => events.push(event));
      const connection = provider.connect();

      socket.emitOpen();
      socket.emitMessage({ type: "session.updated", session: {} });
      await connection;
      for (let turn = 1; turn <= 5; turn += 1) {
        expect(provider.appendInputAudio(`audio-${turn}`)).toBe(true);
        socket.emitMessage({ type: "input_audio_buffer.speech_started" });
        socket.emitMessage({ type: "input_audio_buffer.speech_stopped" });
        socket.emitMessage({
          type: "conversation.item.added",
          item: { role: "user" },
        });
        socket.emitMessage({ type: "response.created", response: {} });
        socket.emitMessage({
          type: "conversation.item.added",
          item: { role: "assistant" },
        });
        socket.emitMessage({
          type: "response.output_audio.delta",
          delta: `response-audio-${turn}`,
        });
        socket.emitMessage({ type: "response.output_audio.done" });
        socket.emitMessage({
          type: "response.done",
          response: { status: "completed" },
        });
      }

      expect(
        events.filter((event) => event.type === "response_started"),
      ).toHaveLength(5);
      expect(
        events.filter((event) => event.type === "response_finished"),
      ).toEqual(
        Array.from({ length: 5 }, () => ({
          type: "response_finished",
          status: "completed",
        })),
      );
      expect(
        events
          .flatMap((event) =>
              event.type === "realtime_lifecycle" &&
              event.eventType === "conversation.item.added"
                ? [event.itemRole]
                : [],
          ),
      ).toEqual([
        "user",
        "assistant",
        "user",
        "assistant",
        "user",
        "assistant",
        "user",
        "assistant",
        "user",
        "assistant",
      ]);
    },
  );

  it("forwards both user and assistant transcripts without duplicating assistant text", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket);
    const events: RealtimeProviderEvent[] = [];
    provider.onEvent((event) => events.push(event));
    const connection = provider.connect();

    socket.emitOpen();
    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;
    socket.emitMessage({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "今日はスーパーに行ったよ",
    });
    socket.emitMessage({
      type: "response.output_audio_transcript.done",
      item_id: "assistant-item-1",
      transcript: "そうだったんですね。何かいいものはありました？",
    });
    socket.emitMessage({
      type: "response.done",
      response: {
        output: [
          {
            id: "assistant-item-1",
            content: [
              {
                type: "audio",
                transcript:
                  "そうだったんですね。何かいいものはありました？",
              },
            ],
          },
        ],
      },
    });

    expect(events.filter((event) => event.type === "user_transcript")).toEqual([
      { type: "user_transcript", text: "今日はスーパーに行ったよ" },
    ]);
    expect(
      events.filter((event) => event.type === "assistant_transcript"),
    ).toEqual([
      {
        type: "assistant_transcript",
        text: "そうだったんですね。何かいいものはありました？",
      },
    ]);
  });

  it("updates the system instructions to the closing state", async () => {
    const socket = new FakeRealtimeSocket();
    const provider = createProvider(socket);
    const connection = provider.connect();

    socket.emitOpen();
    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;
    provider.activateClosing();

    const closingUpdate = JSON.parse(socket.sent[1] ?? "{}");
    expect(closingUpdate).toMatchObject({
      type: "session.update",
      session: { instructions: expect.stringContaining("STATE 5") },
    });

    provider.resumeConversation();
    const resumedUpdate = JSON.parse(socket.sent[2] ?? "{}");
    expect(resumedUpdate).toMatchObject({
      type: "session.update",
      session: {
        instructions: expect.not.stringContaining("STATE 5 candidate"),
      },
    });
  });
});

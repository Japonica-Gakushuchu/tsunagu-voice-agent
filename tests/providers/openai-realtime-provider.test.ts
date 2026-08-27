import WebSocket, { type RawData } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OpenAiRealtimeProvider } from "../../apps/voice-gateway/src/providers/openai-realtime-provider.js";
import type { RealtimeProviderEvent } from "../../apps/voice-gateway/src/providers/realtime-provider.js";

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
): OpenAiRealtimeProvider {
  return new OpenAiRealtimeProvider(
    {
      apiKey: "test-key",
      model: "gpt-realtime-2.1",
      voice: "marin",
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
      },
    });

    socket.emitMessage({ type: "session.updated", session: {} });
    await connection;
    expect(connected).toBe(true);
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
});

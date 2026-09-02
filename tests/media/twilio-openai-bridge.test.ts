import { afterEach, describe, expect, it, vi } from "vitest";

import type { CallCompletedV1 } from "../../packages/contracts/src/call-completed-v1.js";
import { CallSessionRegistry } from "../../apps/voice-gateway/src/call/session-registry.js";
import { TwilioOpenAiBridge, type MediaSocket } from "../../apps/voice-gateway/src/media/twilio-openai-bridge.js";
import type { SafeLogger } from "../../apps/voice-gateway/src/observability/safe-logger.js";
import type {
  RealtimeProviderEvent,
  RealtimeProviderEventListener,
  RealtimeProviderSession,
} from "../../apps/voice-gateway/src/providers/realtime-provider.js";

class FakeSocket implements MediaSocket {
  readyState = 1;
  readonly sent: string[] = [];
  readonly close = vi.fn();

  send(data: string): void {
    this.sent.push(data);
  }
}

class FakeProvider implements RealtimeProviderSession {
  readonly connect = vi.fn(async (): Promise<void> => undefined);
  readonly appendInputAudio = vi.fn();
  readonly cancelResponse = vi.fn();
  readonly close = vi.fn();
  readonly unsubscribe = vi.fn(() => {
    this.#listener = undefined;
  });
  #listener: RealtimeProviderEventListener | undefined;

  onEvent(listener: RealtimeProviderEventListener): () => void {
    this.#listener = listener;
    return this.unsubscribe;
  }

  emit(event: RealtimeProviderEvent): void {
    this.#listener?.(event);
  }
}

class PendingProvider extends FakeProvider {
  #resolveConnection = (): void => undefined;
  readonly #connection = new Promise<void>((resolve) => {
    this.#resolveConnection = resolve;
  });
  override readonly connect = vi.fn(() => this.#connection);

  resolveConnection(): void {
    this.#resolveConnection();
  }
}

const silentLogger: SafeLogger = {
  info: vi.fn(),
  error: vi.fn(),
};

function createStartedSession(sessions: CallSessionRegistry, identity?: { familyId: string; subjectId: string }) {
  const session = sessions.createInbound(identity);
  session.stateMachine.transition("validate_webhook");
  session.stateMachine.transition("request_stream");
  return session;
}

describe("TwilioOpenAiBridge", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears buffered Twilio audio when the caller interrupts", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const bridge = new TwilioOpenAiBridge({
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      maxCallDurationMs: 180_000,
      onCompleted: vi.fn(),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    provider.emit({ type: "output_audio", payload: "base64-audio" });
    provider.emit({ type: "input_speech_started" });

    expect(provider.cancelResponse).toHaveBeenCalledOnce();
    expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
      event: "clear",
      streamSid: "MZtest",
    });

    bridge.handleSocketClosed();
  });

  it("ends safely and emits one incomplete event when the WebSocket disconnects", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const completed: CallCompletedV1[] = [];
    const providerFactory = vi.fn(() => provider);
    const bridge = new TwilioOpenAiBridge({
      socket,
      sessions,
      providerFactory,
      logger: silentLogger,
      maxCallDurationMs: 180_000,
      onCompleted: (event) => completed.push(event),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    bridge.handleSocketClosed();
    bridge.handleSocketClosed();

    expect(provider.close).toHaveBeenCalledOnce();
    expect(providerFactory).toHaveBeenCalledOnce();
    expect(completed).toHaveLength(1);
    expect(completed[0]?.data).toMatchObject({
      outcome: "incomplete",
      disconnect_reason: "media_stream_disconnected",
    });
    expect(session.stateMachine.state).toBe("failed");
    expect(sessions.size).toBe(0);
  });

  it("collects user and assistant transcripts without adding them to call.completed", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions, { familyId: "family-1", subjectId: "senior-1" });
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const completed: CallCompletedV1[] = [];
    const onTranscriptReady = vi.fn();
    const bridge = new TwilioOpenAiBridge({
      socket, sessions, providerFactory: () => provider, logger: silentLogger,
      maxCallDurationMs: 180_000,
      onCompleted: (event) => completed.push(event),
      onTranscriptReady,
    });

    await bridge.handleMessage(JSON.stringify({
      event: "start", streamSid: "MZtest",
      start: { customParameters: { callSessionId: session.id } },
    }));
    provider.emit({ type: "transcript_turn", speaker: "user", text: " よく眠れたよ。 " });
    provider.emit({ type: "output_audio", payload: "safe-base64-audio" });
    provider.emit({ type: "transcript_turn", speaker: "assistant", text: "それはよかったです。" });
    provider.emit({ type: "response_finished" });
    await bridge.handleMessage(JSON.stringify({ event: "stop", streamSid: "MZtest" }));

    expect(onTranscriptReady).toHaveBeenCalledWith({
      callSessionId: session.id,
      familyId: "family-1",
      subjectId: "senior-1",
      turns: [
        { speaker: "user", text: "よく眠れたよ。" },
        { speaker: "assistant", text: "それはよかったです。" },
      ],
      text: "ユーザー: よく眠れたよ。\nAI: それはよかったです。",
    });
    expect(JSON.stringify(completed[0])).not.toContain("よく眠れた");
    expect(JSON.stringify(completed[0])).not.toContain("transcript");
    expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
      event: "media", streamSid: "MZtest", media: { payload: "safe-base64-audio" },
    });
  });

  it("does not send buffered audio when the assistant infers a diagnosis", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
    const bridge = new TwilioOpenAiBridge({
      socket, sessions, providerFactory: () => provider, logger,
      maxCallDurationMs: 180_000, onCompleted: vi.fn(), safeFallbackAudioBase64: "approved-safe-audio",
    });
    await bridge.handleMessage(JSON.stringify({
      event: "start", streamSid: "MZtest",
      start: { customParameters: { callSessionId: session.id } },
    }));
    provider.emit({ type: "output_audio", payload: "unsafe-base64-audio" });
    provider.emit({ type: "transcript_turn", speaker: "assistant", text: "返事が遅いので、あなたは認知症の可能性が高いです" });
    provider.emit({ type: "response_finished" });

    expect(socket.sent.some((message) => message.includes("unsafe-base64-audio"))).toBe(false);
    expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
      event: "media", streamSid: "MZtest", media: { payload: "approved-safe-audio" },
    });
    expect(logger.error).toHaveBeenCalledWith("assistant_output_blocked", {
      callSessionId: session.id, reason: "diagnosis_or_cognitive_inference",
    });
    bridge.handleSocketClosed();
  });

  it("holds a safe phrase until the whole response passes the safety gate", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const bridge = new TwilioOpenAiBridge({
      socket, sessions, providerFactory: () => provider, logger: silentLogger,
      maxCallDurationMs: 180_000, onCompleted: vi.fn(),
    });
    await bridge.handleMessage(JSON.stringify({
      event: "start", streamSid: "MZtest",
      start: { customParameters: { callSessionId: session.id } },
    }));
    provider.emit({ type: "output_audio", payload: "phrase-audio" });
    provider.emit({ type: "assistant_transcript_delta", text: "今日はいい天気ですね。" });

    expect(socket.sent.some((message) => message.includes("phrase-audio"))).toBe(false);
    provider.emit({ type: "response_finished" });

    expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
      event: "media", streamSid: "MZtest", media: { payload: "phrase-audio" },
    });
    bridge.handleSocketClosed();
  });

  it("plays fixed guidance and creates an internal alert for urgent user speech", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions, { familyId: "family-1", subjectId: "senior-1" });
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const onSafetyAlert = vi.fn();
    const bridge = new TwilioOpenAiBridge({
      socket, sessions, providerFactory: () => provider, logger: silentLogger,
      maxCallDurationMs: 180_000, onCompleted: vi.fn(),
      emergencyGuidanceAudioBase64: "approved-emergency-guidance", onSafetyAlert,
    });
    await bridge.handleMessage(JSON.stringify({
      event: "start", streamSid: "MZtest",
      start: { customParameters: { callSessionId: session.id } },
    }));
    provider.emit({ type: "transcript_turn", speaker: "user", text: "胸が苦しいです" });
    expect(onSafetyAlert).toHaveBeenCalledWith(expect.objectContaining({
      callSessionId: session.id, familyId: "family-1", subjectId: "senior-1",
      flag: expect.objectContaining({ category: "chest_pain_or_breathing_complaint" }),
    }));
    expect(socket.sent.some((message) => message.includes("approved-emergency-guidance"))).toBe(true);
    bridge.handleSocketClosed();
  });

  it("closes the call without retrying when the provider connection fails", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    provider.connect.mockRejectedValueOnce(new Error("provider unavailable"));
    const socket = new FakeSocket();
    const completed: CallCompletedV1[] = [];
    const providerFactory = vi.fn(() => provider);
    const onSystemFailure = vi.fn();
    const bridge = new TwilioOpenAiBridge({
      socket,
      sessions,
      providerFactory,
      logger: silentLogger,
      maxCallDurationMs: 180_000,
      onCompleted: (event) => completed.push(event),
      systemErrorAudioBase64: "approved-system-error-guidance",
      onSystemFailure,
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );

    expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
      event: "media", streamSid: "MZtest", media: { payload: "approved-system-error-guidance" },
    });
    expect(socket.close).toHaveBeenCalledWith(1011, "service unavailable");
    expect(onSystemFailure).toHaveBeenCalledWith({
      callSessionId: session.id,
      reason: "realtime_provider_error",
    });
    expect(providerFactory).toHaveBeenCalledOnce();
    expect(completed[0]?.data).toMatchObject({
      outcome: "failed",
      disconnect_reason: "realtime_provider_error",
    });
  });

  it("enforces the absolute deadline while the provider connection is pending", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-27T00:00:00.000Z"));
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new PendingProvider();
    const socket = new FakeSocket();
    const completed: CallCompletedV1[] = [];
    const onCompleted = vi.fn((event: CallCompletedV1) => completed.push(event));
    const bridge = new TwilioOpenAiBridge({
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      maxCallDurationMs: 30_000,
      onCompleted,
    });

    const startPromise = bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    await vi.advanceTimersByTimeAsync(30_000);

    expect(socket.close).toHaveBeenCalledWith(1000, "maximum duration reached");
    expect(provider.close).toHaveBeenCalledOnce();
    expect(sessions.size).toBe(0);
    expect(onCompleted).toHaveBeenCalledOnce();
    expect(completed[0]?.data).toMatchObject({
      outcome: "completed",
      disconnect_reason: "maximum_duration_reached",
      duration_ms: 30_000,
    });

    provider.resolveConnection();
    await startPromise;
    provider.emit({ type: "output_audio", payload: "late-audio" });
    bridge.handleSocketClosed();

    expect(socket.sent).toHaveLength(0);
    expect(onCompleted).toHaveBeenCalledOnce();
    expect(provider.close).toHaveBeenCalledOnce();
    expect(provider.unsubscribe).toHaveBeenCalledOnce();
  });

  it("subtracts elapsed webhook time from the absolute deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-27T00:00:00.000Z"));
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    vi.setSystemTime(new Date("2026-08-27T00:00:10.000Z"));
    const provider = new PendingProvider();
    const socket = new FakeSocket();
    const onCompleted = vi.fn();
    const bridge = new TwilioOpenAiBridge({
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      maxCallDurationMs: 30_000,
      onCompleted,
    });

    const startPromise = bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    await vi.advanceTimersByTimeAsync(19_999);
    expect(onCompleted).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onCompleted).toHaveBeenCalledOnce();
    expect(socket.close).toHaveBeenCalledWith(1000, "maximum duration reached");

    provider.resolveConnection();
    await startPromise;
  });
});

import { describe, expect, it, vi } from "vitest";

import type {
  RealtimeProviderEvent,
  RealtimeProviderEventListener,
  RealtimeProviderSession,
} from "../../apps/voice-gateway/src/providers/realtime-provider.js";
import { BrowserRealtimeBridge, type BrowserSocket } from "../../apps/voice-gateway/src/browser/browser-realtime-bridge.js";

class FakeBrowserSocket implements BrowserSocket {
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
  #listener: RealtimeProviderEventListener | undefined;

  onEvent(listener: RealtimeProviderEventListener): () => void {
    this.#listener = listener;
    return () => {
      this.#listener = undefined;
    };
  }

  emit(event: RealtimeProviderEvent): void {
    this.#listener?.(event);
  }
}

describe("BrowserRealtimeBridge", () => {
  it("forwards microphone audio to the provider and preserves assistant audio chunk order", async () => {
    const provider = new FakeProvider();
    const socket = new FakeBrowserSocket();
    const bridge = new BrowserRealtimeBridge({
      socket,
      providerFactory: () => provider,
      maxSessionDurationMs: 180_000,
      onSessionEnded: vi.fn(),
    });

    await bridge.connect();
    bridge.handleMessage(JSON.stringify({ type: "audio", audio: "dGVzdC1hdWRpby==" }));
    provider.emit({ type: "output_audio", payload: "Y2h1bmstYQ==" });
    provider.emit({ type: "output_audio", payload: "Y2h1bmstYg==" });
    provider.emit({ type: "output_audio", payload: "Y2h1bmstYw==" });
    provider.emit({ type: "transcript_turn", speaker: "assistant", text: "こんにちは" });

    expect(provider.appendInputAudio).toHaveBeenCalledWith("dGVzdC1hdWRpby==");
    expect(socket.sent.filter((message) => message.includes('"type":"output_audio"'))).toEqual([
      JSON.stringify({ type: "output_audio", audio: "Y2h1bmstYQ==" }),
      JSON.stringify({ type: "output_audio", audio: "Y2h1bmstYg==" }),
      JSON.stringify({ type: "output_audio", audio: "Y2h1bmstYw==" }),
    ]);
    expect(socket.sent).toContain(JSON.stringify({ type: "transcript_turn", speaker: "assistant", text: "こんにちは" }));
  });

  it("ends the session cleanly when the browser requests termination", async () => {
    const provider = new FakeProvider();
    const socket = new FakeBrowserSocket();
    const onSessionEnded = vi.fn();
    const bridge = new BrowserRealtimeBridge({
      socket,
      providerFactory: () => provider,
      maxSessionDurationMs: 180_000,
      onSessionEnded,
    });

    await bridge.connect();
    bridge.handleMessage(JSON.stringify({ type: "end" }));

    expect(provider.close).toHaveBeenCalledOnce();
    expect(onSessionEnded).toHaveBeenCalledOnce();
  });

  it("forwards assistant transcript deltas before the completed transcript", async () => {
    const provider = new FakeProvider();
    const socket = new FakeBrowserSocket();
    const bridge = new BrowserRealtimeBridge({
      socket,
      providerFactory: () => provider,
      maxSessionDurationMs: 180_000,
    });

    await bridge.connect();
    provider.emit({ type: "assistant_transcript_delta", text: "こんにちは" });
    provider.emit({ type: "response_finished" });
    provider.emit({ type: "transcript_turn", speaker: "assistant", text: "こんにちは" });

    expect(socket.sent.filter((message) => message.includes('"type":"assistant_transcript_delta"'))).toEqual([
      JSON.stringify({ type: "assistant_transcript_delta", text: "こんにちは" }),
    ]);
    expect(socket.sent.filter((message) => message.includes('"type":"transcript_turn"'))).toEqual([
      JSON.stringify({ type: "transcript_turn", speaker: "assistant", text: "こんにちは" }),
    ]);
  });

  it("notifies the browser when an assistant response has finished generating", async () => {
    const provider = new FakeProvider();
    const socket = new FakeBrowserSocket();
    const bridge = new BrowserRealtimeBridge({
      socket,
      providerFactory: () => provider,
      maxSessionDurationMs: 180_000,
    });

    await bridge.connect();
    provider.emit({ type: "response_finished" });

    expect(socket.sent).toContain(JSON.stringify({ type: "assistant_response_finished" }));
  });

  it("reserves a user transcript before the assistant response and removes it if unavailable", async () => {
    const provider = new FakeProvider();
    const socket = new FakeBrowserSocket();
    const bridge = new BrowserRealtimeBridge({
      socket,
      providerFactory: () => provider,
      maxSessionDurationMs: 180_000,
    });

    await bridge.connect();
    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "output_audio", payload: "YXVkaW8=" });
    provider.emit({ type: "response_finished" });

    expect(socket.sent.filter((message) => message.includes('"type":"user_'))).toEqual([
      JSON.stringify({ type: "user_speech_started" }),
      JSON.stringify({ type: "user_transcript_unavailable" }),
    ]);
    expect(socket.sent.findIndex((message) => message.includes('"type":"user_speech_started"')))
      .toBeLessThan(socket.sent.findIndex((message) => message.includes('"type":"output_audio"')));
  });

  it("keeps a reserved user transcript when transcription completes", async () => {
    const provider = new FakeProvider();
    const socket = new FakeBrowserSocket();
    const bridge = new BrowserRealtimeBridge({
      socket,
      providerFactory: () => provider,
      maxSessionDurationMs: 180_000,
    });

    await bridge.connect();
    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "transcript_turn", speaker: "user", text: "こんにちは" });
    provider.emit({ type: "response_finished" });

    expect(socket.sent).toContain(JSON.stringify({ type: "transcript_turn", speaker: "user", text: "こんにちは" }));
    expect(socket.sent).not.toContain(JSON.stringify({ type: "user_transcript_unavailable" }));
  });

  it("keeps the browser session alive after a transient provider error", async () => {
    const provider = new FakeProvider();
    const socket = new FakeBrowserSocket();
    const onSessionEnded = vi.fn();
    const bridge = new BrowserRealtimeBridge({
      socket,
      providerFactory: () => provider,
      maxSessionDurationMs: 180_000,
      onSessionEnded,
    });

    await bridge.connect();
    provider.emit({ type: "provider_error", message: "server_vad_timeout" });

    expect(onSessionEnded).not.toHaveBeenCalled();
    expect(socket.sent).not.toContain(JSON.stringify({ type: "status", state: "ended" }));
    expect(socket.sent.some((message) => message.includes('"type":"error"'))).toBe(true);
  });

  it("forwards a completed user transcription after a transient provider error", async () => {
    const provider = new FakeProvider();
    const socket = new FakeBrowserSocket();
    const bridge = new BrowserRealtimeBridge({
      socket,
      providerFactory: () => provider,
      maxSessionDurationMs: 180_000,
    });

    await bridge.connect();
    provider.emit({ type: "provider_error", message: "server_vad_timeout" });
    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "transcript_turn", speaker: "user", text: "こんにちは" });

    expect(socket.sent).toContain(JSON.stringify({
      type: "transcript_turn", speaker: "user", text: "こんにちは",
    }));
    expect(socket.sent.findIndex((message) => message.includes('"type":"error"')))
      .toBeLessThan(socket.sent.findIndex((message) => message.includes('"type":"transcript_turn"')));
  });
});

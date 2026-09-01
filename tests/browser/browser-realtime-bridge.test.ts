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

  it("does not display an assistant transcript twice from deltas and response completion", async () => {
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

    expect(socket.sent.filter((message) => message.includes('"type":"transcript_turn"'))).toEqual([
      JSON.stringify({ type: "transcript_turn", speaker: "assistant", text: "こんにちは" }),
    ]);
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
});

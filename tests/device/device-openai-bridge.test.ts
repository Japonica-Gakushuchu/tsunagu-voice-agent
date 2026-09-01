import WebSocket, { type RawData } from "ws";
import { describe, expect, it, vi } from "vitest";

import {
  DeviceOpenAiBridge,
  type DeviceSocket,
} from "../../apps/voice-gateway/src/device/device-openai-bridge.js";
import type { SafeLogger } from "../../apps/voice-gateway/src/observability/safe-logger.js";
import type {
  ManualTurnRealtimeProviderSession,
  RealtimeProviderEvent,
} from "../../apps/voice-gateway/src/providers/realtime-provider.js";

class FakeDeviceProvider implements ManualTurnRealtimeProviderSession {
  readonly connect = vi.fn(async () => undefined);
  readonly startConversation = vi.fn();
  readonly requestResponse = vi.fn(() => true);
  readonly requestBackchannel = vi.fn(() => true);
  readonly activateClosing = vi.fn();
  readonly resumeConversation = vi.fn();
  readonly appendInputAudio = vi.fn<(base64Audio: string) => boolean>(() => true);
  readonly commitInputAudio = vi.fn(() => true);
  readonly requestManualResponse = vi.fn(() => true);
  readonly cancelResponse = vi.fn();
  readonly close = vi.fn();
  #listener: ((event: RealtimeProviderEvent) => void) | undefined;

  onEvent(listener: (event: RealtimeProviderEvent) => void): () => void {
    this.#listener = listener;
    return () => {
      this.#listener = undefined;
    };
  }

  emit(event: RealtimeProviderEvent): void {
    this.#listener?.(event);
  }
}

function createSocket(): {
  socket: DeviceSocket;
  sent: Array<string | Buffer>;
  close: ReturnType<typeof vi.fn<(code?: number, reason?: string) => void>>;
} {
  const sent: Array<string | Buffer> = [];
  const close = vi.fn<(code?: number, reason?: string) => void>();
  const socket: DeviceSocket = {
    readyState: WebSocket.OPEN,
    send: (data) => sent.push(data),
    close,
  };
  return { socket, sent, close };
}

function createLogger(): SafeLogger {
  return { info: vi.fn(), error: vi.fn() };
}

describe("DeviceOpenAiBridge", () => {
  it("connects, forwards one manual audio turn, and returns assistant audio", async () => {
    const { socket, sent } = createSocket();
    const provider = new FakeDeviceProvider();
    const bridge = new DeviceOpenAiBridge(socket, provider, createLogger());

    await bridge.connect();
    expect(sent.map(String)).toEqual([
      expect.stringContaining('"type":"device_connected"'),
      '{"type":"listening"}',
    ]);

    bridge.handleMessage(
      Buffer.from(JSON.stringify({ type: "audio_start" })) as RawData,
      false,
    );
    const pcm16 = Buffer.alloc(640);
    bridge.handleMessage(pcm16 as RawData, true);
    bridge.handleMessage(
      Buffer.from(JSON.stringify({ type: "audio_end" })) as RawData,
      false,
    );

    expect(provider.appendInputAudio).toHaveBeenCalledOnce();
    expect(Buffer.from(provider.appendInputAudio.mock.calls[0]?.[0] ?? "", "base64"))
      .toHaveLength(960);
    expect(provider.commitInputAudio).toHaveBeenCalledOnce();
    expect(provider.requestManualResponse).toHaveBeenCalledOnce();

    provider.emit({ type: "response_started" });
    provider.emit({ type: "output_audio", payload: Buffer.from([1, 2]).toString("base64") });
    provider.emit({ type: "output_audio_done" });
    expect(sent.at(-3)).toBe('{"type":"speaking"}');
    expect(sent.at(-2)).toEqual(Buffer.from([1, 2]));
    expect(sent.at(-1)).toBe('{"type":"assistant_audio_end"}');
  });

  it("closes without logging audio when binary data arrives before audio_start", async () => {
    const { socket, close } = createSocket();
    const provider = new FakeDeviceProvider();
    const logger = createLogger();
    const bridge = new DeviceOpenAiBridge(socket, provider, logger);
    await bridge.connect();

    bridge.handleMessage(Buffer.alloc(320) as RawData, true);

    expect(close).toHaveBeenCalledWith(1008, "device session failed");
    expect(logger.error).toHaveBeenCalledWith("device_session_failed", {
      reason: "audio_without_audio_start",
    });
  });
});

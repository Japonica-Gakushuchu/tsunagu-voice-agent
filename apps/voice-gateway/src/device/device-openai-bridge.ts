import type { RawData } from "ws";

import type { SafeLogger } from "../observability/safe-logger.js";
import type {
  ManualTurnRealtimeProviderSession,
  RealtimeProviderEvent,
} from "../providers/realtime-provider.js";
import { createDeviceEvent, parseDeviceMessage } from "./device-messages.js";
import { resamplePcm16Mono16kTo24k } from "./pcm-resampler.js";

export interface DeviceSocket {
  readonly readyState: number;
  send(data: string | Buffer): void;
  close(code?: number, reason?: string): void;
}

const MAX_INPUT_BYTES = 16_000 * 2 * 15;
const OPENAI_CHUNK_BYTES = 24_000 * 2;

type DeviceFailureCode =
  | "realtime_provider_error"
  | "audio_without_audio_start"
  | "invalid_audio_chunk"
  | "invalid_device_event"
  | "audio_already_started"
  | "empty_audio";

export class DeviceOpenAiBridge {
  readonly #chunks: Buffer[] = [];
  #inputBytes = 0;
  #recording = false;
  #closed = false;
  readonly #unsubscribe: () => void;

  constructor(
    readonly socket: DeviceSocket,
    readonly provider: ManualTurnRealtimeProviderSession,
    readonly logger: SafeLogger,
  ) {
    this.#unsubscribe = provider.onEvent((event) =>
      this.#handleProviderEvent(event)
    );
  }

  async connect(): Promise<void> {
    try {
      await this.provider.connect();
      if (this.#closed) return;
      this.#sendText("device_connected", {
        protocol_version: 1,
        input_audio: "pcm_s16le_16000_mono",
        output_audio: "pcm_s16le_24000_mono",
        max_recording_seconds: 15,
      });
      this.#sendText("listening");
      this.logger.info("device_session_connected", {});
    } catch {
      this.#fail("realtime_provider_error");
    }
  }

  handleMessage(data: RawData, isBinary: boolean): void {
    if (this.#closed) return;
    if (isBinary) {
      if (!this.#recording) return this.#fail("audio_without_audio_start");
      const chunk = Buffer.from(data as Buffer);
      if (
        chunk.length % 2 !== 0
        || this.#inputBytes + chunk.length > MAX_INPUT_BYTES
      ) {
        return this.#fail("invalid_audio_chunk");
      }
      this.#chunks.push(chunk);
      this.#inputBytes += chunk.length;
      return;
    }

    const message = parseDeviceMessage(data.toString());
    if (message === undefined) return this.#fail("invalid_device_event");
    if (message.type === "audio_start") {
      if (this.#recording) return this.#fail("audio_already_started");
      this.#chunks.length = 0;
      this.#inputBytes = 0;
      this.#recording = true;
      this.#sendText("listening");
    } else if (message.type === "audio_end") {
      this.#finishInput();
    } else {
      this.close();
      this.socket.close(1000, "device disconnected");
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#unsubscribe();
    this.provider.close();
    this.#chunks.length = 0;
  }

  #finishInput(): void {
    if (!this.#recording || this.#inputBytes === 0) {
      return this.#fail("empty_audio");
    }
    this.#recording = false;
    this.#sendText("thinking");
    const pcm24 = resamplePcm16Mono16kTo24k(Buffer.concat(this.#chunks));
    this.#chunks.length = 0;
    this.#inputBytes = 0;
    for (let offset = 0; offset < pcm24.length; offset += OPENAI_CHUNK_BYTES) {
      if (
        !this.provider.appendInputAudio(
          pcm24.subarray(offset, offset + OPENAI_CHUNK_BYTES).toString("base64"),
        )
      ) {
        return this.#fail("realtime_provider_error");
      }
    }
    if (
      !this.provider.commitInputAudio()
      || !this.provider.requestManualResponse()
    ) {
      this.#fail("realtime_provider_error");
    }
  }

  #handleProviderEvent(event: RealtimeProviderEvent): void {
    if (this.#closed) return;
    if (event.type === "response_started") {
      this.#sendText("speaking");
    } else if (event.type === "output_audio") {
      if (this.socket.readyState === 1) {
        this.socket.send(Buffer.from(event.payload, "base64"));
      }
    } else if (event.type === "output_audio_done") {
      this.#sendText("assistant_audio_end");
    } else if (event.type === "response_finished") {
      this.#sendText("listening");
    } else if (
      event.type === "provider_error"
      || event.type === "provider_disconnected"
    ) {
      this.#fail("realtime_provider_error");
    }
  }

  #sendText(type: string, details: object = {}): void {
    if (this.socket.readyState === 1) {
      this.socket.send(createDeviceEvent(type, details));
    }
  }

  #fail(code: DeviceFailureCode): void {
    this.#sendText("error", { code });
    this.logger.error("device_session_failed", { reason: code });
    this.close();
    this.socket.close(1008, "device session failed");
  }
}

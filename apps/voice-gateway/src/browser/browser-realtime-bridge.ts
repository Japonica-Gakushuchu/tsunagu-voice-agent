import type { RealtimeProviderEvent, RealtimeProviderSession } from "../providers/realtime-provider.js";
export interface BrowserSocket { readonly readyState: number; send(data: string): void; close(code?: number, reason?: string): void }
export class BrowserRealtimeBridge {
  #closed = false; readonly #unsubscribe: () => void; readonly #timer: NodeJS.Timeout;
  constructor(private readonly socket: BrowserSocket, private readonly provider: RealtimeProviderSession, maxDurationMs: number) {
    this.#unsubscribe = provider.onEvent((event) => this.#onProviderEvent(event));
    this.#timer = setTimeout(() => this.close(), maxDurationMs);
  }
  async connect(): Promise<void> { try { await this.provider.connect(); this.provider.startConversation(); this.#send({ type: "status", state: "connected" }); } catch { this.#send({ type: "error", code: "provider_connection_failed" }); this.close(1011); } }
  handle(raw: string): void {
    if (this.#closed) return;
    try {
      const message = JSON.parse(raw) as { type?: string; audio?: string };
      if (message.type === "audio" && typeof message.audio === "string" && message.audio.length <= 350_000) this.provider.appendInputAudio(message.audio);
      else if (message.type === "end") this.close();
      else if (message.type !== "ready") this.#send({ type: "error", code: "invalid_message" });
    } catch { this.#send({ type: "error", code: "invalid_message" }); }
  }
  close(code = 1000): void { if (this.#closed) return; this.#closed = true; clearTimeout(this.#timer); this.#unsubscribe(); this.provider.close(); this.#send({ type: "status", state: "ended" }); this.socket.close(code, "browser session ended"); }
  #onProviderEvent(event: RealtimeProviderEvent): void {
    if (event.type === "output_audio") this.#send({ type: "output_audio", audio: event.payload });
    else if (event.type === "user_transcript") this.#send({ type: "transcript_turn", speaker: "user", text: event.text });
    else if (event.type === "assistant_transcript") this.#send({ type: "transcript_turn", speaker: "assistant", text: event.text });
    else if (event.type === "input_speech_started") this.#send({ type: "user_speech_started" });
    else if (event.type === "response_finished") this.#send({ type: "assistant_response_finished", status: event.status });
    else if (event.type === "provider_error") this.#send({ type: "error", code: event.errorCode ?? "provider_error" });
    else if (event.type === "provider_disconnected") this.close(1011);
  }
  #send(message: object): void { if (this.socket.readyState === 1) this.socket.send(JSON.stringify(message)); }
}

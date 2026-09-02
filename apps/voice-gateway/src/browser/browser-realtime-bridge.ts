import type { RealtimeProviderEvent, RealtimeProviderFactory, RealtimeProviderSession } from "../providers/realtime-provider.js";

export interface BrowserSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface BrowserRealtimeBridgeDependencies {
  socket: BrowserSocket;
  providerFactory: RealtimeProviderFactory;
  maxSessionDurationMs: number;
  onSessionEnded?: () => void;
}

export interface BrowserRealtimeMessage {
  type: "ready" | "audio" | "end";
  audio?: string;
}

export class BrowserRealtimeBridge {
  readonly #dependencies: BrowserRealtimeBridgeDependencies;
  #provider: RealtimeProviderSession | undefined;
  #unsubscribeProvider: (() => void) | undefined;
  #finished = false;
  #maximumDurationTimer: NodeJS.Timeout | undefined;
  #transcriptTurns: Array<{ speaker: "user" | "assistant"; text: string }> = [];
  #pendingUserTranscripts = 0;

  constructor(dependencies: BrowserRealtimeBridgeDependencies) {
    this.#dependencies = dependencies;
  }

  async connect(): Promise<void> {
    if (this.#finished || this.#provider) return;

    console.info(JSON.stringify({ event: "browser_realtime_bridge_connect" }));
    const provider = this.#dependencies.providerFactory();
    this.#provider = provider;
    this.#unsubscribeProvider = provider.onEvent((event) => this.#handleProviderEvent(event));
    this.#armMaximumDurationDeadline();

    try {
      await provider.connect();
      if (this.#finished) return;
      this.#send({ type: "status", state: "connected" });
    } catch {
      console.error(JSON.stringify({ event: "browser_realtime_provider_connect_failed" }));
      this.#send({ type: "error", message: "MIMORIAの接続に失敗しました" });
      this.#finish();
    }
  }

  handleMessage(rawMessage: string): void {
    if (this.#finished) return;

    let message: BrowserRealtimeMessage | { type: string; [key: string]: unknown };
    try {
      message = JSON.parse(rawMessage) as { type: string; [key: string]: unknown };
    } catch {
      this.#send({ type: "error", message: "無効なメッセージです" });
      return;
    }

    if (message.type === "ready") {
      void this.connect();
      return;
    }
    if (message.type === "audio" && typeof message.audio === "string") {
      console.info(JSON.stringify({
        event: "browser_gateway_audio_received",
        size: message.audio.length,
        readyState: this.#dependencies.socket.readyState,
      }));
      this.#provider?.appendInputAudio(message.audio);
      return;
    }
    if (message.type === "end") {
      this.#finish();
      return;
    }
  }

  handleSocketClosed(): void {
    console.info(JSON.stringify({ event: "browser_websocket_close_observed" }));
    if (!this.#finished) {
      this.#finish();
    }
  }

  #armMaximumDurationDeadline(): void {
    if (this.#maximumDurationTimer !== undefined) {
      clearTimeout(this.#maximumDurationTimer);
    }
    this.#maximumDurationTimer = setTimeout(() => {
      this.#send({ type: "status", state: "ended" });
      this.#finish();
    }, this.#dependencies.maxSessionDurationMs);
  }

  #handleProviderEvent(event: RealtimeProviderEvent): void {
    if (this.#finished) return;

    switch (event.type) {
      case "output_audio":
        this.#send({ type: "output_audio", audio: event.payload });
        return;
      case "transcript_turn": {
        const text = event.text.trim();
        if (!text) return;
        if (event.speaker === "user" && this.#pendingUserTranscripts > 0) {
          this.#pendingUserTranscripts -= 1;
        }
        this.#transcriptTurns.push({ speaker: event.speaker, text });
        this.#send({ type: "transcript_turn", speaker: event.speaker, text });
        return;
      }
      case "assistant_transcript_delta":
        if (event.text) {
          this.#send({ type: "assistant_transcript_delta", text: event.text });
        }
        return;
      case "input_speech_started":
        this.#pendingUserTranscripts += 1;
        this.#send({ type: "user_speech_started" });
        return;
      case "response_finished":
        while (this.#pendingUserTranscripts > 0) {
          this.#pendingUserTranscripts -= 1;
          this.#send({ type: "user_transcript_unavailable" });
        }
        this.#send({ type: "assistant_response_finished" });
        return;
      case "provider_error":
        console.warn(JSON.stringify({
          event: "browser_provider_error",
          errorType: event.errorType,
          code: event.code,
          message: event.message,
        }));
        this.#send({ type: "status", state: "connected" });
        this.#send({ type: "error", message: "MIMORIAの音声認識で一時的な問題が発生しました" });
        return;
      case "provider_disconnected":
        console.info(JSON.stringify({
          event: "browser_provider_disconnected",
          code: event.code,
          reason: event.reason,
        }));
        this.#send({ type: "status", state: "connected" });
        this.#send({ type: "error", message: "MIMORIAとの接続が一時的に切れました。しばらくしてから再試行してください。" });
        return;
    }
  }

  #finish(): void {
    if (this.#finished) return;
    this.#finished = true;

    if (this.#maximumDurationTimer !== undefined) {
      clearTimeout(this.#maximumDurationTimer);
      this.#maximumDurationTimer = undefined;
    }
    this.#unsubscribeProvider?.();
    this.#unsubscribeProvider = undefined;
    this.#provider?.close();
    this.#provider = undefined;
    this.#send({ type: "status", state: "ended" });
    this.#dependencies.socket.close(1000, "browser session ended");
    this.#dependencies.onSessionEnded?.();
  }

  #send(message: object): void {
    if (this.#dependencies.socket.readyState === 1) {
      this.#dependencies.socket.send(JSON.stringify(message));
    }
  }
}

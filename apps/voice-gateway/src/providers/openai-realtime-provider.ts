import WebSocket from "ws";

import type {
  RealtimeProviderEvent,
  RealtimeProviderEventListener,
  RealtimeProviderSession,
} from "./realtime-provider.js";

export interface OpenAiRealtimeProviderConfig {
  apiKey: string;
  model: string;
  voice: string;
  transcriptionModel: string;
}

const SYSTEM_INSTRUCTIONS = `
あなたは「つなぐAI」というAIの話し相手です。日本語で、短く、ゆっくり、親しみやすく話してください。
質問攻めにせず、相手の話を遮らず、聞き取れないときは決めつけずに聞き返してください。
医療診断、病名の推定、治療指示、緊急通報、家族への自動連絡は行わないでください。
薬の開始・中止・増減・用量・服用時刻を指示してはいけません。現在の薬を自己判断で変更するよう促さず、医師または薬剤師への確認を案内してください。
検査、治療、処置、手術の必要性を判断したり指示したりしてはいけません。緊急性が疑われる場合も診断せず、地域の緊急窓口や医療機関への相談を案内してください。
返事の遅さ、言い間違い、同じ話の繰り返しなどから、認知症・精神疾患・発達障害・その他の病気の可能性を本人へ伝えてはいけません。
「あなたは病気の可能性が高い」「認知症の疑いがある」のような断定や推定をせず、気になる体調については医療機関や信頼できる人への相談を穏やかに案内してください。
自分を人間、家族、医療従事者として表現しないでください。
`.trim();

type OpenAiServerEvent = {
  type?: unknown;
  delta?: unknown;
  transcript?: unknown;
};

export class OpenAiRealtimeProvider implements RealtimeProviderSession {
  readonly #config: OpenAiRealtimeProviderConfig;
  readonly #listeners = new Set<RealtimeProviderEventListener>();
  #socket: WebSocket | undefined;
  #closedIntentionally = false;

  constructor(config: OpenAiRealtimeProviderConfig) {
    this.#config = config;
  }

  async connect(): Promise<void> {
    const url = new URL("wss://api.openai.com/v1/realtime");
    url.searchParams.set("model", this.#config.model);
    const socket = new WebSocket(url, {
      headers: { Authorization: `Bearer ${this.#config.apiKey}` },
    });
    this.#socket = socket;

    await new Promise<void>((resolve, reject) => {
      const handleInitialError = (): void => {
        reject(new Error("Realtime provider connection failed"));
      };

      socket.once("error", handleInitialError);
      socket.once("open", () => {
        socket.off("error", handleInitialError);
        socket.on("error", () => this.#emit({ type: "provider_error" }));
        socket.on("message", (data) => this.#handleMessage(data.toString()));
        socket.on("close", () => {
          if (!this.#closedIntentionally) {
            this.#emit({ type: "provider_disconnected" });
          }
        });
        this.#send({
          type: "session.update",
          session: {
            type: "realtime",
            model: this.#config.model,
            output_modalities: ["audio"],
            audio: {
              input: {
                format: { type: "audio/pcmu" },
                transcription: { model: this.#config.transcriptionModel },
                turn_detection: {
                  type: "semantic_vad",
                  create_response: true,
                  interrupt_response: false,
                },
              },
              output: {
                format: { type: "audio/pcmu" },
                voice: this.#config.voice,
              },
            },
            instructions: SYSTEM_INSTRUCTIONS,
          },
        });
        resolve();
      });
    });
  }

  appendInputAudio(base64Audio: string): void {
    this.#send({ type: "input_audio_buffer.append", audio: base64Audio });
  }

  cancelResponse(): void {
    this.#send({ type: "response.cancel" });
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

  #send(event: object): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(event));
    }
  }

  #handleMessage(rawMessage: string): void {
    let event: OpenAiServerEvent;
    try {
      event = JSON.parse(rawMessage) as OpenAiServerEvent;
    } catch {
      this.#emit({ type: "provider_error" });
      return;
    }

    if (event.type === "response.output_audio.delta" && typeof event.delta === "string") {
      this.#emit({ type: "output_audio", payload: event.delta });
    } else if (event.type === "response.output_audio_transcript.delta" && typeof event.delta === "string") {
      this.#emit({ type: "assistant_transcript_delta", text: event.delta });
    } else if (
      event.type === "conversation.item.input_audio_transcription.completed" &&
      typeof event.transcript === "string"
    ) {
      this.#emit({ type: "transcript_turn", speaker: "user", text: event.transcript });
    } else if (
      event.type === "response.output_audio_transcript.done" &&
      typeof event.transcript === "string"
    ) {
      this.#emit({ type: "transcript_turn", speaker: "assistant", text: event.transcript });
    } else if (event.type === "input_audio_buffer.speech_started") {
      this.#emit({ type: "input_speech_started" });
    } else if (event.type === "response.done") {
      this.#emit({ type: "response_finished" });
    } else if (event.type === "error") {
      this.#emit({ type: "provider_error" });
    }
  }

  #emit(event: RealtimeProviderEvent): void {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }
}

export type RealtimeProviderEvent =
  | { type: "output_audio"; payload: string }
  | { type: "assistant_transcript_delta"; text: string }
  | { type: "transcript_turn"; speaker: "user" | "assistant"; text: string }
  | { type: "input_speech_started" }
  | { type: "response_finished" }
  | { type: "provider_error"; errorType?: string; code?: string; message?: string }
  | { type: "provider_disconnected"; code?: number; reason?: string };

export type RealtimeProviderEventListener = (event: RealtimeProviderEvent) => void;

export interface RealtimeProviderSession {
  connect(): Promise<void>;
  appendInputAudio(base64Audio: string): void;
  cancelResponse(): void;
  onEvent(listener: RealtimeProviderEventListener): () => void;
  close(): void;
}

export type RealtimeProviderFactory = () => RealtimeProviderSession;

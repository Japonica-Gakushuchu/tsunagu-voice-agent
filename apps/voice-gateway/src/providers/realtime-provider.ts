export type RealtimeProviderEvent =
  | { type: "output_audio"; payload: string }
  | { type: "assistant_transcript_delta"; text: string }
  | { type: "transcript_turn"; speaker: "user" | "assistant"; text: string }
  | { type: "input_speech_started" }
  | { type: "response_finished" }
  | { type: "provider_error" }
  | { type: "provider_disconnected" };

export type RealtimeProviderEventListener = (event: RealtimeProviderEvent) => void;

export interface RealtimeProviderSession {
  connect(): Promise<void>;
  appendInputAudio(base64Audio: string): void;
  cancelResponse(): void;
  onEvent(listener: RealtimeProviderEventListener): () => void;
  close(): void;
}

export type RealtimeProviderFactory = (context?: { familyId?: string; subjectId?: string }) => RealtimeProviderSession;

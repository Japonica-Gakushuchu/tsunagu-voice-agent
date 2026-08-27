export type RealtimeProviderEvent =
  | { type: "output_audio"; payload: string }
  | { type: "input_speech_started" }
  | { type: "response_finished" }
  | ({ type: "provider_error" } & RealtimeProviderErrorDetails)
  | { type: "provider_disconnected" };

export interface RealtimeProviderErrorDetails {
  errorType?: RealtimeProviderErrorType;
  errorCode?: RealtimeProviderErrorCode;
  errorParam?: RealtimeProviderErrorParam;
}

export type RealtimeProviderErrorType =
  | "authentication_error"
  | "connection_error"
  | "connection_timeout"
  | "invalid_request_error"
  | "permission_error"
  | "rate_limit_error"
  | "server_error";

export type RealtimeProviderErrorCode =
  | "insufficient_quota"
  | "invalid_api_key"
  | "invalid_value"
  | "missing_required_parameter"
  | "model_not_found"
  | "rate_limit_exceeded"
  | "server_error"
  | "unknown_parameter"
  | "unsupported_value";

export type RealtimeProviderErrorParam =
  | "model"
  | "session"
  | "session.audio.input.format.type"
  | "session.audio.input.turn_detection.create_response"
  | "session.audio.input.turn_detection.interrupt_response"
  | "session.audio.input.turn_detection.type"
  | "session.audio.output.format.type"
  | "session.audio.output.voice"
  | "session.instructions"
  | "session.model"
  | "session.output_modalities"
  | "session.type";

export type RealtimeProviderEventListener = (event: RealtimeProviderEvent) => void;

export interface RealtimeProviderSession {
  connect(): Promise<void>;
  appendInputAudio(base64Audio: string): void;
  cancelResponse(): void;
  onEvent(listener: RealtimeProviderEventListener): () => void;
  close(): void;
}

export type RealtimeProviderFactory = () => RealtimeProviderSession;

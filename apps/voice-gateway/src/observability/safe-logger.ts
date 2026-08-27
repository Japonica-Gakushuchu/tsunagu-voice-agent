import type { CallState } from "../call/state-machine.js";
import type {
  RealtimeProviderErrorCode,
  RealtimeProviderErrorParam,
  RealtimeProviderErrorType,
} from "../providers/realtime-provider.js";

export type SafeLogEvent =
  | "call_state_changed"
  | "call_completed"
  | "media_stream_rejected"
  | "realtime_provider_failed"
  | "gateway_started";

export interface SafeLogFields {
  callSessionId?: string;
  state?: CallState;
  durationMs?: number;
  outcome?: "completed" | "failed" | "incomplete";
  providerErrorType?: RealtimeProviderErrorType;
  providerErrorCode?: RealtimeProviderErrorCode;
  providerErrorParam?: RealtimeProviderErrorParam;
  reason?:
    | "invalid_session"
    | "invalid_signature"
    | "invalid_media_event"
    | "media_stream_disconnected"
    | "realtime_provider_error"
    | "maximum_duration_reached"
    | "gateway_shutdown"
    | "remote_hangup"
    | "unknown";
}

export interface SafeLogger {
  info(event: SafeLogEvent, fields?: SafeLogFields): void;
  error(event: SafeLogEvent, fields?: SafeLogFields): void;
}

export class ConsoleSafeLogger implements SafeLogger {
  info(event: SafeLogEvent, fields: SafeLogFields = {}): void {
    console.info(JSON.stringify({ level: "info", event, ...fields }));
  }

  error(event: SafeLogEvent, fields: SafeLogFields = {}): void {
    console.error(JSON.stringify({ level: "error", event, ...fields }));
  }
}

import type { CallState } from "../call/state-machine.js";

export type SafeLogEvent =
  | "call_state_changed"
  | "call_completed"
  | "media_stream_rejected"
  | "realtime_provider_failed"
  | "call_analysis_saved"
  | "call_analysis_failed"
  | "assistant_output_blocked"
  | "realtime_safety_alert"
  | "api_request_failed"
  | "call_system_failure"
  | "gateway_started";

export interface SafeLogFields {
  callSessionId?: string;
  requestId?: string;
  state?: CallState;
  durationMs?: number;
  outcome?: "completed" | "failed" | "incomplete";
  reason?:
    | "invalid_session"
    | "invalid_signature"
    | "invalid_media_event"
    | "media_stream_disconnected"
    | "realtime_provider_error"
    | "maximum_duration_reached"
    | "gateway_shutdown"
    | "remote_hangup"
    | "unknown"
    | "diagnosis_or_cognitive_inference"
    | "medical_certainty"
    | "medication_instruction"
    | "treatment_instruction"
    | "medical_product_recommendation"
    | "care_discouragement"
    | "unsupported_reassurance"
    | "missing_transcript"
    | "output_too_large"
    | "fall_or_injury"
    | "chest_pain_or_breathing_complaint"
    | "explicit_help_request"
    | "self_harm_or_suicide"
    | "internal_error";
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

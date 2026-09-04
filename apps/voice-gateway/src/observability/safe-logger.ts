import type { CallState } from "../call/state-machine.js";
import type { ConversationPresetName } from "../../../../packages/conversation/src/tsunagu-conversation.js";
import type { ConversationGoalCoverage } from "../../../../packages/conversation/src/conversation-goals.js";
import type {
  RealtimeLifecycleEventType,
  RealtimeProviderErrorCode,
  RealtimeProviderErrorParam,
  RealtimeProviderErrorType,
  RealtimeResponseStatus,
  RealtimeResponseStatusReason,
} from "../providers/realtime-provider.js";
import type { TranscriptAnalysisErrorCode } from "../analysis/transcript-analyzer.js";
import type { ObservationHandoffErrorCode } from "./observation-handoff.js";
import type { FamilyContextFetchFailureReason } from "../family/family-conversation-context-client.js";
import type { DeliveryErrorCode, DeliveryKind } from "./delivery-outbox.js";
import type { FamilyCareSettingsFetchFailureReason } from "../family/family-care-settings-client.js";

export type SafeLogEvent =
  | "call_state_changed"
  | "call_completed"
  | "conversation_metrics_recorded"
  | "realtime_session_configured"
  | "realtime_lifecycle_event"
  | "twilio_lifecycle_event"
  | "conversation_lifecycle_state_changed"
  | "logical_user_turn_event"
  | "conversation_stall_detected"
  | "evaluation_artifact_written"
  | "evaluation_artifact_failed"
  | "observation_handoff_succeeded"
  | "observation_handoff_failed"
  | "post_call_analysis_succeeded"
  | "post_call_analysis_failed"
  | "family_context_fetch_attempted"
  | "family_context_fetch_succeeded"
  | "family_context_fetch_failed"
  | "family_care_settings_fetch_attempted"
  | "family_care_settings_fetch_succeeded"
  | "family_care_settings_fetch_failed"
  | "family_context_interaction_detected"
  | "family_context_interaction_saved"
  | "family_context_analysis_failed"
  | "senior_engagement_metrics_failed"
  | "outbound_call_suppressed"
  | "assistant_output_blocked"
  | "realtime_safety_alert"
  | "delivery_outbox_queued"
  | "delivery_outbox_retry_succeeded"
  | "delivery_outbox_retry_failed"
  | "delivery_outbox_dead_lettered"
  | "retention_sweep_completed"
  | "retention_sweep_failed"
  | "api_request_failed"
  | "media_stream_rejected"
  | "realtime_provider_failed"
  | "gateway_started"
  | "device_session_connected"
  | "device_session_failed"
  | "device_stream_rejected";

export interface SafeLogFields {
  callSessionId?: string;
  familyId?: string;
  requestId?: string;
  occurredAt?: string;
  state?: CallState;
  lifecycleState?:
    | "IDLE"
    | "USER_SPEAKING"
    | "WAITING_RESPONSE"
    | "ASSISTANT_SPEAKING";
  realtimeEventType?: RealtimeLifecycleEventType;
  twilioEventType?:
    | "twilio.stream.started"
    | "twilio.media.received"
    | "twilio.media.sent"
    | "twilio.media.duplicate_dropped"
    | "twilio.mark.sent"
    | "twilio.mark.received"
    | "twilio.clear.sent"
    | "twilio.stream.stopped"
    | "twilio.overlap_audio.dropped"
    | "twilio.overlap_speech.detected";
  conversationItemRole?: "user" | "assistant" | "system";
  conversationItemSequence?: number;
  action?: "started" | "finalized";
  segmentCount?: number;
  responseStatus?: RealtimeResponseStatus;
  responseReason?: RealtimeResponseStatusReason;
  stallCategory?: "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H";
  transportSide?: "twilio_media" | "openai_realtime";
  durationMs?: number;
  preset?: ConversationPresetName;
  userTurns?: number;
  assistantTurns?: number;
  averageAssistantResponseLengthChars?: number;
  maximumAssistantResponseLengthChars?: number;
  responsesOver80Chars?: number;
  averageQuestionsPerAssistantTurn?: number;
  maximumQuestionsInOneTurn?: number;
  multiQuestionTurns?: number;
  closingResponseLengthChars?: number | null;
  explicitGoodbyeObserved?: boolean;
  endedAfterExplicitGoodbye?: boolean;
  softClosingOffered?: boolean;
  continuedAfterSoftClosing?: boolean;
  abruptEnding?: boolean;
  closingRetryCount?: number;
  goalCoverage?: ConversationGoalCoverage;
  responseStartLatencyMs?: number | null;
  interruptions?: number;
  observationCount?: number;
  familyContextCount?: number;
  familyContextFetchLatencyMs?: number;
  familyContextFetchFailureReason?: FamilyContextFetchFailureReason;
  familyContextHttpStatus?: number;
  familyCareSettingsFetchLatencyMs?: number;
  familyCareSettingsFetchFailureReason?: FamilyCareSettingsFetchFailureReason;
  familyCareSettingsHttpStatus?: number;
  familyContextInteractionCount?: number;
  familyContextAnalysisFailureStage?: "analysis" | "handoff";
  analysisStatus?: "normal" | "attention" | "review_required" | "skipped";
  analysisErrorCode?: TranscriptAnalysisErrorCode | "unknown";
  analysisHttpStatus?: number;
  analysisIssuePaths?: readonly string[];
  handoffErrorCode?: ObservationHandoffErrorCode;
  handoffHttpStatus?: number;
  deliveryKind?: DeliveryKind;
  deliveryErrorCode?: DeliveryErrorCode;
  attemptCount?: number;
  deletedConversationCount?: number;
  deletedDeadLetterCount?: number;
  protectedPendingCount?: number;
  outputSafetyRule?: string;
  safetyCategory?: "fall_or_injury" | "chest_pain_or_breathing_complaint" | "explicit_help_request" | "self_harm_or_suicide";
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
    | "natural_conversation_end"
    | "maximum_duration_reached"
    | "gateway_shutdown"
    | "remote_hangup"
    | "unknown"
    | "invalid_token"
    | "audio_without_audio_start"
    | "invalid_audio_chunk"
    | "invalid_device_event"
    | "audio_already_started"
    | "empty_audio"
    | "contact_paused"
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

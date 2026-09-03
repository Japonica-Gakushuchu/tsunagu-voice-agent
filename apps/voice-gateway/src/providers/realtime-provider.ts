import type { ConversationPresetName } from "../../../../packages/conversation/src/tsunagu-conversation.js";
import type { ConversationGoalState } from "../../../../packages/conversation/src/conversation-goals.js";
import type { ConversationEndingResponseAction } from "../../../../packages/conversation/src/conversation-ending.js";
import type { FamilyConversationContext } from "../family/family-conversation-context-client.js";
import type { FamilyCareSettings } from "../family/family-care-settings-client.js";
import type { ConversationFollowUpTopic } from "../../../../packages/conversation/src/tsunagu-conversation.js";

export type RealtimeLifecycleEventType =
  | "session.updated"
  | "input_audio_buffer.append"
  | "input_audio_buffer.speech_started"
  | "input_audio_buffer.speech_stopped"
  | "conversation.item.added"
  | "conversation.item.input_audio_transcription.completed"
  | "response.created"
  | "response.output_audio.delta"
  | "response.output_audio.done"
  | "response.output_audio_transcript.done"
  | "response.done"
  | "error";

export type RealtimeResponseStatus =
  | "completed"
  | "cancelled"
  | "failed"
  | "incomplete"
  | "unknown";

export type RealtimeResponseStatusReason =
  | "turn_detected"
  | "client_cancelled"
  | "max_output_tokens"
  | "content_filter";

export type RealtimeProviderEvent =
  | { type: "session_configured"; preset: ConversationPresetName }
  | {
      type: "realtime_lifecycle";
      eventType: RealtimeLifecycleEventType;
      occurredAt: string;
      itemRole?: "user" | "assistant" | "system";
      itemSequence?: number;
      responseStatus?: RealtimeResponseStatus;
      responseReason?: RealtimeResponseStatusReason;
    }
  | { type: "response_started" }
  | { type: "output_audio"; payload: string }
  | { type: "output_audio_done" }
  | { type: "input_speech_started" }
  | { type: "input_speech_stopped" }
  | { type: "user_transcript"; text: string }
  | { type: "assistant_transcript"; text: string }
  | {
      type: "response_finished";
      status: RealtimeResponseStatus;
      reason?: RealtimeResponseStatusReason;
    }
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
  | "session.audio.input.turn_detection.eagerness"
  | "session.audio.input.turn_detection.interrupt_response"
  | "session.audio.input.turn_detection.type"
  | "session.audio.input.transcription.language"
  | "session.audio.input.transcription.model"
  | "session.audio.output.format.type"
  | "session.audio.output.speed"
  | "session.audio.output.voice"
  | "session.instructions"
  | "session.max_output_tokens"
  | "session.model"
  | "session.output_modalities"
  | "session.reasoning.effort"
  | "session.type";

export type RealtimeProviderEventListener = (event: RealtimeProviderEvent) => void;

export interface ConversationResponseContext {
  goalState: ConversationGoalState;
  endingAction: ConversationEndingResponseAction;
}

export interface RealtimeProviderSession {
  connect(): Promise<void>;
  startConversation(): void;
  requestResponse(context: ConversationResponseContext): boolean;
  requestBackchannel(): boolean;
  activateClosing(): void;
  resumeConversation(): void;
  appendInputAudio(base64Audio: string): boolean;
  cancelResponse(): void;
  onEvent(listener: RealtimeProviderEventListener): () => void;
  close(): void;
}

export interface ManualTurnRealtimeProviderSession
  extends RealtimeProviderSession {
  commitInputAudio(): boolean;
  requestManualResponse(): boolean;
}

export interface RealtimeProviderInitialization {
  familyContext: readonly FamilyConversationContext[];
  followUpTopics: readonly ConversationFollowUpTopic[];
  callSequenceNumber: number;
  careSettings?: FamilyCareSettings;
}

export type RealtimeProviderFactory = (
  initialization?: RealtimeProviderInitialization,
) => RealtimeProviderSession;
export type ManualTurnRealtimeProviderFactory =
  () => ManualTurnRealtimeProviderSession;

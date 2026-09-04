import type { CallCompletedV1 } from "../../../../packages/contracts/src/call-completed-v1.js";
import { createCallCompletedV1 } from "../../../../packages/contracts/src/call-completed-v1.js";
import type { ConversationTranscriptReadyV1 } from "../../../../packages/contracts/src/conversation-transcript-ready-v1.js";
import { createConversationTranscriptReadyV1 } from "../../../../packages/contracts/src/conversation-transcript-ready-v1.js";
import type { ConversationUxMetricsV1 } from "../../../../packages/contracts/src/conversation-ux-metrics-v1.js";
import { createConversationUxMetricsV1 } from "../../../../packages/contracts/src/conversation-ux-metrics-v1.js";
import { ConversationGoalTracker } from "../../../../packages/conversation/src/conversation-goals.js";
import {
  ConversationEndingController,
  type ConversationEndingResponseAction,
} from "../../../../packages/conversation/src/conversation-ending.js";
import {
  MIMORIA_CONVERSATION_POLICY_VERSION,
  MIMORIA_INTRO_POLICY_VERSION,
  type ConversationPresetName,
} from "../../../../packages/conversation/src/tsunagu-conversation.js";
import type { CallSession } from "../call/session-registry.js";
import type { ConversationFollowUpReader } from "../analysis/follow-up-context-reader.js";
import type { ConversationFollowUpTopic } from "../../../../packages/conversation/src/tsunagu-conversation.js";
import type { CallSessionRegistry } from "../call/session-registry.js";
import {
  FamilyContextFetchError,
  type FamilyConversationContext,
  type FamilyConversationContextReader,
} from "../family/family-conversation-context-client.js";
import {
  FamilyCareSettingsFetchError,
  SAFE_FAMILY_CARE_SETTINGS,
  type FamilyCareSettings,
  type FamilyCareSettingsReader,
} from "../family/family-care-settings-client.js";
import type { SeniorEngagementCallStarter } from "../engagement/senior-engagement-client.js";
import type { SafeLogger } from "../observability/safe-logger.js";
import { evaluateAssistantOutputSafety } from "../safety/assistant-output-gate.js";
import { detectUserEmergency, type RealtimeSafetyCategory } from "../safety/user-emergency-detector.js";
import type {
  RealtimeProviderEvent,
  RealtimeProviderFactory,
  RealtimeProviderSession,
} from "../providers/realtime-provider.js";
import {
  createTwilioClearMessage,
  createTwilioMarkMessage,
  createTwilioMediaMessage,
  parseTwilioMediaStreamMessage,
} from "../twilio/media-messages.js";

export interface MediaSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface TwilioOpenAiBridgeDependencies {
  socket: MediaSocket;
  sessions: CallSessionRegistry;
  providerFactory: RealtimeProviderFactory;
  familyContextClient?: FamilyConversationContextReader;
  familyCareSettingsClient?: FamilyCareSettingsReader;
  seniorEngagementClient?: SeniorEngagementCallStarter;
  followUpContextReader?: ConversationFollowUpReader;
  logger: SafeLogger;
  conversationPresetName: ConversationPresetName;
  debugRealtimeEventLogs: boolean;
  debugDisableBargeIn: boolean;
  debugSimplePrompt: boolean;
  closingCueMs: number;
  maxCallDurationMs: number;
  onCompleted(event: CallCompletedV1): void;
  onTranscriptReady(event: ConversationTranscriptReadyV1): void;
  onUxMetrics?(event: ConversationUxMetricsV1): void;
  onRealtimeSafetyAlert?(event: { callSessionId: string; category: RealtimeSafetyCategory }): void;
  systemErrorAudioBase64?: string;
}

type ConversationLifecycleState =
  | "IDLE"
  | "USER_SPEAKING"
  | "WAITING_RESPONSE"
  | "ASSISTANT_SPEAKING";

type ConversationStallCategory = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H";

type ResponsePurpose = "conversation" | "backchannel";

const USER_TURN_BACKCHANNEL_DELAY_MS = 2_200;
const USER_TURN_FINAL_SILENCE_MS = 3_500;
const USER_TURN_MAX_DURATION_MS = 60_000;
const USER_TURN_MAX_SETTLE_MS = 500;
const SOFT_CLOSING_RESPONSE_WAIT_MS = 12_000;
const MAXIMUM_DURATION_GRACE_MS = 120_000;

type TwilioLifecycleEventType =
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

export class TwilioOpenAiBridge {
  readonly #dependencies: TwilioOpenAiBridgeDependencies;
  #session: CallSession | undefined;
  #provider: RealtimeProviderSession | undefined;
  #unsubscribeProvider: (() => void) | undefined;
  #streamSid: string | undefined;
  #markSequence = 0;
  #responseInProgress = false;
  #responseHasAudio = false;
  #bufferedAssistantAudio: string[] = [];
  #assistantAudioDone = false;
  #assistantOutputApproved: boolean | undefined;
  #responseTerminal = false;
  #playbackCompleted = false;
  #playbackCompletionMark: string | undefined;
  #lifecycleState: ConversationLifecycleState = "IDLE";
  #providerReady = false;
  readonly #pendingInputAudio: string[] = [];
  #maximumDurationTimer: NodeJS.Timeout | undefined;
  #closingCueTimer: NodeJS.Timeout | undefined;
  #softClosingResponseTimer: NodeJS.Timeout | undefined;
  #maximumDurationGraceUsed = false;
  #familyContextSnapshot: readonly FamilyConversationContext[] = [];
  #familyCareSettingsSnapshot: FamilyCareSettings = SAFE_FAMILY_CARE_SETTINGS;
  #callSequenceNumber = 1;
  readonly #transcript: ConversationTranscriptReadyV1["data"]["transcript"] = [];
  readonly #conversationGoals = new ConversationGoalTracker();
  readonly #conversationEnding = new ConversationEndingController();
  readonly #responseStartLatenciesMs: number[] = [];
  #lastUserSpeechStoppedAtMs: number | undefined;
  #interruptions = 0;
  #twilioMediaReceivedCount = 0;
  readonly #twilioMediaSequenceNumbers = new Set<string>();
  #overlapDropLogged = false;
  #firstMediaTimer: NodeJS.Timeout | undefined;
  #stageTimer: NodeJS.Timeout | undefined;
  #turnBackchannelTimer: NodeJS.Timeout | undefined;
  #turnFinalizationTimer: NodeJS.Timeout | undefined;
  #turnMaximumTimer: NodeJS.Timeout | undefined;
  #userTurnActive = false;
  #userTurnFinalizationDue = false;
  #userTurnMaximumReached = false;
  #userTurnStartedAtMs: number | undefined;
  readonly #userTurnTranscriptSegments: string[] = [];
  #pendingResponsePurpose: ResponsePurpose | undefined;
  #activeResponsePurpose: ResponsePurpose = "conversation";
  #pendingEndingAction: ConversationEndingResponseAction | undefined;
  #activeEndingAction: ConversationEndingResponseAction = "continue";
  #finished = false;

  constructor(dependencies: TwilioOpenAiBridgeDependencies) {
    this.#dependencies = dependencies;
  }

  async handleMessage(rawMessage: string): Promise<void> {
    if (this.#finished) return;
    const message = parseTwilioMediaStreamMessage(rawMessage);
    if (message === undefined) {
      this.#dependencies.logger.error("media_stream_rejected", {
        reason: "invalid_media_event",
      });
      this.#dependencies.socket.close(1008, "invalid media event");
      return;
    }

    switch (message.event) {
      case "connected":
        return;
      case "mark":
        this.#logTwilioEvent("twilio.mark.received");
        if (message.mark.name === this.#playbackCompletionMark) {
          this.#playbackCompletionMark = undefined;
          this.#playbackCompleted = true;
          this.#completeTurnIfReady();
        }
        return;
      case "start":
        await this.#handleStart(
          message.start.customParameters.callSessionId,
          message.streamSid,
        );
        return;
      case "media":
        if (
          message.sequenceNumber !== undefined &&
          this.#twilioMediaSequenceNumbers.has(message.sequenceNumber)
        ) {
          this.#logTwilioEvent("twilio.media.duplicate_dropped");
          return;
        }
        if (message.sequenceNumber !== undefined) {
          this.#twilioMediaSequenceNumbers.add(message.sequenceNumber);
        }
        this.#twilioMediaReceivedCount += 1;
        if (
          this.#twilioMediaReceivedCount === 1 ||
          this.#twilioMediaReceivedCount % 50 === 0
        ) {
          this.#logTwilioEvent("twilio.media.received");
        }
        if (this.#firstMediaTimer !== undefined) {
          clearTimeout(this.#firstMediaTimer);
          this.#firstMediaTimer = undefined;
        }
        if (
          this.#dependencies.debugDisableBargeIn &&
          (this.#lifecycleState === "WAITING_RESPONSE" ||
            this.#lifecycleState === "ASSISTANT_SPEAKING")
        ) {
          if (!this.#overlapDropLogged) {
            this.#overlapDropLogged = true;
            this.#logTwilioEvent("twilio.overlap_audio.dropped");
          }
          return;
        }
        if (this.#providerReady) {
          if (!this.#provider?.appendInputAudio(message.media.payload)) {
            this.#logStall("B");
          }
        } else if (this.#pendingInputAudio.length < 250) {
          this.#pendingInputAudio.push(message.media.payload);
        } else {
          this.#dependencies.socket.close(1011, "realtime unavailable");
          this.#finish("failed", "realtime_provider_error");
        }
        return;
      case "stop":
        this.#logTwilioEvent("twilio.stream.stopped");
        this.#finish(
          this.#session?.stateMachine.state === "active" ? "completed" : "incomplete",
          "remote_hangup",
        );
    }
  }

  handleSocketClosed(): void {
    if (!this.#finished) {
      this.#logStall("H", "twilio_media");
      this.#finish("incomplete", "media_stream_disconnected");
    }
  }

  async #handleStart(
    callSessionId: string | undefined,
    streamSid: string,
  ): Promise<void> {
    if (callSessionId === undefined || this.#session !== undefined) {
      this.#rejectInvalidSession();
      return;
    }

    const session = this.#dependencies.sessions.claim(callSessionId);
    if (session === undefined) {
      this.#rejectInvalidSession();
      return;
    }
    this.#session = session;
    this.#streamSid = streamSid;
    this.#logTwilioEvent("twilio.stream.started");
    this.#armFirstMediaDeadline();
    session.stateMachine.transition("connect_stream");
    session.stateMachine.transition("connect_realtime");
    if (!this.#armMaximumDurationDeadline(session)) return;

    const [familyContext, followUpTopics, familyCareSettings, engagementStart] = await Promise.all([
      this.#fetchFamilyContext(session),
      this.#fetchFollowUpTopics(session),
      this.#fetchFamilyCareSettings(session),
      this.#prepareSeniorEngagementCall(session),
    ]);
    if (this.#finished) return;
    if (!engagementStart.accepted && session.direction === "outbound") {
      this.#stopPausedOutbound(session);
      return;
    }
    this.#callSequenceNumber = engagementStart.callSequenceNumber;
    this.#familyContextSnapshot = familyContext;
    this.#familyCareSettingsSnapshot = familyCareSettings;
    const provider = this.#dependencies.providerFactory({
      familyContext,
      followUpTopics,
      callSequenceNumber: this.#callSequenceNumber,
      ...(this.#dependencies.familyCareSettingsClient && session.subject
        ? { careSettings: familyCareSettings }
        : {}),
    });
    this.#provider = provider;
    this.#unsubscribeProvider = provider.onEvent((event) =>
      this.#handleProviderEvent(event),
    );

    try {
      await provider.connect();
      if (this.#finished) return;
      this.#providerReady = true;
      // Audio received while Realtime connects is mostly disclosure/silence. Do not
      // replay it before the explicit Greeting, which could trigger a competing turn.
      this.#pendingInputAudio.length = 0;
      session.stateMachine.transition("activate");
      if (!this.#dependencies.debugSimplePrompt) this.#armClosingCue(session);
      this.#setLifecycleState("WAITING_RESPONSE");
      provider.startConversation();
      this.#dependencies.logger.info("call_state_changed", {
        callSessionId: session.id,
        state: session.stateMachine.state,
      });
    } catch {
      if (this.#finished) return;
      this.#logStall("H", "openai_realtime");
      this.#dependencies.logger.error("realtime_provider_failed", {
        callSessionId: session.id,
        reason: "realtime_provider_error",
      });
      this.#dependencies.socket.close(1011, "realtime unavailable");
      this.#finish("failed", "realtime_provider_error");
    }
  }

  async #prepareSeniorEngagementCall(session: CallSession): Promise<{
    accepted: boolean;
    callSequenceNumber: number;
  }> {
    const client = this.#dependencies.seniorEngagementClient;
    const subject = session.subject;
    if (client === undefined || subject === undefined) {
      return { accepted: true, callSequenceNumber: 1 };
    }
    try {
      const result = await client.prepareCall({
        conversationId: session.id,
        subject,
        initiatedBy: session.direction === "inbound" ? "user" : "mimoria",
        startedAt: session.startedAt.toISOString(),
        introPolicyVersion: MIMORIA_INTRO_POLICY_VERSION,
        conversationPolicyVersion: MIMORIA_CONVERSATION_POLICY_VERSION,
      });
      return {
        accepted: result.accepted,
        callSequenceNumber: result.call_sequence_number,
      };
    } catch {
      // Failure-safe identity behavior: when the sequence cannot be read, use
      // the first-call disclosure rather than risk hiding that MIMORIA is AI.
      return { accepted: true, callSequenceNumber: 1 };
    }
  }

  #stopPausedOutbound(session: CallSession): void {
    this.#finished = true;
    if (this.#maximumDurationTimer !== undefined) {
      clearTimeout(this.#maximumDurationTimer);
      this.#maximumDurationTimer = undefined;
    }
    if (this.#firstMediaTimer !== undefined) {
      clearTimeout(this.#firstMediaTimer);
      this.#firstMediaTimer = undefined;
    }
    session.stateMachine.transition("stream_stopped");
    this.#dependencies.sessions.delete(session.id);
    this.#dependencies.socket.close(1000, "contact preference paused");
    this.#dependencies.logger.info("outbound_call_suppressed", {
      callSessionId: session.id,
      ...(session.subject ? { familyId: session.subject.family_id } : {}),
      reason: "contact_paused",
    });
  }

  async #fetchFamilyContext(
    session: CallSession,
  ): Promise<readonly FamilyConversationContext[]> {
    const client = this.#dependencies.familyContextClient;
    const subject = session.subject;
    if (client === undefined || subject === undefined) return [];

    const startedAt = Date.now();
    this.#dependencies.logger.info("family_context_fetch_attempted", {
      callSessionId: session.id,
      familyId: subject.family_id,
    });
    try {
      const items = await client.fetchActive(subject);
      this.#dependencies.logger.info("family_context_fetch_succeeded", {
        callSessionId: session.id,
        familyId: subject.family_id,
        familyContextCount: items.length,
        familyContextFetchLatencyMs: Date.now() - startedAt,
      });
      return items;
    } catch (error) {
      this.#dependencies.logger.error("family_context_fetch_failed", {
        callSessionId: session.id,
        familyId: subject.family_id,
        familyContextFetchLatencyMs: Date.now() - startedAt,
        familyContextFetchFailureReason: error instanceof FamilyContextFetchError
          ? error.reason
          : "network_error",
        ...(error instanceof FamilyContextFetchError
            && error.httpStatus !== undefined
          ? { familyContextHttpStatus: error.httpStatus }
          : {}),
      });
      return [];
    }
  }

  async #fetchFollowUpTopics(
    session: CallSession,
  ): Promise<readonly ConversationFollowUpTopic[]> {
    const reader = this.#dependencies.followUpContextReader;
    const subject = session.subject;
    if (!reader || !subject) return [];
    try {
      return await reader.fetchForSubject(subject);
    } catch {
      // Previous analysis is optional conversation context. A storage or network
      // failure must not prevent the person from making or receiving a call.
      return [];
    }
  }

  async #fetchFamilyCareSettings(
    session: CallSession,
  ): Promise<FamilyCareSettings> {
    const client = this.#dependencies.familyCareSettingsClient;
    const subject = session.subject;
    if (client === undefined || subject === undefined) {
      return SAFE_FAMILY_CARE_SETTINGS;
    }

    const startedAt = Date.now();
    this.#dependencies.logger.info("family_care_settings_fetch_attempted", {
      callSessionId: session.id,
      familyId: subject.family_id,
    });
    try {
      const settings = await client.fetchForSubject(subject);
      this.#dependencies.logger.info("family_care_settings_fetch_succeeded", {
        callSessionId: session.id,
        familyId: subject.family_id,
        familyCareSettingsFetchLatencyMs: Date.now() - startedAt,
      });
      return settings;
    } catch (error) {
      this.#dependencies.logger.error("family_care_settings_fetch_failed", {
        callSessionId: session.id,
        familyId: subject.family_id,
        familyCareSettingsFetchLatencyMs: Date.now() - startedAt,
        familyCareSettingsFetchFailureReason:
          error instanceof FamilyCareSettingsFetchError
            ? error.reason
            : "network_error",
        ...(error instanceof FamilyCareSettingsFetchError
            && error.httpStatus !== undefined
          ? { familyCareSettingsHttpStatus: error.httpStatus }
          : {}),
      });
      return SAFE_FAMILY_CARE_SETTINGS;
    }
  }

  #armClosingCue(session: CallSession): void {
    const cueAt = session.startedAt.getTime() + this.#dependencies.closingCueMs;
    const remainingMs = cueAt - Date.now();
    if (remainingMs <= 0) {
      this.#makeClosingAvailable();
      return;
    }
    this.#closingCueTimer = setTimeout(() => {
      this.#closingCueTimer = undefined;
      if (!this.#finished) this.#makeClosingAvailable();
    }, remainingMs);
  }

  #makeClosingAvailable(): void {
    this.#conversationEnding.makeClosingAvailable();
    this.#provider?.activateClosing();
  }

  #armMaximumDurationDeadline(session: CallSession): boolean {
    const deadlineAt =
      session.startedAt.getTime() + this.#dependencies.maxCallDurationMs;
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      this.#handleMaximumDuration(session);
      return false;
    }

    this.#maximumDurationTimer = setTimeout(
      () => this.#handleMaximumDuration(session),
      remainingMs,
    );
    return true;
  }

  #handleMaximumDuration(session: CallSession): void {
    if (this.#finished) return;
    this.#maximumDurationTimer = undefined;
    if (!this.#providerReady) {
      this.#endAtHardMaximum(session);
      return;
    }
    this.#makeClosingAvailable();
    if (this.#canRequestTimedSoftClosing()) {
      this.#requestTimedSoftClosing();
      return;
    }
    if (!this.#maximumDurationGraceUsed) {
      this.#maximumDurationGraceUsed = true;
      this.#maximumDurationTimer = setTimeout(
        () => this.#handleHardMaximumDuration(session),
        MAXIMUM_DURATION_GRACE_MS,
      );
      return;
    }
    this.#endAtHardMaximum(session);
  }

  #handleHardMaximumDuration(session: CallSession): void {
    if (this.#finished) return;
    this.#maximumDurationTimer = undefined;
    if (
      this.#conversationEnding.snapshot().phase === "soft_closing_offered" &&
      this.#softClosingResponseTimer !== undefined
    ) {
      return;
    }
    if (this.#canRequestTimedSoftClosing()) {
      this.#requestTimedSoftClosing();
      return;
    }
    this.#endAtHardMaximum(session);
  }

  #endAtHardMaximum(session: CallSession): void {
    this.#conversationEnding.markAbruptEnding();
    session.stateMachine.transition("request_end");
    this.#dependencies.socket.close(1000, "maximum duration reached");
    this.#finish("completed", "maximum_duration_reached");
  }

  #canRequestTimedSoftClosing(): boolean {
    return (
      this.#providerReady &&
      this.#lifecycleState === "IDLE" &&
      !this.#userTurnActive &&
      !this.#responseInProgress &&
      this.#pendingResponsePurpose === undefined
    );
  }

  #requestTimedSoftClosing(): void {
    this.#pendingResponsePurpose = "conversation";
    this.#pendingEndingAction = "soft_closing";
    this.#setLifecycleState("WAITING_RESPONSE");
    if (
      this.#provider?.requestResponse({
        goalState: this.#conversationGoals.snapshot(),
        endingAction: "soft_closing",
      })
    ) {
      return;
    }
    this.#pendingResponsePurpose = undefined;
    this.#pendingEndingAction = undefined;
    this.#setLifecycleState("IDLE");
    const session = this.#session;
    if (session !== undefined && !this.#maximumDurationGraceUsed) {
      this.#maximumDurationGraceUsed = true;
      this.#maximumDurationTimer = setTimeout(
        () => this.#handleHardMaximumDuration(session),
        MAXIMUM_DURATION_GRACE_MS,
      );
    }
  }

  #handleProviderEvent(event: RealtimeProviderEvent): void {
    if (this.#finished) return;
    const streamSid = this.#streamSid;
    switch (event.type) {
      case "realtime_lifecycle":
        this.#dependencies.logger.info("realtime_lifecycle_event", {
          realtimeEventType: event.eventType,
          occurredAt: event.occurredAt,
          lifecycleState: this.#lifecycleState,
          ...(event.itemRole === undefined
            ? {}
            : { conversationItemRole: event.itemRole }),
          ...(event.itemSequence === undefined
            ? {}
            : { conversationItemSequence: event.itemSequence }),
          ...(event.responseStatus === undefined
            ? {}
            : { responseStatus: event.responseStatus }),
          ...(event.responseReason === undefined
            ? {}
            : { responseReason: event.responseReason }),
        });
        return;
      case "session_configured":
        this.#dependencies.logger.info("realtime_session_configured", {
          ...(this.#session === undefined
            ? {}
            : { callSessionId: this.#session.id }),
          preset: event.preset,
        });
        return;
      case "response_started":
        this.#activeResponsePurpose =
          this.#pendingResponsePurpose ?? "conversation";
        this.#pendingResponsePurpose = undefined;
        this.#activeEndingAction =
          this.#pendingEndingAction ?? "continue";
        this.#pendingEndingAction = undefined;
        if (this.#responseInProgress) this.#logStall("D");
        this.#responseInProgress = true;
        this.#responseHasAudio = false;
        this.#bufferedAssistantAudio = [];
        this.#assistantAudioDone = false;
        this.#assistantOutputApproved = undefined;
        this.#responseTerminal = false;
        this.#playbackCompleted = false;
        this.#playbackCompletionMark = undefined;
        this.#overlapDropLogged = false;
        if (this.#lifecycleState === "USER_SPEAKING") {
          this.#provider?.cancelResponse();
          return;
        }
        this.#setLifecycleState("ASSISTANT_SPEAKING");
        return;
      case "output_audio":
        if (this.#lifecycleState === "USER_SPEAKING") {
          this.#provider?.cancelResponse();
          return;
        }
        if (streamSid !== undefined) {
          if (this.#dependencies.socket.readyState !== 1) {
            this.#logStall("F");
            return;
          }
          if (this.#lastUserSpeechStoppedAtMs !== undefined) {
            this.#responseStartLatenciesMs.push(
              Math.max(0, Date.now() - this.#lastUserSpeechStoppedAtMs),
            );
            this.#lastUserSpeechStoppedAtMs = undefined;
          }
          this.#responseInProgress = true;
          this.#responseHasAudio = true;
          if (this.#assistantOutputApproved) {
            if (!this.#send(createTwilioMediaMessage(streamSid, event.payload))) this.#logStall("F");
          } else if (this.#assistantOutputApproved === undefined) {
            this.#bufferedAssistantAudio.push(event.payload);
          }
        }
        return;
      case "output_audio_done":
        this.#assistantAudioDone = true;
        if (streamSid !== undefined && this.#assistantOutputApproved === undefined && this.#bufferedAssistantAudio.length > 0) {
          for (const payload of this.#bufferedAssistantAudio) {
            if (!this.#send(createTwilioMediaMessage(streamSid, payload))) this.#logStall("F");
          }
          this.#bufferedAssistantAudio = [];
          this.#assistantOutputApproved = true;
        }
        if (streamSid !== undefined && this.#responseHasAudio && this.#assistantOutputApproved) {
          const markName = `response-${++this.#markSequence}`; this.#playbackCompletionMark = markName;
          this.#send(createTwilioMarkMessage(streamSid, markName)); this.#setStageDeadline("G", 30_000);
        } else if (!this.#responseHasAudio || this.#assistantOutputApproved === false) {
          this.#playbackCompleted = true;
          this.#completeTurnIfReady();
        }
        return;
      case "input_speech_started": {
        this.#clearSoftClosingResponseTimer();
        this.#clearUserTurnPauseTimers();
        this.#userTurnFinalizationDue = false;
        const responseWasPending = this.#pendingResponsePurpose !== undefined;
        this.#pendingResponsePurpose = undefined;
        this.#pendingEndingAction = undefined;
        if (
          this.#dependencies.debugDisableBargeIn &&
          this.#lifecycleState === "ASSISTANT_SPEAKING"
        ) {
          this.#logTwilioEvent("twilio.overlap_speech.detected");
          return;
        }
        const playbackWasActive =
          this.#responseHasAudio && !this.#playbackCompleted;
        if (
          this.#responseInProgress ||
          responseWasPending ||
          (this.#lifecycleState === "WAITING_RESPONSE" &&
            !this.#userTurnActive)
        ) {
          this.#provider?.cancelResponse();
        }
        if (this.#responseInProgress || responseWasPending || playbackWasActive) {
          this.#interruptions += 1;
          this.#responseInProgress = false;
          if (streamSid !== undefined && playbackWasActive) {
            if (this.#send(createTwilioClearMessage(streamSid))) {
              this.#logTwilioEvent("twilio.clear.sent");
            } else {
              this.#logStall("F");
            }
          }
          this.#playbackCompletionMark = undefined;
        }
        this.#responseHasAudio = false;
        this.#responseTerminal = false;
        this.#playbackCompleted = false;
        this.#activeResponsePurpose = "conversation";
        this.#activeEndingAction = "continue";
        this.#startUserTurn();
        this.#setLifecycleState("USER_SPEAKING");
        return;
      }
      case "input_speech_stopped":
        this.#startUserTurn();
        this.#lastUserSpeechStoppedAtMs = Date.now();
        if (this.#lifecycleState === "USER_SPEAKING") {
          this.#setLifecycleState("WAITING_RESPONSE");
        }
        this.#scheduleUserTurnPauseActions();
        return;
      case "user_transcript":
        for (const category of detectUserEmergency(event.text)) {
          this.#dependencies.logger.error("realtime_safety_alert", { ...(this.#session ? { callSessionId: this.#session.id } : {}), safetyCategory: category });
          if (this.#session) this.#dependencies.onRealtimeSafetyAlert?.({ callSessionId: this.#session.id, category });
        }
        this.#conversationGoals.observeUserTranscript(event.text);
        this.#appendUserTurnTranscriptSegment(event.text);
        return;
      case "assistant_transcript":
        {
          const safety = evaluateAssistantOutputSafety(event.text);
          this.#assistantOutputApproved = safety.safe;
          if (safety.safe && streamSid !== undefined) {
            for (const payload of this.#bufferedAssistantAudio) {
              if (!this.#send(createTwilioMediaMessage(streamSid, payload))) this.#logStall("F");
            }
            if (this.#assistantAudioDone && this.#bufferedAssistantAudio.length > 0) {
              const markName = `response-${++this.#markSequence}`; this.#playbackCompletionMark = markName;
              this.#send(createTwilioMarkMessage(streamSid, markName)); this.#setStageDeadline("G", 30_000);
            }
          } else if (!safety.safe) {
            this.#dependencies.logger.error("assistant_output_blocked", { outputSafetyRule: safety.ruleId, ...(this.#session ? { callSessionId: this.#session.id } : {}) });
            this.#provider?.cancelResponse(); this.#playbackCompleted = true;
          }
          this.#bufferedAssistantAudio = [];
        }
        if (this.#activeResponsePurpose !== "backchannel") {
          this.#flushUserTurnTranscript();
          this.#appendTranscript("assistant", event.text);
          this.#conversationEnding.observeAssistantTranscript(
            event.text,
            this.#activeEndingAction,
          );
        }
        return;
      case "response_finished":
        this.#responseInProgress = false;
        this.#responseTerminal = true;
        if (event.status === "failed") this.#logStall("H", "openai_realtime");
        this.#completeTurnIfReady();
        return;
      case "provider_error":
        this.#logStall("H", "openai_realtime");
        this.#dependencies.logger.error("realtime_provider_failed", {
          reason: "realtime_provider_error",
          ...(this.#session === undefined
            ? {}
            : { callSessionId: this.#session.id }),
          ...(event.errorType === undefined
            ? {}
            : { providerErrorType: event.errorType }),
          ...(event.errorCode === undefined
            ? {}
            : { providerErrorCode: event.errorCode }),
          ...(event.errorParam === undefined
            ? {}
            : { providerErrorParam: event.errorParam }),
        });
        if (streamSid && this.#dependencies.systemErrorAudioBase64) { this.#send(createTwilioClearMessage(streamSid)); this.#send(createTwilioMediaMessage(streamSid, this.#dependencies.systemErrorAudioBase64)); }
        this.#dependencies.socket.close(1011, "service unavailable");
        this.#finish("failed", "realtime_provider_error");
        return;
      case "provider_disconnected":
        this.#logStall("H", "openai_realtime");
        if (streamSid && this.#dependencies.systemErrorAudioBase64) { this.#send(createTwilioClearMessage(streamSid)); this.#send(createTwilioMediaMessage(streamSid, this.#dependencies.systemErrorAudioBase64)); }
        this.#dependencies.socket.close(1011, "service unavailable");
        this.#finish("failed", "realtime_provider_error");
    }
  }

  #setLifecycleState(state: ConversationLifecycleState): void {
    if (this.#lifecycleState === state) return;
    this.#lifecycleState = state;
    if (state === "IDLE") this.#overlapDropLogged = false;
    if (this.#dependencies.debugRealtimeEventLogs) {
      this.#dependencies.logger.info("conversation_lifecycle_state_changed", {
        occurredAt: new Date().toISOString(),
        lifecycleState: state,
      });
    }
    switch (state) {
      case "IDLE":
        this.#clearStageDeadline();
        return;
      case "USER_SPEAKING":
        this.#setStageDeadline("C", 65_000);
        return;
      case "WAITING_RESPONSE":
        this.#setStageDeadline("D", 12_000);
        return;
      case "ASSISTANT_SPEAKING":
        this.#setStageDeadline("E", 12_000);
    }
  }

  #completeTurnIfReady(): void {
    if (
      !this.#responseTerminal ||
      (!this.#playbackCompleted && this.#responseHasAudio) ||
      this.#lifecycleState !== "ASSISTANT_SPEAKING"
    ) {
      return;
    }
    const completedPurpose = this.#activeResponsePurpose;
    this.#responseHasAudio = false;
    this.#responseTerminal = false;
    this.#playbackCompleted = false;
    this.#activeResponsePurpose = "conversation";
    if (completedPurpose === "backchannel") {
      this.#setLifecycleState("WAITING_RESPONSE");
      if (this.#userTurnFinalizationDue) {
        this.#requestConversationResponse();
      }
      return;
    }
    const endingSnapshot = this.#conversationEnding.snapshot();
    if (endingSnapshot.phase === "finalizing") {
      this.#completeNaturalConversationEnd();
      return;
    }
    this.#setLifecycleState("IDLE");
    if (endingSnapshot.phase === "soft_closing_offered") {
      this.#armSoftClosingResponseTimer();
    }
  }

  #armSoftClosingResponseTimer(): void {
    this.#clearSoftClosingResponseTimer();
    this.#softClosingResponseTimer = setTimeout(() => {
      this.#softClosingResponseTimer = undefined;
      if (
        !this.#finished &&
        this.#conversationEnding.snapshot().phase === "soft_closing_offered"
      ) {
        this.#completeNaturalConversationEnd();
      }
    }, SOFT_CLOSING_RESPONSE_WAIT_MS);
  }

  #clearSoftClosingResponseTimer(): void {
    if (this.#softClosingResponseTimer !== undefined) {
      clearTimeout(this.#softClosingResponseTimer);
      this.#softClosingResponseTimer = undefined;
    }
  }

  #completeNaturalConversationEnd(): void {
    if (this.#finished) return;
    const state = this.#session?.stateMachine.state;
    if (
      state === "stream_requested" ||
      state === "stream_connected" ||
      state === "realtime_connecting" ||
      state === "active"
    ) {
      this.#session?.stateMachine.transition("request_end");
    }
    this.#dependencies.socket.close(1000, "conversation ended");
    this.#finish("completed", "natural_conversation_end");
  }

  #armFirstMediaDeadline(): void {
    this.#firstMediaTimer = setTimeout(() => {
      if (!this.#finished && this.#twilioMediaReceivedCount === 0) {
        this.#logStall("A");
      }
    }, 5_000);
  }

  #setStageDeadline(category: ConversationStallCategory, timeoutMs: number): void {
    this.#clearStageDeadline();
    this.#stageTimer = setTimeout(() => {
      if (!this.#finished) this.#logStall(category);
    }, timeoutMs);
  }

  #clearStageDeadline(): void {
    if (this.#stageTimer !== undefined) {
      clearTimeout(this.#stageTimer);
      this.#stageTimer = undefined;
    }
  }

  #startUserTurn(): void {
    if (this.#userTurnActive) return;
    this.#userTurnActive = true;
    this.#userTurnFinalizationDue = false;
    this.#userTurnMaximumReached = false;
    this.#userTurnStartedAtMs = Date.now();
    this.#userTurnTranscriptSegments.length = 0;
    this.#turnMaximumTimer = setTimeout(() => {
      this.#turnMaximumTimer = undefined;
      this.#userTurnMaximumReached = true;
      if (this.#lifecycleState === "WAITING_RESPONSE") {
        this.#scheduleUserTurnFinalization(USER_TURN_MAX_SETTLE_MS);
      }
    }, USER_TURN_MAX_DURATION_MS);
    this.#logUserTurnEvent("started");
  }

  #scheduleUserTurnPauseActions(): void {
    this.#clearUserTurnPauseTimers();
    const finalizationDelay = this.#userTurnMaximumReached
      ? USER_TURN_MAX_SETTLE_MS
      : USER_TURN_FINAL_SILENCE_MS;
    if (!this.#userTurnMaximumReached) {
      this.#turnBackchannelTimer = setTimeout(() => {
        this.#turnBackchannelTimer = undefined;
        this.#requestBackchannel();
      }, USER_TURN_BACKCHANNEL_DELAY_MS);
    }
    this.#scheduleUserTurnFinalization(finalizationDelay);
  }

  #scheduleUserTurnFinalization(delayMs: number): void {
    if (this.#turnFinalizationTimer !== undefined) {
      clearTimeout(this.#turnFinalizationTimer);
    }
    this.#turnFinalizationTimer = setTimeout(() => {
      this.#turnFinalizationTimer = undefined;
      this.#userTurnFinalizationDue = true;
      this.#requestConversationResponse();
    }, delayMs);
  }

  #requestBackchannel(): void {
    if (
      this.#finished ||
      !this.#userTurnActive ||
      this.#lifecycleState !== "WAITING_RESPONSE" ||
      this.#responseInProgress ||
      this.#pendingResponsePurpose !== undefined
    ) {
      return;
    }
    this.#pendingResponsePurpose = "backchannel";
    if (!this.#provider?.requestBackchannel()) {
      this.#pendingResponsePurpose = undefined;
      this.#logStall("D");
    }
  }

  #requestConversationResponse(): void {
    if (
      this.#finished ||
      !this.#userTurnActive ||
      this.#lifecycleState !== "WAITING_RESPONSE" ||
      this.#responseInProgress ||
      this.#pendingResponsePurpose !== undefined
    ) {
      return;
    }
    const currentUserText = this.#userTurnTranscriptSegments.join("\n");
    const endingTransition =
      this.#conversationEnding.observeUserTranscript(currentUserText);
    if (endingTransition.resumedAfterSoftClosing) {
      this.#provider?.resumeConversation();
    }
    const endingAction = this.#conversationEnding.nextResponseAction();
    this.#pendingResponsePurpose = "conversation";
    this.#pendingEndingAction = endingAction;
    if (
      !this.#provider?.requestResponse({
        goalState: this.#conversationGoals.snapshot(),
        endingAction,
      })
    ) {
      this.#pendingResponsePurpose = undefined;
      this.#pendingEndingAction = undefined;
      this.#logStall("D");
      return;
    }
    this.#logUserTurnEvent("finalized");
    this.#flushUserTurnTranscript();
    this.#clearAllUserTurnTimers();
    this.#userTurnActive = false;
    this.#userTurnFinalizationDue = false;
    this.#userTurnMaximumReached = false;
    this.#userTurnStartedAtMs = undefined;
  }

  #appendUserTurnTranscriptSegment(text: string): void {
    const normalizedText = text.trim();
    if (normalizedText.length === 0) return;
    if (!this.#userTurnActive) {
      this.#conversationEnding.observeUserTranscript(normalizedText);
      this.#appendTranscript("user", normalizedText);
      return;
    }
    this.#userTurnTranscriptSegments.push(normalizedText);
  }

  #flushUserTurnTranscript(): void {
    if (this.#userTurnTranscriptSegments.length === 0) return;
    this.#appendTranscript("user", this.#userTurnTranscriptSegments.join("\n"));
    this.#userTurnTranscriptSegments.length = 0;
  }

  #clearUserTurnPauseTimers(): void {
    if (this.#turnBackchannelTimer !== undefined) {
      clearTimeout(this.#turnBackchannelTimer);
      this.#turnBackchannelTimer = undefined;
    }
    if (this.#turnFinalizationTimer !== undefined) {
      clearTimeout(this.#turnFinalizationTimer);
      this.#turnFinalizationTimer = undefined;
    }
  }

  #clearAllUserTurnTimers(): void {
    this.#clearUserTurnPauseTimers();
    if (this.#turnMaximumTimer !== undefined) {
      clearTimeout(this.#turnMaximumTimer);
      this.#turnMaximumTimer = undefined;
    }
  }

  #logUserTurnEvent(action: "started" | "finalized"): void {
    if (!this.#dependencies.debugRealtimeEventLogs) return;
    this.#dependencies.logger.info("logical_user_turn_event", {
      action,
      occurredAt: new Date().toISOString(),
      segmentCount: this.#userTurnTranscriptSegments.length,
      ...(this.#userTurnStartedAtMs === undefined
        ? {}
        : { durationMs: Math.max(0, Date.now() - this.#userTurnStartedAtMs) }),
    });
  }

  #logStall(
    category: ConversationStallCategory,
    transportSide?: "twilio_media" | "openai_realtime",
  ): void {
    this.#dependencies.logger.error("conversation_stall_detected", {
      occurredAt: new Date().toISOString(),
      lifecycleState: this.#lifecycleState,
      stallCategory: category,
      ...(transportSide === undefined ? {} : { transportSide }),
    });
  }

  #logTwilioEvent(twilioEventType: TwilioLifecycleEventType): void {
    if (!this.#dependencies.debugRealtimeEventLogs) return;
    this.#dependencies.logger.info("twilio_lifecycle_event", {
      occurredAt: new Date().toISOString(),
      lifecycleState: this.#lifecycleState,
      twilioEventType,
    });
  }

  #appendTranscript(
    speaker: "user" | "assistant",
    text: string,
  ): void {
    const normalizedText = text.trim();
    if (normalizedText.length === 0) return;
    this.#transcript.push({
      sequence: this.#transcript.length + 1,
      speaker,
      text: normalizedText,
      observed_at: new Date().toISOString(),
    });
  }

  #rejectInvalidSession(): void {
    this.#dependencies.logger.error("media_stream_rejected", {
      reason: "invalid_session",
    });
    this.#dependencies.socket.close(1008, "invalid session");
  }

  #send(message: string): boolean {
    if (this.#dependencies.socket.readyState === 1) {
      this.#dependencies.socket.send(message);
      return true;
    }
    return false;
  }

  #finish(
    outcome: CallCompletedV1["data"]["outcome"],
    reason: CallCompletedV1["data"]["disconnect_reason"],
  ): void {
    if (this.#finished) return;
    if (
      reason === "media_stream_disconnected" ||
      reason === "realtime_provider_error" ||
      reason === "gateway_shutdown"
    ) {
      this.#conversationEnding.markAbruptEnding();
    }
    this.#finished = true;
    if (this.#maximumDurationTimer !== undefined) {
      clearTimeout(this.#maximumDurationTimer);
      this.#maximumDurationTimer = undefined;
    }
    if (this.#closingCueTimer !== undefined) {
      clearTimeout(this.#closingCueTimer);
      this.#closingCueTimer = undefined;
    }
    if (this.#firstMediaTimer !== undefined) {
      clearTimeout(this.#firstMediaTimer);
      this.#firstMediaTimer = undefined;
    }
    this.#clearSoftClosingResponseTimer();
    this.#flushUserTurnTranscript();
    this.#clearAllUserTurnTimers();
    this.#userTurnActive = false;
    this.#userTurnFinalizationDue = false;
    this.#userTurnMaximumReached = false;
    this.#userTurnStartedAtMs = undefined;
    this.#pendingResponsePurpose = undefined;
    this.#pendingEndingAction = undefined;
    this.#clearStageDeadline();
    this.#unsubscribeProvider?.();
    this.#unsubscribeProvider = undefined;
    this.#provider?.close();
    this.#provider = undefined;
    this.#providerReady = false;
    this.#responseInProgress = false;
    this.#responseHasAudio = false;
    this.#responseTerminal = false;
    this.#playbackCompleted = false;
    this.#playbackCompletionMark = undefined;
    this.#activeEndingAction = "continue";
    this.#streamSid = undefined;
    this.#pendingInputAudio.length = 0;
    this.#twilioMediaSequenceNumbers.clear();

    const session = this.#session;
    if (session === undefined) return;
    if (outcome === "failed" || outcome === "incomplete") {
      session.stateMachine.transition("fail");
    } else {
      session.stateMachine.transition("stream_stopped");
    }

    const endedAt = new Date();
    const event = createCallCompletedV1({
      callSessionId: session.id,
      direction: session.direction,
      outcome,
      startedAt: session.startedAt,
      endedAt,
      disconnectReason: reason,
    });
    const endingSnapshot = this.#conversationEnding.snapshot();
    const endedAfterExplicitGoodbye =
      endingSnapshot.explicitGoodbyeObserved &&
      (reason === "natural_conversation_end" || reason === "remote_hangup");
    const transcriptEvent = createConversationTranscriptReadyV1({
      callSessionId: session.id,
      ...(session.subject ? { subject: session.subject } : {}),
      preset: this.#dependencies.conversationPresetName,
      startedAt: session.startedAt,
      endedAt,
      completionReason: reason,
      familyContextSnapshot: this.#familyContextSnapshot,
      familyCareSettingsSnapshot: this.#familyCareSettingsSnapshot,
      transcript: this.#transcript,
      responseStartLatenciesMs: this.#responseStartLatenciesMs,
      interruptions: this.#interruptions,
      initiatedBy: session.direction === "inbound" ? "user" : "mimoria",
      callSequenceNumber: this.#callSequenceNumber,
      introPolicyVersion: MIMORIA_INTRO_POLICY_VERSION,
      conversationPolicyVersion: MIMORIA_CONVERSATION_POLICY_VERSION,
      conversationEnd: {
        explicitGoodbyeObserved: endingSnapshot.explicitGoodbyeObserved,
        endedAfterExplicitGoodbye,
        abruptEnding: endingSnapshot.abruptEnding,
      },
    });
    const uxMetricsEvent = createConversationUxMetricsV1({
      transcriptEvent,
      goalCoverage: this.#conversationGoals.coverage(),
      conversationEnd: {
        explicit_goodbye_observed:
          endingSnapshot.explicitGoodbyeObserved,
        ended_after_explicit_goodbye: endedAfterExplicitGoodbye,
        soft_closing_offered: endingSnapshot.softClosingOffered,
        continued_after_soft_closing:
          endingSnapshot.continuedAfterSoftClosing,
        abrupt_ending: endingSnapshot.abruptEnding,
        closing_attempts: endingSnapshot.closingAttempts,
        closing_retry_count: endingSnapshot.closingRetryCount,
        closing_response_length_chars:
          endingSnapshot.closingResponseLengthChars,
      },
    });
    this.#dependencies.sessions.delete(session.id);
    this.#dependencies.onCompleted(event);
    this.#dependencies.onTranscriptReady(transcriptEvent);
    this.#dependencies.onUxMetrics?.(uxMetricsEvent);
    this.#dependencies.logger.info("call_completed", {
      callSessionId: session.id,
      state: session.stateMachine.state,
      durationMs: event.data.duration_ms,
      outcome,
      reason,
    });
    this.#dependencies.logger.info("conversation_metrics_recorded", {
      callSessionId: session.id,
      preset: transcriptEvent.data.preset,
      durationMs: transcriptEvent.data.duration_ms,
      userTurns: transcriptEvent.data.metrics.user_turns,
      assistantTurns: transcriptEvent.data.metrics.assistant_turns,
      averageAssistantResponseLengthChars:
        transcriptEvent.data.metrics.average_assistant_response_length_chars,
      maximumAssistantResponseLengthChars:
        uxMetricsEvent.data.assistant_response_length.maximum_chars,
      responsesOver80Chars:
        uxMetricsEvent.data.assistant_response_length.over_80_chars_turns,
      averageQuestionsPerAssistantTurn:
        uxMetricsEvent.data.questions.average_per_assistant_turn,
      maximumQuestionsInOneTurn:
        uxMetricsEvent.data.questions.maximum_in_one_turn,
      multiQuestionTurns: uxMetricsEvent.data.questions.multi_question_turns,
      closingResponseLengthChars:
        uxMetricsEvent.data.conversation_end?.closing_response_length_chars ??
        null,
      explicitGoodbyeObserved:
        uxMetricsEvent.data.conversation_end?.explicit_goodbye_observed ?? false,
      endedAfterExplicitGoodbye:
        uxMetricsEvent.data.conversation_end?.ended_after_explicit_goodbye ??
        false,
      softClosingOffered:
        uxMetricsEvent.data.conversation_end?.soft_closing_offered ?? false,
      continuedAfterSoftClosing:
        uxMetricsEvent.data.conversation_end?.continued_after_soft_closing ??
        false,
      abruptEnding:
        uxMetricsEvent.data.conversation_end?.abrupt_ending ?? false,
      closingRetryCount:
        uxMetricsEvent.data.conversation_end?.closing_retry_count ?? 0,
      goalCoverage: uxMetricsEvent.data.goal_coverage,
      responseStartLatencyMs:
        transcriptEvent.data.metrics.response_start_latency.average_ms,
      interruptions: transcriptEvent.data.metrics.interruptions,
      reason,
    });
  }
}

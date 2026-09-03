import { afterEach, describe, expect, it, vi } from "vitest";

import type { CallCompletedV1 } from "../../packages/contracts/src/call-completed-v1.js";
import type { ConversationTranscriptReadyV1 } from "../../packages/contracts/src/conversation-transcript-ready-v1.js";
import type { ConversationUxMetricsV1 } from "../../packages/contracts/src/conversation-ux-metrics-v1.js";
import type { SubjectIdentityV1 } from "../../packages/contracts/src/subject-identity-v1.js";
import { CallSessionRegistry } from "../../apps/voice-gateway/src/call/session-registry.js";
import {
  FamilyContextFetchError,
  type FamilyConversationContextReader,
} from "../../apps/voice-gateway/src/family/family-conversation-context-client.js";
import type { SeniorEngagementCallStarter } from "../../apps/voice-gateway/src/engagement/senior-engagement-client.js";
import {
  FamilyCareSettingsFetchError,
  SAFE_FAMILY_CARE_SETTINGS,
  type FamilyCareSettings,
  type FamilyCareSettingsReader,
} from "../../apps/voice-gateway/src/family/family-care-settings-client.js";
import { TwilioOpenAiBridge, type MediaSocket } from "../../apps/voice-gateway/src/media/twilio-openai-bridge.js";
import type { SafeLogger } from "../../apps/voice-gateway/src/observability/safe-logger.js";
import type {
  RealtimeProviderEvent,
  RealtimeProviderEventListener,
  RealtimeProviderSession,
  ConversationResponseContext,
  RealtimeProviderInitialization,
} from "../../apps/voice-gateway/src/providers/realtime-provider.js";

class FakeSocket implements MediaSocket {
  readyState = 1;
  readonly sent: string[] = [];
  readonly close = vi.fn();

  send(data: string): void {
    this.sent.push(data);
  }
}

class FakeProvider implements RealtimeProviderSession {
  readonly connect = vi.fn(async (): Promise<void> => undefined);
  readonly startConversation = vi.fn();
  readonly requestResponse = vi.fn((context: ConversationResponseContext) => {
    void context;
    return true;
  });
  readonly requestBackchannel = vi.fn(() => true);
  readonly activateClosing = vi.fn();
  readonly resumeConversation = vi.fn();
  readonly appendInputAudio = vi.fn(() => true);
  readonly cancelResponse = vi.fn();
  readonly close = vi.fn();
  readonly unsubscribe = vi.fn(() => {
    this.#listener = undefined;
  });
  #listener: RealtimeProviderEventListener | undefined;

  onEvent(listener: RealtimeProviderEventListener): () => void {
    this.#listener = listener;
    return this.unsubscribe;
  }

  emit(event: RealtimeProviderEvent): void {
    this.#listener?.(event);
  }
}

class PendingProvider extends FakeProvider {
  #resolveConnection = (): void => undefined;
  readonly #connection = new Promise<void>((resolve) => {
    this.#resolveConnection = resolve;
  });
  override readonly connect = vi.fn(() => this.#connection);

  resolveConnection(): void {
    this.#resolveConnection();
  }
}

const silentLogger: SafeLogger = {
  info: vi.fn(),
  error: vi.fn(),
};

const debugDefaults = {
  debugRealtimeEventLogs: false,
  debugDisableBargeIn: false,
  debugSimplePrompt: false,
} as const;

function createStartedSession(
  sessions: CallSessionRegistry,
  subject?: SubjectIdentityV1,
) {
  const session = sessions.createInbound(subject);
  session.stateMachine.transition("validate_webhook");
  session.stateMachine.transition("request_stream");
  return session;
}

async function createLifecycleHarness(
  onTranscriptReady: (event: ConversationTranscriptReadyV1) => void = vi.fn(),
) {
  const sessions = new CallSessionRegistry();
  const session = createStartedSession(sessions);
  const provider = new FakeProvider();
  const socket = new FakeSocket();
  const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
  const bridge = new TwilioOpenAiBridge({
    ...debugDefaults,
    debugRealtimeEventLogs: true,
    socket,
    sessions,
    providerFactory: () => provider,
    logger,
    conversationPresetName: "A_STANDARD",
    closingCueMs: 240_000,
    maxCallDurationMs: 330_000,
    onCompleted: vi.fn(),
    onTranscriptReady,
  });
  const streamSid = "MZ-stall-classification";
  await bridge.handleMessage(
    JSON.stringify({
      event: "start",
      streamSid,
      start: { customParameters: { callSessionId: session.id } },
    }),
  );
  return { bridge, provider, socket, logger, streamSid };
}

function expectStallCategory(
  logger: SafeLogger,
  category: "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H",
): void {
  expect(logger.error).toHaveBeenCalledWith(
    "conversation_stall_detected",
    expect.objectContaining({ stallCategory: category }),
  );
}

describe("TwilioOpenAiBridge", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses the person-scoped persisted call sequence for the Realtime intro", async () => {
    const subject = {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    };
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions, subject);
    const provider = new FakeProvider();
    const providerFactory = vi.fn(() => provider);
    const seniorEngagementClient: SeniorEngagementCallStarter = {
      prepareCall: vi.fn(async () => ({
        accepted: true,
        call_sequence_number: 3,
        contact_preference: "active" as const,
      })),
    };
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket: new FakeSocket(),
      sessions,
      providerFactory,
      seniorEngagementClient,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 330_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(JSON.stringify({
      event: "start",
      streamSid: "MZ-call-sequence",
      start: { customParameters: { callSessionId: session.id } },
    }));

    expect(providerFactory).toHaveBeenCalledWith({
      familyContext: [],
      followUpTopics: [],
      callSequenceNumber: 3,
    });
    expect(seniorEngagementClient.prepareCall).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: session.id,
        initiatedBy: "user",
        introPolicyVersion: "family_supported_ai_v1",
        conversationPolicyVersion: "senior_conversation_v5",
      }),
    );
    bridge.handleSocketClosed();
  });

  it("suppresses a future outbound conversation after an explicit user opt-out", async () => {
    const subject = {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    };
    const sessions = new CallSessionRegistry();
    const session = sessions.createOutbound(subject);
    session.stateMachine.transition("validate_webhook");
    session.stateMachine.transition("request_stream");
    const socket = new FakeSocket();
    const providerFactory = vi.fn(() => new FakeProvider());
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory,
      seniorEngagementClient: {
        prepareCall: vi.fn(async () => ({
          accepted: false,
          call_sequence_number: 4,
          contact_preference: "paused_by_user" as const,
        })),
      },
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 330_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(JSON.stringify({
      event: "start",
      streamSid: "MZ-paused-outbound",
      start: { customParameters: { callSessionId: session.id } },
    }));

    expect(providerFactory).not.toHaveBeenCalled();
    expect(socket.close).toHaveBeenCalledWith(1000, "contact preference paused");
    expect(session.stateMachine.state).toBe("completed");
  });

  it("fetches subject-scoped family context before creating the Realtime provider", async () => {
    const subject = {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    };
    const contexts = [{
      id: "00000000-0000-4000-8000-000000000001",
      content: "今週末、孫の水泳大会があります",
      status: "active" as const,
      usage_mode: "one_time" as const,
      expires_at: "2026-09-06T14:59:59.999Z",
      last_discussed_at: null,
    }];
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions, subject);
    const provider = new FakeProvider();
    const providerFactory = vi.fn(
      (initialization?: RealtimeProviderInitialization) => {
        void initialization;
        return provider;
      },
    );
    const familyContextClient: FamilyConversationContextReader = {
      fetchActive: vi.fn(async () => contexts),
    };
    const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
    const transcriptEvents: ConversationTranscriptReadyV1[] = [];
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket: new FakeSocket(),
      sessions,
      providerFactory,
      familyContextClient,
      logger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 180_000,
      onCompleted: vi.fn(),
      onTranscriptReady: (event) => transcriptEvents.push(event),
    });

    await bridge.handleMessage(JSON.stringify({
      event: "start",
      streamSid: "MZ-context",
      start: { customParameters: { callSessionId: session.id } },
    }));

    expect(familyContextClient.fetchActive).toHaveBeenCalledWith(subject);
    expect(providerFactory).toHaveBeenCalledWith({
      familyContext: contexts,
      followUpTopics: [],
      callSequenceNumber: 1,
    });
    expect(provider.connect).toHaveBeenCalledOnce();
    expect(provider.startConversation).toHaveBeenCalledOnce();
    expect(logger.info).toHaveBeenCalledWith(
      "family_context_fetch_succeeded",
      expect.objectContaining({
        familyId: subject.family_id,
        familyContextCount: 1,
      }),
    );
    bridge.handleSocketClosed();
    expect(transcriptEvents[0]?.data.family_context_snapshot).toEqual([{
      context_id: contexts[0]?.id,
      content: contexts[0]?.content,
    }]);
  });

  it("passes subject-scoped analysis follow-ups into the Realtime provider", async () => {
    const subject = {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    };
    const followUpTopics = [{
      topic: "食事量の変化を自然に確認する",
      reason: "前回は普段の半分と話していた",
      priority: "high" as const,
      required: true,
    }];
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions, subject);
    const provider = new FakeProvider();
    const providerFactory = vi.fn(() => provider);
    const followUpContextReader = {
      fetchForSubject: vi.fn(async () => followUpTopics),
    };
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket: new FakeSocket(),
      sessions,
      providerFactory,
      followUpContextReader,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 180_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(JSON.stringify({
      event: "start",
      streamSid: "MZ-follow-up",
      start: { customParameters: { callSessionId: session.id } },
    }));

    expect(followUpContextReader.fetchForSubject).toHaveBeenCalledWith(subject);
    expect(providerFactory).toHaveBeenCalledWith({
      familyContext: [],
      followUpTopics,
      callSequenceNumber: 1,
    });
    bridge.handleSocketClosed();
  });

  it("applies subject-scoped care settings and snapshots privacy for post-call sharing", async () => {
    const subject = {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    };
    const settings: FamilyCareSettings = {
      ...SAFE_FAMILY_CARE_SETTINGS,
      ai: {
        speaking_speed: "fast",
        personality: "friendly_female",
        voice_gender: "male",
      },
      privacy: {
        ...SAFE_FAMILY_CARE_SETTINGS.privacy,
        general_health: "family_share",
        daily_life: "ai_only",
      },
    };
    const reader: FamilyCareSettingsReader = {
      fetchForSubject: vi.fn(async () => settings),
    };
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions, subject);
    const provider = new FakeProvider();
    const providerFactory = vi.fn(() => provider);
    const transcriptEvents: ConversationTranscriptReadyV1[] = [];
    const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket: new FakeSocket(),
      sessions,
      providerFactory,
      familyCareSettingsClient: reader,
      logger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 180_000,
      onCompleted: vi.fn(),
      onTranscriptReady: (event) => transcriptEvents.push(event),
    });

    await bridge.handleMessage(JSON.stringify({
      event: "start",
      streamSid: "MZ-settings",
      start: { customParameters: { callSessionId: session.id } },
    }));

    expect(reader.fetchForSubject).toHaveBeenCalledWith(subject);
    expect(providerFactory).toHaveBeenCalledWith({
      familyContext: [],
      followUpTopics: [],
      callSequenceNumber: 1,
      careSettings: settings,
    });
    expect(logger.info).toHaveBeenCalledWith(
      "family_care_settings_fetch_succeeded",
      expect.objectContaining({ familyId: subject.family_id }),
    );
    bridge.handleSocketClosed();
    expect(transcriptEvents[0]?.data.family_care_settings_snapshot).toEqual({
      ai: settings.ai,
      privacy: settings.privacy,
    });
  });

  it("continues the call with sharing suppressed when care settings fail", async () => {
    const subject = {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    };
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions, subject);
    const provider = new FakeProvider();
    const providerFactory = vi.fn(() => provider);
    const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
    const failure = new FamilyCareSettingsFetchError("timeout");
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket: new FakeSocket(),
      sessions,
      providerFactory,
      familyCareSettingsClient: {
        fetchForSubject: vi.fn(async () => Promise.reject(failure)),
      },
      logger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 180_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(JSON.stringify({
      event: "start",
      streamSid: "MZ-settings-failure",
      start: { customParameters: { callSessionId: session.id } },
    }));

    expect(providerFactory).toHaveBeenCalledWith({
      familyContext: [],
      followUpTopics: [],
      callSequenceNumber: 1,
      careSettings: SAFE_FAMILY_CARE_SETTINGS,
    });
    expect(provider.startConversation).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith(
      "family_care_settings_fetch_failed",
      expect.objectContaining({
        familyId: subject.family_id,
        familyCareSettingsFetchFailureReason: "timeout",
      }),
    );
    bridge.handleSocketClosed();
  });

  it("starts Realtime normally when Family API returns no active context", async () => {
    const subject = {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    };
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions, subject);
    const provider = new FakeProvider();
    const providerFactory = vi.fn(() => provider);
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket: new FakeSocket(),
      sessions,
      providerFactory,
      familyContextClient: { fetchActive: vi.fn(async () => []) },
      logger: { info: vi.fn(), error: vi.fn() },
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 180_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(JSON.stringify({
      event: "start",
      streamSid: "MZ-no-context",
      start: { customParameters: { callSessionId: session.id } },
    }));

    expect(providerFactory).toHaveBeenCalledWith({
      familyContext: [],
      followUpTopics: [],
      callSequenceNumber: 1,
    });
    expect(provider.startConversation).toHaveBeenCalledOnce();
    bridge.handleSocketClosed();
  });

  it.each([
    new FamilyContextFetchError("timeout"),
    new FamilyContextFetchError("http_error", { httpStatus: 500 }),
    new FamilyContextFetchError("malformed_response"),
  ])("continues without context when Family API fails: $reason", async (failure) => {
    const subject = {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    };
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions, subject);
    const provider = new FakeProvider();
    const providerFactory = vi.fn(() => provider);
    const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket: new FakeSocket(),
      sessions,
      providerFactory,
      familyContextClient: {
        fetchActive: vi.fn(async () => Promise.reject(failure)),
      },
      logger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 180_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(JSON.stringify({
      event: "start",
      streamSid: "MZ-context-failure",
      start: { customParameters: { callSessionId: session.id } },
    }));

    expect(providerFactory).toHaveBeenCalledWith({
      familyContext: [],
      followUpTopics: [],
      callSequenceNumber: 1,
    });
    expect(provider.startConversation).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith(
      "family_context_fetch_failed",
      expect.objectContaining({
        familyId: subject.family_id,
        familyContextFetchFailureReason: failure.reason,
      }),
    );
    bridge.handleSocketClosed();
  });

  it("keeps Family A and Family B context isolated by the resolved call subject", async () => {
    const subjectA = {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    };
    const subjectB = {
      family_id: "00000000-0000-4000-8000-000000000020",
      person_id: "00000000-0000-4000-8000-000000000021",
    };
    const contextByFamily = new Map([
      [subjectA.family_id, [{
        id: "00000000-0000-4000-8000-000000000001",
        content: "Family A only",
        status: "active" as const,
        usage_mode: "one_time" as const,
        expires_at: null,
        last_discussed_at: null,
      }]],
      [subjectB.family_id, [{
        id: "00000000-0000-4000-8000-000000000002",
        content: "Family B only",
        status: "active" as const,
        usage_mode: "ongoing" as const,
        expires_at: null,
        last_discussed_at: "2026-09-01T06:00:00.000Z",
      }]],
    ]);
    const reader: FamilyConversationContextReader = {
      fetchActive: vi.fn(async (subject) => contextByFamily.get(subject.family_id) ?? []),
    };
    const initializations: RealtimeProviderInitialization[] = [];

    for (const [index, subject] of [subjectA, subjectB].entries()) {
      const sessions = new CallSessionRegistry();
      const session = createStartedSession(sessions, subject);
      const provider = new FakeProvider();
      const bridge = new TwilioOpenAiBridge({
        ...debugDefaults,
        socket: new FakeSocket(),
        sessions,
        providerFactory: (initialization) => {
          if (initialization) initializations.push(initialization);
          return provider;
        },
        familyContextClient: reader,
        logger: { info: vi.fn(), error: vi.fn() },
        conversationPresetName: "A_STANDARD",
        closingCueMs: 240_000,
        maxCallDurationMs: 180_000,
        onCompleted: vi.fn(),
        onTranscriptReady: vi.fn(),
      });
      await bridge.handleMessage(JSON.stringify({
        event: "start",
        streamSid: `MZ-isolation-${index}`,
        start: { customParameters: { callSessionId: session.id } },
      }));
      bridge.handleSocketClosed();
    }

    expect(initializations[0]?.familyContext.map((item) => item.content)).toEqual([
      "Family A only",
    ]);
    expect(initializations[1]?.familyContext.map((item) => item.content)).toEqual([
      "Family B only",
    ]);
  });

  it("clears buffered Twilio audio when the caller interrupts", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 180_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    provider.emit({ type: "output_audio", payload: "base64-audio" });
    provider.emit({ type: "input_speech_started" });

    expect(provider.cancelResponse).toHaveBeenCalledOnce();
    expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
      event: "clear",
      streamSid: "MZtest",
    });

    bridge.handleSocketClosed();
  });

  it("does not answer a sentence-ending fragment before stable silence", async () => {
    vi.useFakeTimers();
    const { bridge, provider } = await createLifecycleHarness();

    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "input_speech_stopped" });
    provider.emit({ type: "user_transcript", text: "今日は元気です。" });
    await vi.advanceTimersByTimeAsync(1_500);

    expect(provider.requestBackchannel).not.toHaveBeenCalled();
    expect(provider.requestResponse).not.toHaveBeenCalled();
    provider.emit({ type: "input_speech_started" });
    await vi.advanceTimersByTimeAsync(3_500);
    expect(provider.requestResponse).not.toHaveBeenCalled();
    bridge.handleSocketClosed();
  });

  it("aggregates three speech segments before requesting one response", async () => {
    vi.useFakeTimers();
    const transcriptEvents: ConversationTranscriptReadyV1[] = [];
    const { bridge, provider, streamSid } = await createLifecycleHarness((event) =>
      transcriptEvents.push(event),
    );

    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "input_speech_stopped" });
    provider.emit({ type: "user_transcript", text: "今日はスーパーに行ってね" });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(provider.requestResponse).not.toHaveBeenCalled();

    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "input_speech_stopped" });
    provider.emit({ type: "user_transcript", text: "そこで昔の友達に会ったのよ" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(provider.requestResponse).not.toHaveBeenCalled();

    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "input_speech_stopped" });
    provider.emit({ type: "user_transcript", text: "久しぶりだったから嬉しかったわ" });
    await vi.advanceTimersByTimeAsync(2_200);
    expect(provider.requestBackchannel).toHaveBeenCalledOnce();
    expect(provider.requestResponse).not.toHaveBeenCalled();

    provider.emit({ type: "response_started" });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });
    await vi.advanceTimersByTimeAsync(1_300);
    expect(provider.requestResponse).toHaveBeenCalledOnce();
    expect(provider.requestResponse).toHaveBeenCalledWith({
      endingAction: "continue",
      goalState: {
        meal: "unknown",
        sleep: "unknown",
        outing: "observed",
        mood: "observed",
        activity: "unknown",
        health_self_report: "unknown",
        recent_events: "observed",
      },
    });

    provider.emit({ type: "response_started" });
    provider.emit({
      type: "assistant_transcript",
      text: "それは嬉しかったですね。久しぶりだったんですか？",
    });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });

    await bridge.handleMessage(JSON.stringify({ event: "stop", streamSid }));

    expect(provider.requestResponse).toHaveBeenCalledOnce();
    expect(provider.requestBackchannel).toHaveBeenCalledOnce();
    expect(transcriptEvents).toHaveLength(1);
    expect(transcriptEvents[0]?.data.transcript).toEqual([
      expect.objectContaining({
        sequence: 1,
        speaker: "user",
        text:
          "今日はスーパーに行ってね\nそこで昔の友達に会ったのよ\n久しぶりだったから嬉しかったわ",
      }),
      expect.objectContaining({
        sequence: 2,
        speaker: "assistant",
        text: "それは嬉しかったですね。久しぶりだったんですか？",
      }),
    ]);
  });

  it("uses one short backchannel before finalizing after stable silence", async () => {
    vi.useFakeTimers();
    const { bridge, provider, socket, streamSid } = await createLifecycleHarness();

    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "input_speech_stopped" });
    provider.emit({ type: "user_transcript", text: "今日は元気です" });
    await vi.advanceTimersByTimeAsync(2_199);
    expect(provider.requestBackchannel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(provider.requestBackchannel).toHaveBeenCalledOnce();
    expect(provider.requestResponse).not.toHaveBeenCalled();

    provider.emit({ type: "response_started" });
    provider.emit({ type: "output_audio", payload: "base64-backchannel" });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });
    const markMessage = socket.sent
      .map((message) => JSON.parse(message))
      .find((message) => message.event === "mark");
    await bridge.handleMessage(
      JSON.stringify({
        event: "mark",
        streamSid,
        mark: { name: markMessage.mark.name },
      }),
    );

    await vi.advanceTimersByTimeAsync(1_299);
    expect(provider.requestResponse).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(provider.requestResponse).toHaveBeenCalledOnce();
    bridge.handleSocketClosed();
  });

  it("keeps waiting when the caller continues after a backchannel", async () => {
    vi.useFakeTimers();
    const { bridge, provider, socket, streamSid } = await createLifecycleHarness();

    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "input_speech_stopped" });
    provider.emit({ type: "user_transcript", text: "今日は元気です" });
    await vi.advanceTimersByTimeAsync(2_200);
    provider.emit({ type: "response_started" });
    provider.emit({ type: "output_audio", payload: "base64-backchannel" });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });
    const markMessage = socket.sent
      .map((message) => JSON.parse(message))
      .find((message) => message.event === "mark");
    await bridge.handleMessage(
      JSON.stringify({
        event: "mark",
        streamSid,
        mark: { name: markMessage.mark.name },
      }),
    );

    await vi.advanceTimersByTimeAsync(1_000);
    provider.emit({ type: "input_speech_started" });
    await vi.advanceTimersByTimeAsync(3_500);
    expect(provider.requestResponse).not.toHaveBeenCalled();
    bridge.handleSocketClosed();
  });

  it("cancels a requested backchannel when speech resumes before response.created", async () => {
    vi.useFakeTimers();
    const { bridge, provider } = await createLifecycleHarness();

    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "input_speech_stopped" });
    provider.emit({ type: "user_transcript", text: "今日は元気です" });
    await vi.advanceTimersByTimeAsync(2_200);
    expect(provider.requestBackchannel).toHaveBeenCalledOnce();

    provider.emit({ type: "input_speech_started" });
    expect(provider.cancelResponse).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_500);
    expect(provider.requestResponse).not.toHaveBeenCalled();
    bridge.handleSocketClosed();
  });

  it("ends safely and emits one incomplete event when the WebSocket disconnects", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const completed: CallCompletedV1[] = [];
    const providerFactory = vi.fn(() => provider);
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 180_000,
      onCompleted: (event) => completed.push(event),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    bridge.handleSocketClosed();
    bridge.handleSocketClosed();

    expect(provider.close).toHaveBeenCalledOnce();
    expect(providerFactory).toHaveBeenCalledOnce();
    expect(completed).toHaveLength(1);
    expect(completed[0]?.data).toMatchObject({
      outcome: "incomplete",
      disconnect_reason: "media_stream_disconnected",
    });
    expect(silentLogger.error).toHaveBeenCalledWith(
      "conversation_stall_detected",
      expect.objectContaining({
        stallCategory: "H",
        transportSide: "twilio_media",
      }),
    );
    expect(session.stateMachine.state).toBe("failed");
    expect(sessions.size).toBe(0);
  });

  it("closes the call without retrying when the provider connection fails", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    provider.connect.mockRejectedValueOnce(new Error("provider unavailable"));
    const socket = new FakeSocket();
    const completed: CallCompletedV1[] = [];
    const providerFactory = vi.fn(() => provider);
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 180_000,
      onCompleted: (event) => completed.push(event),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );

    expect(socket.close).toHaveBeenCalledWith(1011, "realtime unavailable");
    expect(providerFactory).toHaveBeenCalledOnce();
    expect(completed[0]?.data).toMatchObject({
      outcome: "failed",
      disconnect_reason: "realtime_provider_error",
    });
  });

  it("logs only allowlisted provider error metadata", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const logger: SafeLogger = {
      info: vi.fn(),
      error: vi.fn(),
    };
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory: () => provider,
      logger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 180_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    provider.emit({
      type: "provider_error",
      errorType: "invalid_request_error",
      errorCode: "unsupported_value",
      errorParam: "session.model",
    });

    expect(logger.error).toHaveBeenCalledWith("realtime_provider_failed", {
      callSessionId: session.id,
      reason: "realtime_provider_error",
      providerErrorType: "invalid_request_error",
      providerErrorCode: "unsupported_value",
      providerErrorParam: "session.model",
    });
  });

  it("enforces the absolute deadline while the provider connection is pending", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-27T00:00:00.000Z"));
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new PendingProvider();
    const socket = new FakeSocket();
    const completed: CallCompletedV1[] = [];
    const onCompleted = vi.fn((event: CallCompletedV1) => completed.push(event));
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 30_000,
      onCompleted,
      onTranscriptReady: vi.fn(),
    });

    const startPromise = bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    await vi.advanceTimersByTimeAsync(30_000);

    expect(socket.close).toHaveBeenCalledWith(1000, "maximum duration reached");
    expect(provider.close).toHaveBeenCalledOnce();
    expect(sessions.size).toBe(0);
    expect(onCompleted).toHaveBeenCalledOnce();
    expect(completed[0]?.data).toMatchObject({
      outcome: "completed",
      disconnect_reason: "maximum_duration_reached",
      duration_ms: 30_000,
    });

    provider.resolveConnection();
    await startPromise;
    provider.emit({ type: "output_audio", payload: "late-audio" });
    bridge.handleSocketClosed();

    expect(socket.sent).toHaveLength(0);
    expect(onCompleted).toHaveBeenCalledOnce();
    expect(provider.close).toHaveBeenCalledOnce();
    expect(provider.unsubscribe).toHaveBeenCalledOnce();
  });

  it("subtracts elapsed webhook time from the absolute deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-27T00:00:00.000Z"));
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    vi.setSystemTime(new Date("2026-08-27T00:00:10.000Z"));
    const provider = new PendingProvider();
    const socket = new FakeSocket();
    const onCompleted = vi.fn();
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 30_000,
      onCompleted,
      onTranscriptReady: vi.fn(),
    });

    const startPromise = bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    await vi.advanceTimersByTimeAsync(19_999);
    expect(onCompleted).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onCompleted).toHaveBeenCalledOnce();
    expect(socket.close).toHaveBeenCalledWith(1000, "maximum duration reached");

    provider.resolveConnection();
    await startPromise;
  });

  it("starts the greeting and emits a restricted transcript event with UX metrics", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-29T00:00:00.000Z"));
    const sessions = new CallSessionRegistry();
    const subject = {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    };
    const session = createStartedSession(sessions, subject);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const transcriptEvents: ConversationTranscriptReadyV1[] = [];
    const uxMetricsEvents: ConversationUxMetricsV1[] = [];
    const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory: () => provider,
      logger,
      conversationPresetName: "C_EMPATHETIC",
      closingCueMs: 240_000,
      maxCallDurationMs: 330_000,
      onCompleted: vi.fn(),
      onTranscriptReady: (event) => transcriptEvents.push(event),
      onUxMetrics: (event) => uxMetricsEvents.push(event),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZrestricted-stream-sid",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    expect(provider.startConversation).toHaveBeenCalledOnce();

    provider.emit({ type: "input_speech_stopped" });
    await vi.advanceTimersByTimeAsync(275);
    provider.emit({ type: "output_audio", payload: "base64-audio" });
    provider.emit({ type: "user_transcript", text: "今日はスーパーへ行ったよ" });
    provider.emit({
      type: "assistant_transcript",
      text: "そうだったんですね。何かいいものはありました？",
    });
    provider.emit({ type: "input_speech_started" });
    await bridge.handleMessage(
      JSON.stringify({ event: "stop", streamSid: "MZrestricted-stream-sid" }),
    );

    expect(transcriptEvents).toHaveLength(1);
    expect(transcriptEvents[0]?.data).toMatchObject({
      call_session_id: session.id,
      subject,
      preset: "C_EMPATHETIC",
      completion_reason: "remote_hangup",
      metrics: {
        user_turns: 1,
        assistant_turns: 1,
        average_assistant_response_length_chars: 23,
        response_start_latency: { sample_count: 1, average_ms: 275 },
        interruptions: 1,
      },
    });
    expect(transcriptEvents[0]?.data.transcript).toEqual([
      expect.objectContaining({
        sequence: 1,
        speaker: "user",
        text: "今日はスーパーへ行ったよ",
      }),
      expect.objectContaining({
        sequence: 2,
        speaker: "assistant",
        text: "そうだったんですね。何かいいものはありました？",
      }),
    ]);
    expect(uxMetricsEvents).toHaveLength(1);
    expect(uxMetricsEvents[0]?.data).toMatchObject({
      call_session_id: session.id,
      subject,
      preset: "C_EMPATHETIC",
      user_turns: 1,
      assistant_turns: 1,
      assistant_response_length: {
        average_chars: 23,
        maximum_chars: 23,
        over_80_chars_turns: 0,
      },
      questions: {
        total_questions: 1,
        average_per_assistant_turn: 1,
        maximum_in_one_turn: 1,
        multi_question_turns: 0,
      },
      goal_coverage: {
        meal: false,
        sleep: false,
        outing: true,
        mood: false,
        activity: false,
        health_self_report: false,
        recent_events: true,
      },
    });
    const serializedTranscriptEvent = JSON.stringify(transcriptEvents[0]);
    expect(serializedTranscriptEvent).not.toContain("MZrestricted-stream-sid");
    expect(serializedTranscriptEvent).not.toContain("phone");
    expect(serializedTranscriptEvent).not.toContain("api_key");
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(
      "今日はスーパーへ行ったよ",
    );
  });

  it("activates the closing state at the configured cue without forcing a response", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-29T00:00:00.000Z"));
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 1_000,
      maxCallDurationMs: 30_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    await vi.advanceTimersByTimeAsync(999);
    expect(provider.activateClosing).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(provider.activateClosing).toHaveBeenCalledOnce();

    bridge.handleSocketClosed();
  });

  it("A: completes naturally after an explicit goodbye and a short final response", async () => {
    vi.useFakeTimers();
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const uxMetrics: ConversationUxMetricsV1[] = [];
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 330_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
      onUxMetrics: (event) => uxMetrics.push(event),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "input_speech_stopped" });
    provider.emit({
      type: "user_transcript",
      text: "今日はもう大丈夫。またね",
    });
    await vi.advanceTimersByTimeAsync(2_200);
    provider.emit({ type: "response_started" });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });
    await vi.advanceTimersByTimeAsync(1_300);

    expect(provider.requestResponse).toHaveBeenLastCalledWith(
      expect.objectContaining({ endingAction: "final_closing" }),
    );
    provider.emit({ type: "response_started" });
    provider.emit({
      type: "assistant_transcript",
      text: "話せてよかったです。またお話しましょうね。",
    });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });

    expect(socket.close).toHaveBeenCalledWith(1000, "conversation ended");
    expect(uxMetrics[0]?.data.conversation_end).toMatchObject({
      explicit_goodbye_observed: true,
      ended_after_explicit_goodbye: true,
      abrupt_ending: false,
      closing_retry_count: 0,
    });
  });

  it("B: resumes normal conversation when the user continues after soft closing", async () => {
    vi.useFakeTimers();
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 1_000,
      maxCallDurationMs: 330_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "input_speech_stopped" });
    provider.emit({ type: "user_transcript", text: "今日は楽しかったよ" });
    await vi.advanceTimersByTimeAsync(2_200);
    provider.emit({ type: "response_started" });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });
    await vi.advanceTimersByTimeAsync(1_300);
    expect(provider.requestResponse).toHaveBeenLastCalledWith(
      expect.objectContaining({ endingAction: "soft_closing_or_continue" }),
    );
    provider.emit({ type: "response_started" });
    provider.emit({
      type: "assistant_transcript",
      text: "今日のお話、聞けてよかったです。またお話しましょうね。",
    });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });

    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "input_speech_stopped" });
    provider.emit({
      type: "user_transcript",
      text: "そういえばもう一個話したいことがあって",
    });
    await vi.advanceTimersByTimeAsync(2_200);
    provider.emit({ type: "response_started" });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });
    await vi.advanceTimersByTimeAsync(1_300);

    expect(provider.resumeConversation).toHaveBeenCalledOnce();
    expect(provider.requestResponse).toHaveBeenLastCalledWith(
      expect.objectContaining({ endingAction: "continue" }),
    );
    expect(socket.close).not.toHaveBeenCalled();
    bridge.handleSocketClosed();
  });

  it("C: does not cut the call at the nominal duration while the user is speaking", async () => {
    vi.useFakeTimers();
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 30_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    provider.emit({ type: "response_started" });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });
    await vi.advanceTimersByTimeAsync(29_000);
    provider.emit({ type: "input_speech_started" });
    await vi.advanceTimersByTimeAsync(61_000);

    expect(socket.close).not.toHaveBeenCalled();
    bridge.handleSocketClosed();
  });

  it("E: ends after one unanswered soft closing without retrying", async () => {
    vi.useFakeTimers();
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const uxMetrics: ConversationUxMetricsV1[] = [];
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 30_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
      onUxMetrics: (event) => uxMetrics.push(event),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    provider.emit({ type: "response_started" });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(provider.requestResponse).toHaveBeenLastCalledWith(
      expect.objectContaining({ endingAction: "soft_closing" }),
    );
    provider.emit({ type: "response_started" });
    provider.emit({
      type: "assistant_transcript",
      text: "今日はお話できてよかったです。またお話しましょうね。",
    });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(socket.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(socket.close).toHaveBeenCalledWith(1000, "conversation ended");
    expect(uxMetrics[0]?.data.conversation_end).toMatchObject({
      soft_closing_offered: true,
      continued_after_soft_closing: false,
      abrupt_ending: false,
      closing_attempts: 1,
      closing_retry_count: 0,
    });
  });

  it("completes five ordered turns three consecutive times without duplicate responses", async () => {
    vi.useFakeTimers();
    for (let run = 1; run <= 3; run += 1) {
      const sessions = new CallSessionRegistry();
      const session = createStartedSession(sessions);
      const provider = new FakeProvider();
      const socket = new FakeSocket();
      const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
      const transcripts: ConversationTranscriptReadyV1[] = [];
      const bridge = new TwilioOpenAiBridge({
        ...debugDefaults,
        debugRealtimeEventLogs: true,
        debugDisableBargeIn: true,
        debugSimplePrompt: true,
        socket,
        sessions,
        providerFactory: () => provider,
        logger,
        conversationPresetName: "A_STANDARD",
        closingCueMs: 240_000,
        maxCallDurationMs: 330_000,
        onCompleted: vi.fn(),
        onTranscriptReady: (event) => transcripts.push(event),
      });
      const streamSid = `MZ-lifecycle-${run}`;

      await bridge.handleMessage(
        JSON.stringify({
          event: "start",
          streamSid,
          start: { customParameters: { callSessionId: session.id } },
        }),
      );

      const completeAssistantResponse = async (
        assistantText?: string,
      ): Promise<void> => {
        provider.emit({ type: "response_started" });
        if (assistantText !== undefined) {
          provider.emit({ type: "assistant_transcript", text: assistantText });
        }
        provider.emit({ type: "output_audio", payload: "base64-audio" });
        provider.emit({ type: "output_audio_done" });
        provider.emit({ type: "response_finished", status: "completed" });
        const marks = socket.sent
          .map(
            (message) =>
              JSON.parse(message) as {
                event?: string;
                mark?: { name?: string };
              },
          )
          .filter((message) => message.event === "mark");
        const markName = marks[marks.length - 1]?.mark?.name;
        expect(markName).toBeTypeOf("string");
        await bridge.handleMessage(
          JSON.stringify({
            event: "mark",
            streamSid,
            mark: { name: markName },
          }),
        );
      };

      // Explicit Greeting must finish before normal VAD-created turns begin.
      await completeAssistantResponse();

      const userTurns = [
        "こんにちは",
        "今日はスーパーに行ったよ",
        "魚を買ったよ",
        "今日は焼いて食べるよ",
        "そうだね",
      ];
      for (const [index, userText] of userTurns.entries()) {
        await bridge.handleMessage(
          JSON.stringify({
            event: "media",
            streamSid,
            media: { payload: "base64-user-audio" },
          }),
        );
        provider.emit({ type: "input_speech_started" });
        provider.emit({ type: "input_speech_stopped" });
        provider.emit({ type: "user_transcript", text: userText });
        await vi.advanceTimersByTimeAsync(2_200);
        expect(provider.requestBackchannel).toHaveBeenCalledTimes(index + 1);
        provider.emit({ type: "response_started" });
        provider.emit({ type: "output_audio_done" });
        provider.emit({ type: "response_finished", status: "completed" });
        await vi.advanceTimersByTimeAsync(1_300);
        expect(provider.requestResponse).toHaveBeenCalledTimes(index + 1);
        await completeAssistantResponse(`自然な返答${index + 1}`);
      }

      await bridge.handleMessage(JSON.stringify({ event: "stop", streamSid }));

      expect(provider.appendInputAudio).toHaveBeenCalledTimes(5);
      expect(provider.cancelResponse).not.toHaveBeenCalled();
      const sentEvents = socket.sent.map((message) => JSON.parse(message));
      expect(sentEvents.filter((event) => event.event === "media")).toHaveLength(6);
      expect(sentEvents.filter((event) => event.event === "mark")).toHaveLength(6);
      expect(sentEvents.filter((event) => event.event === "clear")).toHaveLength(0);
      expect(logger.error).not.toHaveBeenCalled();
      expect(transcripts).toHaveLength(1);
      expect(
        transcripts[0]?.data.transcript.map(({ speaker }) => speaker),
      ).toEqual([
        "user",
        "assistant",
        "user",
        "assistant",
        "user",
        "assistant",
        "user",
        "assistant",
        "user",
        "assistant",
      ]);
      const stateTransitions = vi
        .mocked(logger.info)
        .mock.calls.filter(
          ([event]) => event === "conversation_lifecycle_state_changed",
        )
        .map(([, fields]) => fields?.lifecycleState);
      expect(stateTransitions.filter((state) => state === "IDLE")).toHaveLength(6);
    }
  });

  it("drops overlap audio without cancellation or Twilio clear in no-barge mode", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      debugDisableBargeIn: true,
      socket,
      sessions,
      providerFactory: () => provider,
      logger: silentLogger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 330_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });
    const streamSid = "MZ-no-barge";

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid,
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    provider.emit({ type: "response_started" });
    provider.emit({ type: "output_audio", payload: "assistant-audio" });
    await bridge.handleMessage(
      JSON.stringify({
        event: "media",
        streamSid,
        media: { payload: "overlap-audio" },
      }),
    );
    provider.emit({ type: "input_speech_started" });

    expect(provider.appendInputAudio).not.toHaveBeenCalled();
    expect(provider.cancelResponse).not.toHaveBeenCalled();
    expect(socket.sent.map((message) => JSON.parse(message))).not.toContainEqual({
      event: "clear",
      streamSid,
    });
    bridge.handleSocketClosed();
  });

  it("reports category B when Twilio media cannot be appended to Realtime", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    provider.appendInputAudio.mockReturnValue(false);
    const socket = new FakeSocket();
    const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      socket,
      sessions,
      providerFactory: () => provider,
      logger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 330_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });

    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid: "MZ-append-failure",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    // Finish the greeting state so ordinary caller media is accepted.
    provider.emit({ type: "response_started" });
    provider.emit({ type: "response_finished", status: "completed" });
    await bridge.handleMessage(
      JSON.stringify({
        event: "media",
        streamSid: "MZ-append-failure",
        media: { payload: "caller-audio" },
      }),
    );

    expect(logger.error).toHaveBeenCalledWith(
      "conversation_stall_detected",
      expect.objectContaining({ stallCategory: "B" }),
    );
    bridge.handleSocketClosed();
  });

  it("does not forward the same Twilio media sequence twice", async () => {
    const sessions = new CallSessionRegistry();
    const session = createStartedSession(sessions);
    const provider = new FakeProvider();
    const socket = new FakeSocket();
    const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
    const bridge = new TwilioOpenAiBridge({
      ...debugDefaults,
      debugRealtimeEventLogs: true,
      socket,
      sessions,
      providerFactory: () => provider,
      logger,
      conversationPresetName: "A_STANDARD",
      closingCueMs: 240_000,
      maxCallDurationMs: 330_000,
      onCompleted: vi.fn(),
      onTranscriptReady: vi.fn(),
    });
    const streamSid = "MZ-deduplicate";
    await bridge.handleMessage(
      JSON.stringify({
        event: "start",
        streamSid,
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    provider.emit({ type: "response_started" });
    provider.emit({ type: "response_finished", status: "completed" });
    const mediaMessage = JSON.stringify({
      event: "media",
      streamSid,
      sequenceNumber: "7",
      media: { chunk: "1", payload: "caller-audio" },
    });

    await bridge.handleMessage(mediaMessage);
    await bridge.handleMessage(mediaMessage);

    expect(provider.appendInputAudio).toHaveBeenCalledOnce();
    expect(logger.info).toHaveBeenCalledWith(
      "twilio_lifecycle_event",
      expect.objectContaining({
        twilioEventType: "twilio.media.duplicate_dropped",
      }),
    );
    bridge.handleSocketClosed();
  });

  it("classifies missing Twilio media as A", async () => {
    vi.useFakeTimers();
    const { bridge, logger } = await createLifecycleHarness();
    await vi.advanceTimersByTimeAsync(5_000);
    expectStallCategory(logger, "A");
    bridge.handleSocketClosed();
  });

  it("classifies speech without speech_stopped as C", async () => {
    vi.useFakeTimers();
    const { bridge, provider, logger, streamSid } =
      await createLifecycleHarness();
    await bridge.handleMessage(
      JSON.stringify({
        event: "media",
        streamSid,
        media: { payload: "caller-audio" },
      }),
    );
    provider.emit({ type: "input_speech_started" });
    await vi.advanceTimersByTimeAsync(65_000);
    expectStallCategory(logger, "C");
    bridge.handleSocketClosed();
  });

  it("classifies speech_stopped without response creation as D", async () => {
    vi.useFakeTimers();
    const { bridge, provider, logger, streamSid } =
      await createLifecycleHarness();
    await bridge.handleMessage(
      JSON.stringify({
        event: "media",
        streamSid,
        media: { payload: "caller-audio" },
      }),
    );
    provider.emit({ type: "input_speech_started" });
    provider.emit({ type: "input_speech_stopped" });
    await vi.advanceTimersByTimeAsync(12_000);
    expectStallCategory(logger, "D");
    bridge.handleSocketClosed();
  });

  it("classifies a response without output audio as E", async () => {
    vi.useFakeTimers();
    const { bridge, provider, logger, streamSid } =
      await createLifecycleHarness();
    await bridge.handleMessage(
      JSON.stringify({
        event: "media",
        streamSid,
        media: { payload: "caller-audio" },
      }),
    );
    provider.emit({ type: "response_started" });
    await vi.advanceTimersByTimeAsync(12_000);
    expectStallCategory(logger, "E");
    bridge.handleSocketClosed();
  });

  it("classifies Twilio output send failure as F", async () => {
    const { bridge, provider, socket, logger } = await createLifecycleHarness();
    provider.emit({ type: "response_started" });
    socket.readyState = 0;
    provider.emit({ type: "output_audio", payload: "assistant-audio" });
    expectStallCategory(logger, "F");
    bridge.handleSocketClosed();
  });

  it("classifies missing Twilio playback mark acknowledgement as G", async () => {
    vi.useFakeTimers();
    const { bridge, provider, logger, streamSid } =
      await createLifecycleHarness();
    await bridge.handleMessage(
      JSON.stringify({
        event: "media",
        streamSid,
        media: { payload: "caller-audio" },
      }),
    );
    provider.emit({ type: "response_started" });
    provider.emit({ type: "output_audio", payload: "assistant-audio" });
    provider.emit({ type: "output_audio_done" });
    provider.emit({ type: "response_finished", status: "completed" });
    await vi.advanceTimersByTimeAsync(30_000);
    expectStallCategory(logger, "G");
    bridge.handleSocketClosed();
  });

  it("classifies a Realtime WebSocket disconnect as H", async () => {
    const { provider, logger } = await createLifecycleHarness();
    provider.emit({ type: "provider_disconnected" });
    expectStallCategory(logger, "H");
    expect(logger.error).toHaveBeenCalledWith(
      "conversation_stall_detected",
      expect.objectContaining({ transportSide: "openai_realtime" }),
    );
  });
});

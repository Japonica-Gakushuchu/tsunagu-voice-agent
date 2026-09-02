import type { ConversationTranscriptReadyV1 } from "../../../../packages/contracts/src/conversation-transcript-ready-v1.js";
import type { TranscriptAnalysis } from "./analysis-schema.js";
import type { AnalysisStore } from "./analysis-store.js";
import { analyzeTranscript } from "./transcript-analyzer.js";
import type { ObservationHandoff } from "../observability/observation-handoff.js";
import type { SubjectIdentityV1 } from "../../../../packages/contracts/src/subject-identity-v1.js";
import {
  analyzeFamilyContextInteractions,
  type FamilyContextInteraction,
} from "./family-context-analyzer.js";

type AnalysisStorePort = Pick<
  AnalysisStore,
  "registerFamilyMember" | "findLatest" | "findHistory" | "save"
>;

type AnalyzeTranscript = (
  transcript: string,
  options: {
    apiKey: string;
    model?: string;
    previousAnalysis?: TranscriptAnalysis;
    baselineAnalyses?: TranscriptAnalysis[];
    baselineWindow?: number;
    baselineMaxAgeDays?: number;
    analyzedAt?: string;
  },
) => Promise<TranscriptAnalysis>;

type ObservationPublisher = Pick<
  ObservationHandoff,
  "sendAnalysis" | "sendCallResult"
> & Partial<Pick<
  ObservationHandoff,
  "sendFamilyContextInteractions" | "sendSeniorEngagementValidation"
>>;

type AnalyzeFamilyContext = (input: {
  apiKey: string;
  model?: string;
  contexts: NonNullable<
    ConversationTranscriptReadyV1["data"]["family_context_snapshot"]
  >;
  transcript: ConversationTranscriptReadyV1["data"]["transcript"];
}) => Promise<FamilyContextInteraction[]>;

export type PostCallAnalysisResult = {
  status: TranscriptAnalysis["status"] | "skipped";
  observationCount: number;
  familyContextInteractionCount: number;
  familyContextInteractionSavedCount: number;
  familyContextAnalysisStatus: "skipped" | "succeeded" | "failed";
  familyContextFailureStage?: "analysis" | "handoff";
  seniorEngagementMetricsStatus: "skipped" | "succeeded" | "failed";
};

type FamilyContextResult = Pick<
  PostCallAnalysisResult,
  | "familyContextInteractionCount"
  | "familyContextInteractionSavedCount"
  | "familyContextAnalysisStatus"
  | "familyContextFailureStage"
>;

export function formatTranscriptForAnalysis(
  event: ConversationTranscriptReadyV1,
): string {
  return event.data.transcript
    .map((segment) => `${segment.speaker === "user" ? "user" : "ai"}: ${segment.text}`)
    .join("\n");
}

const EMPTY_AI_IDENTITY_SIGNALS = {
  askedWhoAreYou: false,
  askedIfAi: false,
  aiIdentityConfusion: false,
  aiRejection: false,
} as const;

const EMPTY_ENGAGEMENT_SIGNALS = {
  explicitPositive: false,
  explicitNegative: false,
  wantsToTalkAgain: false,
  wantsLongerConversation: false,
  conversationBurden: false,
  requestedStopContact: false,
} as const;

export class PostCallAnalysisCoordinator {
  readonly #apiKey: string;
  readonly #model: string;
  readonly #defaultIdentity: SubjectIdentityV1 | undefined;
  readonly #store: AnalysisStorePort;
  readonly #publisher: ObservationPublisher;
  readonly #analyze: AnalyzeTranscript;
  readonly #analyzeFamilyContext: AnalyzeFamilyContext;

  constructor(
    config: {
      apiKey: string;
      model: string;
      defaultIdentity?: SubjectIdentityV1;
    },
    dependencies: {
      store: AnalysisStorePort;
      publisher: ObservationPublisher;
      analyze?: AnalyzeTranscript;
      analyzeFamilyContext?: AnalyzeFamilyContext;
    },
  ) {
    this.#apiKey = config.apiKey;
    this.#model = config.model;
    this.#defaultIdentity = config.defaultIdentity;
    this.#store = dependencies.store;
    this.#publisher = dependencies.publisher;
    this.#analyze = dependencies.analyze ?? analyzeTranscript;
    this.#analyzeFamilyContext = dependencies.analyzeFamilyContext
      ?? analyzeFamilyContextInteractions;
  }

  async handle(event: ConversationTranscriptReadyV1): Promise<PostCallAnalysisResult> {
    if (!event.data.transcript.some((segment) => segment.speaker === "user")) {
      const seniorEngagementMetricsStatus = await this.#sendSeniorEngagement({
        event,
        aiIdentitySignals: EMPTY_AI_IDENTITY_SIGNALS,
        engagementSignals: EMPTY_ENGAGEMENT_SIGNALS,
      });
      return {
        status: "skipped",
        observationCount: 0,
        familyContextInteractionCount: 0,
        familyContextInteractionSavedCount: 0,
        familyContextAnalysisStatus: "skipped",
        seniorEngagementMetricsStatus,
      };
    }
    const subject = event.data.subject ?? this.#defaultIdentity;
    if (!subject) throw new Error("Post-call analysis subject is missing");
    this.#store.registerFamilyMember({
      familyId: subject.family_id,
      personId: subject.person_id,
      role: "senior",
    });

    // Mechanical call facts are finalized even if the LLM analysis later fails.
    // The same idempotent row is updated with conservative boolean signals after
    // successful analysis.
    await this.#sendSeniorEngagement({
      event,
      aiIdentitySignals: EMPTY_AI_IDENTITY_SIGNALS,
      engagementSignals: EMPTY_ENGAGEMENT_SIGNALS,
    });

    // Family Context feedback is an independent delivery path. Start it before
    // the daily-state analysis so an unrelated analysis or handoff failure does
    // not discard an observed response. The helper absorbs its own failures and
    // returns an auditable status.
    const familyContextResult = this.#processFamilyContext(event, subject);

    let analysis: TranscriptAnalysis;
    let observationCount: number;
    let seniorEngagementMetricsStatus: PostCallAnalysisResult["seniorEngagementMetricsStatus"];
    try {
      const transcript = formatTranscriptForAnalysis(event);
      const previous = this.#store.findLatest(
        subject.family_id,
        subject.person_id,
        event.occurred_at,
      );
      const history = this.#store.findHistory({
        familyId: subject.family_id,
        subjectId: subject.person_id,
        before: event.occurred_at,
        maxAgeDays: 30,
        limit: 30,
        excludeCallId: event.data.call_session_id,
      });
      analysis = await this.#analyze(transcript, {
        apiKey: this.#apiKey,
        model: this.#model,
        ...(previous ? { previousAnalysis: previous.analysis } : {}),
        baselineAnalyses: history,
        baselineWindow: 30,
        baselineMaxAgeDays: 30,
        analyzedAt: event.occurred_at,
      });

      this.#store.save({
        callId: event.data.call_session_id,
        familyId: subject.family_id,
        subjectId: subject.person_id,
        transcript,
        analysis,
      });
      [observationCount] = await Promise.all([
        this.#publisher.sendAnalysis({
          callSessionId: event.data.call_session_id,
          occurredAt: event.occurred_at,
          analysis,
          subject,
          ...(event.data.family_care_settings_snapshot
            ? { privacy: event.data.family_care_settings_snapshot.privacy }
            : {}),
        }),
        this.#publisher.sendCallResult({
          callSessionId: event.data.call_session_id,
          startedAt: event.data.started_at,
          endedAt: event.data.ended_at,
          analysis,
          subject,
          ...(event.data.family_care_settings_snapshot
            ? { privacy: event.data.family_care_settings_snapshot.privacy }
            : {}),
        }),
      ]);
      seniorEngagementMetricsStatus = await this.#sendSeniorEngagement({
        event,
        aiIdentitySignals: analysis.aiIdentitySignals,
        engagementSignals: analysis.engagementSignals,
      });
    } catch (error) {
      // Do not let the caller observe failure until the independent context path
      // has finished. This guarantees that a transient daily-state failure does
      // not cancel or orphan a valid Family Context response.
      await familyContextResult;
      throw error;
    }

    return {
      status: analysis.status,
      observationCount,
      seniorEngagementMetricsStatus,
      ...await familyContextResult,
    };
  }

  async #processFamilyContext(
    event: ConversationTranscriptReadyV1,
    subject: SubjectIdentityV1,
  ): Promise<FamilyContextResult> {
    const familyContextSnapshot = event.data.family_context_snapshot ?? [];
    if (familyContextSnapshot.length === 0) {
      return {
        familyContextInteractionCount: 0,
        familyContextInteractionSavedCount: 0,
        familyContextAnalysisStatus: "skipped",
      };
    }

    let interactions: FamilyContextInteraction[];
    try {
      interactions = await this.#analyzeFamilyContext({
        apiKey: this.#apiKey,
        model: this.#model,
        contexts: familyContextSnapshot,
        transcript: event.data.transcript,
      });
    } catch {
      return {
        familyContextInteractionCount: 0,
        familyContextInteractionSavedCount: 0,
        familyContextAnalysisStatus: "failed",
        familyContextFailureStage: "analysis",
      };
    }

    if (interactions.length === 0) {
      return {
        familyContextInteractionCount: 0,
        familyContextInteractionSavedCount: 0,
        familyContextAnalysisStatus: "succeeded",
      };
    }

    try {
      const savedCount = await this.#publisher.sendFamilyContextInteractions?.({
        callSessionId: event.data.call_session_id,
        occurredAt: event.occurred_at,
        interactions,
        subject,
      });
      if (savedCount === undefined) throw new Error("publisher unavailable");
      return {
        familyContextInteractionCount: interactions.length,
        familyContextInteractionSavedCount: savedCount,
        familyContextAnalysisStatus: "succeeded",
      };
    } catch {
      return {
        familyContextInteractionCount: interactions.length,
        familyContextInteractionSavedCount: 0,
        familyContextAnalysisStatus: "failed",
        familyContextFailureStage: "handoff",
      };
    }
  }

  async #sendSeniorEngagement(input: Parameters<
    NonNullable<ObservationPublisher["sendSeniorEngagementValidation"]>
  >[0]): Promise<PostCallAnalysisResult["seniorEngagementMetricsStatus"]> {
    const send = this.#publisher.sendSeniorEngagementValidation;
    if (!send) return "skipped";
    try {
      await send.call(this.#publisher, input);
      return "succeeded";
    } catch {
      return "failed";
    }
  }
}

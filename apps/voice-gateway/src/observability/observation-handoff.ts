import type { ConversationUxMetricsV1 } from "../../../../packages/contracts/src/conversation-ux-metrics-v1.js";
import type { ConversationGoalCoverage } from "../../../../packages/conversation/src/conversation-goals.js";
import type { TranscriptAnalysis } from "../analysis/analysis-schema.js";
import type {
  AiIdentitySignals,
  EngagementSignals,
} from "../analysis/analysis-schema.js";
import type { ConversationTranscriptReadyV1 } from "../../../../packages/contracts/src/conversation-transcript-ready-v1.js";
import type { FamilyContextInteraction } from "../analysis/family-context-analyzer.js";
import type { SubjectIdentityV1 } from "../../../../packages/contracts/src/subject-identity-v1.js";

const REQUEST_TIMEOUT_MS = 5_000;

type ObservationCategory =
  | "meal"
  | "sleep"
  | "activity"
  | "outing"
  | "mood"
  | "physical_condition";

const OBSERVATION_MAPPINGS: readonly {
  goal: keyof ConversationGoalCoverage;
  category: ObservationCategory;
  summary: string;
}[] = [
  { goal: "meal", category: "meal", summary: "食事に関する自己申告がありました" },
  { goal: "sleep", category: "sleep", summary: "睡眠に関する自己申告がありました" },
  { goal: "activity", category: "activity", summary: "活動に関する自己申告がありました" },
  { goal: "outing", category: "outing", summary: "外出に関する自己申告がありました" },
  { goal: "mood", category: "mood", summary: "気分に関する自己申告がありました" },
  {
    goal: "health_self_report",
    category: "physical_condition",
    summary: "体調に関する自己申告がありました",
  },
];

const ANALYSIS_MAPPINGS: readonly {
  key: "meal" | "sleep" | "outing" | "activity" | "mood" | "physicalCondition";
  category: ObservationCategory;
}[] = [
  { key: "meal", category: "meal" },
  { key: "sleep", category: "sleep" },
  { key: "outing", category: "outing" },
  { key: "activity", category: "activity" },
  { key: "mood", category: "mood" },
  { key: "physicalCondition", category: "physical_condition" },
];

type PublishableObservation = {
  eventId: string;
  category: ObservationCategory;
  summary: string;
  observedAt: string;
};

export type ObservationHandoffConfig = {
  apiUrl: string;
  ingestKey: string;
  defaultIdentity?: SubjectIdentityV1;
};

export class ObservationHandoffError extends Error {
  readonly code: ObservationHandoffErrorCode;
  readonly httpStatus: number | undefined;

  constructor(
    code: ObservationHandoffErrorCode = "observation_http_error",
    options: { httpStatus?: number } = {},
  ) {
    super(`Observation handoff failed: ${code}`);
    this.name = "ObservationHandoffError";
    this.code = code;
    this.httpStatus = options.httpStatus;
  }
}

export type ObservationHandoffErrorCode =
  | "missing_subject"
  | "observation_request_failed"
  | "observation_http_error"
  | "call_result_request_failed"
  | "call_result_http_error"
  | "family_context_request_failed"
  | "family_context_http_error"
  | "senior_engagement_request_failed"
  | "senior_engagement_http_error";

export class ObservationHandoff {
  readonly #config: ObservationHandoffConfig;
  readonly #fetch: typeof fetch;

  constructor(
    config: ObservationHandoffConfig,
    options: { fetchImpl?: typeof fetch } = {},
  ) {
    this.#config = config;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async send(event: ConversationUxMetricsV1): Promise<number> {
    const subject = this.#subject(event.data.subject);
    const observations = OBSERVATION_MAPPINGS.filter(
      (mapping) => event.data.goal_coverage[mapping.goal],
    ).map((mapping) => ({
      eventId: `${event.data.call_session_id}:${mapping.category}`,
      category: mapping.category,
      summary: mapping.summary,
      observedAt: event.occurred_at,
    }));

    await this.#publish(subject, observations);
    return observations.length;
  }

  async sendAnalysis(input: {
    callSessionId: string;
    occurredAt: string;
    analysis: TranscriptAnalysis;
    subject?: SubjectIdentityV1;
  }): Promise<number> {
    const subject = this.#subject(input.subject);
    const observations = ANALYSIS_MAPPINGS.flatMap((mapping) => {
      const item = input.analysis.dailyState[mapping.key];
      if (item.status === "unknown" || item.summary === null) return [];
      return [{
        eventId: `${input.callSessionId}:analysis:${mapping.category}`,
        category: mapping.category,
        summary: [...item.summary].slice(0, 500).join(""),
        observedAt: input.occurredAt,
      }];
    });

    await this.#publish(subject, observations);
    return observations.length;
  }

  async sendCallResult(input: {
    callSessionId: string;
    startedAt: string;
    endedAt: string;
    analysis: TranscriptAnalysis;
    subject?: SubjectIdentityV1;
  }): Promise<void> {
    const subject = this.#subject(input.subject);
    const dailyState = {
      meal: this.#summary(input.analysis, "meal"),
      sleep: this.#summary(input.analysis, "sleep"),
      outing: this.#summary(input.analysis, "outing"),
      mood: this.#summary(input.analysis, "mood"),
      activity: this.#summary(input.analysis, "activity"),
      physical_condition: this.#summary(input.analysis, "physicalCondition"),
    };
    const summaries = Object.values(dailyState).filter(
      (summary): summary is string => summary !== null,
    );
    const familySummary = this.#truncate(
      summaries.length > 0
        ? summaries.join("。")
        : "会話から共有可能な近況は確認できませんでした。",
      2_000,
    );
    const aiInsight = input.analysis.status === "review_required"
      ? "家族による確認をおすすめする内容があります。"
      : input.analysis.status === "attention"
        ? `少し気になる内容があります。${familySummary}`
        : `確認できた範囲では普段通りの様子です。${familySummary}`;
    const callResultUrl = new URL(this.#config.apiUrl);
    callResultUrl.pathname = "/api/internal/call-results";

    let response: Response;
    try {
      response = await this.#fetch(callResultUrl, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${this.#config.ingestKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          event_version: "call.result.v1",
          conversation_id: input.callSessionId,
          family_id: subject.family_id,
          person_id: subject.person_id,
          started_at: input.startedAt,
          ended_at: input.endedAt,
          summary: familySummary,
          overall_status: input.analysis.status === "review_required"
            ? "review"
            : input.analysis.status,
          daily_state: dailyState,
          ai_insight: this.#truncate(aiInsight, 2_000),
          family_summary: familySummary,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ObservationHandoffError("call_result_request_failed");
    }
    if (!response.ok) {
      throw new ObservationHandoffError("call_result_http_error", {
        httpStatus: response.status,
      });
    }
  }

  async sendFamilyContextInteractions(input: {
    callSessionId: string;
    occurredAt: string;
    interactions: readonly FamilyContextInteraction[];
    subject?: SubjectIdentityV1;
  }): Promise<number> {
    if (input.interactions.length === 0) return 0;
    const subject = this.#subject(input.subject);
    const url = new URL(this.#config.apiUrl);
    url.pathname = "/api/internal/family-context-interactions";

    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${this.#config.ingestKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          event_version: "family_context.interactions.v1",
          conversation_id: input.callSessionId,
          family_id: subject.family_id,
          person_id: subject.person_id,
          conversation_at: input.occurredAt,
          interactions: input.interactions,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ObservationHandoffError("family_context_request_failed");
    }
    if (!response.ok) {
      throw new ObservationHandoffError("family_context_http_error", {
        httpStatus: response.status,
      });
    }
    return input.interactions.length;
  }

  async sendSeniorEngagementValidation(input: {
    event: ConversationTranscriptReadyV1;
    aiIdentitySignals: AiIdentitySignals;
    engagementSignals: EngagementSignals;
  }): Promise<void> {
    const subject = this.#subject(input.event.data.subject);
    const metadata = input.event.data.senior_engagement;
    const url = new URL(this.#config.apiUrl);
    url.pathname = "/api/internal/senior-engagement-metrics";

    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${this.#config.ingestKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          event_version: "senior_engagement.call_completed.v1",
          conversation_id: input.event.data.call_session_id,
          family_id: subject.family_id,
          person_id: subject.person_id,
          started_at: input.event.data.started_at,
          ended_at: input.event.data.ended_at,
          duration_seconds: Math.floor(input.event.data.duration_ms / 1_000),
          user_turn_count: input.event.data.metrics.user_turns,
          ai_turn_count: input.event.data.metrics.assistant_turns,
          explicit_goodbye_observed: metadata.explicit_goodbye_observed,
          ended_after_explicit_goodbye:
            metadata.ended_after_explicit_goodbye,
          abrupt_ending: metadata.abrupt_ending,
          repeat_request_count: metadata.repeat_request_count,
          interruption_overlap_count: input.event.data.metrics.interruptions,
          family_context_available_count:
            metadata.family_context_available_count,
          call_sequence_number: metadata.call_sequence_number,
          initiated_by: metadata.initiated_by,
          intro_policy_version: metadata.intro_policy_version,
          conversation_policy_version: metadata.conversation_policy_version,
          ai_identity_signals: {
            asked_who_are_you: input.aiIdentitySignals.askedWhoAreYou,
            asked_if_ai: input.aiIdentitySignals.askedIfAi,
            ai_identity_confusion:
              input.aiIdentitySignals.aiIdentityConfusion,
            ai_rejection: input.aiIdentitySignals.aiRejection,
          },
          engagement_signals: {
            explicit_positive: input.engagementSignals.explicitPositive,
            explicit_negative: input.engagementSignals.explicitNegative,
            wants_to_talk_again:
              input.engagementSignals.wantsToTalkAgain,
            wants_longer_conversation:
              input.engagementSignals.wantsLongerConversation,
            conversation_burden:
              input.engagementSignals.conversationBurden,
            requested_stop_contact:
              input.engagementSignals.requestedStopContact,
          },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ObservationHandoffError("senior_engagement_request_failed");
    }
    if (!response.ok) {
      throw new ObservationHandoffError("senior_engagement_http_error", {
        httpStatus: response.status,
      });
    }
  }

  async #publish(
    subject: SubjectIdentityV1,
    observations: readonly PublishableObservation[],
  ): Promise<void> {
    await Promise.all(observations.map(async (observation) => {
      let response: Response;
      try {
        response = await this.#fetch(this.#config.apiUrl, {
          method: "POST",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${this.#config.ingestKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            event_id: observation.eventId,
            event_version: "observation.created.v1",
            family_id: subject.family_id,
            person_id: subject.person_id,
            category: observation.category,
            source: "self_reported",
            summary: observation.summary,
            observed_at: observation.observedAt,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        throw new ObservationHandoffError("observation_request_failed");
      }
      if (!response.ok) {
        throw new ObservationHandoffError("observation_http_error", {
          httpStatus: response.status,
        });
      }
    }));
  }

  #subject(subject: SubjectIdentityV1 | undefined): SubjectIdentityV1 {
    const resolved = subject ?? this.#config.defaultIdentity;
    if (!resolved) throw new ObservationHandoffError("missing_subject");
    return resolved;
  }

  #summary(
    analysis: TranscriptAnalysis,
    key: "meal" | "sleep" | "outing" | "mood" | "activity" | "physicalCondition",
  ): string | null {
    const item = analysis.dailyState[key];
    return item.status === "unknown" || item.summary === null
      ? null
      : this.#truncate(item.summary, 500);
  }

  #truncate(value: string, maximumCharacters: number): string {
    return [...value].slice(0, maximumCharacters).join("");
  }
}

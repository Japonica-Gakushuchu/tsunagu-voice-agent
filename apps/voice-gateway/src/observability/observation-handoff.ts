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
import {
  HandoffHttpTransport,
  type DeliveryErrorCode,
  type OutboundDelivery,
  type ReliableDeliveryPort,
} from "./delivery-outbox.js";
import type {
  ExplicitFamilyShareConsent,
  ObservationCategory,
} from "../family/family-sharing-policy.js";
import {
  filterGoalCoverageForFamily,
  mayShareObservation,
  mayShareWithFamily,
  resolvePrivacySettings,
} from "../family/family-sharing-policy.js";
import type { FamilyPrivacySettings } from "../family/family-care-settings-client.js";

const REQUEST_TIMEOUT_MS = 5_000;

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
  | DeliveryErrorCode
  | "family_context_request_failed"
  | "family_context_http_error"
  | "senior_engagement_request_failed"
  | "senior_engagement_http_error";

export class ObservationHandoff {
  readonly #config: ObservationHandoffConfig;
  readonly #transport: HandoffHttpTransport;
  readonly #delivery: ReliableDeliveryPort | undefined;
  readonly #fetch: typeof fetch;

  constructor(
    config: ObservationHandoffConfig,
    options: {
      fetchImpl?: typeof fetch;
      delivery?: ReliableDeliveryPort;
    } = {},
  ) {
    this.#config = config;
    this.#transport = new HandoffHttpTransport(config, {
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
    this.#delivery = options.delivery;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async send(event: ConversationUxMetricsV1): Promise<number> {
    const subject = this.#subject(event.data.subject);
    const privacy = resolvePrivacySettings(
      event.data.family_care_settings_snapshot?.privacy,
    );
    const familyCoverage = filterGoalCoverageForFamily(
      event.data.goal_coverage,
      privacy,
    );
    const observations = OBSERVATION_MAPPINGS.filter(
      (mapping) => familyCoverage[mapping.goal],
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
    privacy?: FamilyPrivacySettings;
    explicitlyConfirmed?: ExplicitFamilyShareConsent;
  }): Promise<number> {
    const subject = this.#subject(input.subject);
    const privacy = resolvePrivacySettings(input.privacy);
    const observations = ANALYSIS_MAPPINGS.flatMap((mapping) => {
      const item = input.analysis.dailyState[mapping.key];
      if (
        item.status === "unknown"
        || item.summary === null
        || !mayShareObservation(
          privacy,
          mapping.category,
          input.explicitlyConfirmed,
        )
      ) return [];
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
    privacy?: FamilyPrivacySettings;
    explicitlyConfirmed?: ExplicitFamilyShareConsent;
  }): Promise<void> {
    const subject = this.#subject(input.subject);
    const privacy = resolvePrivacySettings(input.privacy);
    const dailyState = {
      meal: this.#shareableSummary(input, privacy, "meal", "meal"),
      sleep: this.#shareableSummary(input, privacy, "sleep", "sleep"),
      outing: this.#shareableSummary(input, privacy, "outing", "outing"),
      mood: this.#shareableSummary(input, privacy, "mood", "mood"),
      activity: this.#shareableSummary(input, privacy, "activity", "activity"),
      physical_condition: this.#shareableSummary(
        input,
        privacy,
        "physical_condition",
        "physicalCondition",
      ),
    };
    const summaries = Object.values(dailyState).filter(
      (summary): summary is string => summary !== null,
    );
    const familySummary = this.#truncate(
      summaries.length > 0
        ? summaries.join("。")
        : "この通話で家族へ共有する近況はありません。",
      2_000,
    );
    const safetyMayBeShared = mayShareWithFamily(
      privacy,
      "important_safety",
      input.explicitlyConfirmed,
    );
    const hasShareableChange = Object.entries(dailyState).some(([key, summary]) => {
      if (summary === null) return false;
      const analysisKey = key === "physical_condition" ? "physicalCondition" : key;
      const item = input.analysis.dailyState[
        analysisKey as keyof TranscriptAnalysis["dailyState"]
      ];
      return item.status === "reported_change";
    });
    const overallStatus = safetyMayBeShared && input.analysis.safetyFlags.length > 0
      ? "review"
      : hasShareableChange
        ? "attention"
        : "normal";
    const aiInsight = overallStatus === "review"
      ? "家族による確認をおすすめする内容があります。"
      : overallStatus === "attention"
        ? `少し気になる内容があります。${familySummary}`
        : `確認できた範囲では普段通りの様子です。${familySummary}`;
    await this.#deliver({
      kind: "call_result",
      idempotencyKey: `call-result:${input.callSessionId}`,
      payload: {
        event_version: "call.result.v1",
        conversation_id: input.callSessionId,
        family_id: subject.family_id,
        person_id: subject.person_id,
        started_at: input.startedAt,
        ended_at: input.endedAt,
        summary: familySummary,
        overall_status: overallStatus,
        daily_state: dailyState,
        ai_insight: this.#truncate(aiInsight, 2_000),
        family_summary: familySummary,
      },
    });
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
      await this.#deliver({
        kind: "observation",
        idempotencyKey: `observation:${observation.eventId}`,
        payload: {
            event_id: observation.eventId,
            event_version: "observation.created.v1",
            family_id: subject.family_id,
            person_id: subject.person_id,
            category: observation.category,
            source: "self_reported",
            summary: observation.summary,
            observed_at: observation.observedAt,
        },
      });
    }));
  }

  async #deliver(delivery: OutboundDelivery): Promise<void> {
    if (this.#delivery) {
      await this.#delivery.deliver(delivery);
      return;
    }
    const result = await this.#transport.send(delivery);
    if (!result.ok) {
      throw new ObservationHandoffError(result.code, {
        ...(result.httpStatus === undefined
          ? {}
          : { httpStatus: result.httpStatus }),
      });
    }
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

  #shareableSummary(
    input: {
      analysis: TranscriptAnalysis;
      explicitlyConfirmed?: ExplicitFamilyShareConsent;
    },
    privacy: FamilyPrivacySettings,
    category: ObservationCategory,
    key: "meal" | "sleep" | "outing" | "mood" | "activity" | "physicalCondition",
  ): string | null {
    if (!mayShareObservation(privacy, category, input.explicitlyConfirmed)) {
      return null;
    }
    return this.#summary(input.analysis, key);
  }

  #truncate(value: string, maximumCharacters: number): string {
    return [...value].slice(0, maximumCharacters).join("");
  }
}

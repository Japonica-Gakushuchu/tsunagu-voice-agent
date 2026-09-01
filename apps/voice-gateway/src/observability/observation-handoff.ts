import type { ConversationUxMetricsV1 } from "../../../../packages/contracts/src/conversation-ux-metrics-v1.js";
import type { ConversationGoalCoverage } from "../../../../packages/conversation/src/conversation-goals.js";
import type { TranscriptAnalysis } from "../analysis/analysis-schema.js";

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
  familyId: string;
  personId: string;
};

export class ObservationHandoffError extends Error {
  constructor() {
    super("Observation handoff failed");
    this.name = "ObservationHandoffError";
  }
}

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
    const observations = OBSERVATION_MAPPINGS.filter(
      (mapping) => event.data.goal_coverage[mapping.goal],
    ).map((mapping) => ({
      eventId: `${event.data.call_session_id}:${mapping.category}`,
      category: mapping.category,
      summary: mapping.summary,
      observedAt: event.occurred_at,
    }));

    await this.#publish(observations);
    return observations.length;
  }

  async sendAnalysis(input: {
    callSessionId: string;
    occurredAt: string;
    analysis: TranscriptAnalysis;
  }): Promise<number> {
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

    await this.#publish(observations);
    return observations.length;
  }

  async #publish(observations: readonly PublishableObservation[]): Promise<void> {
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
            family_id: this.#config.familyId,
            person_id: this.#config.personId,
            category: observation.category,
            source: "self_reported",
            summary: observation.summary,
            observed_at: observation.observedAt,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        throw new ObservationHandoffError();
      }
      if (!response.ok) throw new ObservationHandoffError();
    }));
  }
}

import type { ConversationTranscriptReadyV1 } from "../../../../packages/contracts/src/conversation-transcript-ready-v1.js";
import type { TranscriptAnalysis } from "./analysis-schema.js";
import type { AnalysisStore } from "./analysis-store.js";
import { analyzeTranscript } from "./transcript-analyzer.js";
import type { ObservationHandoff } from "../observability/observation-handoff.js";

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

type ObservationPublisher = Pick<ObservationHandoff, "sendAnalysis">;

export type PostCallAnalysisResult = {
  status: TranscriptAnalysis["status"] | "skipped";
  observationCount: number;
};

export function formatTranscriptForAnalysis(
  event: ConversationTranscriptReadyV1,
): string {
  return event.data.transcript
    .map((segment) => `${segment.speaker === "user" ? "user" : "ai"}: ${segment.text}`)
    .join("\n");
}

export class PostCallAnalysisCoordinator {
  readonly #apiKey: string;
  readonly #model: string;
  readonly #familyId: string;
  readonly #personId: string;
  readonly #store: AnalysisStorePort;
  readonly #publisher: ObservationPublisher;
  readonly #analyze: AnalyzeTranscript;

  constructor(
    config: {
      apiKey: string;
      model: string;
      familyId: string;
      personId: string;
    },
    dependencies: {
      store: AnalysisStorePort;
      publisher: ObservationPublisher;
      analyze?: AnalyzeTranscript;
    },
  ) {
    this.#apiKey = config.apiKey;
    this.#model = config.model;
    this.#familyId = config.familyId;
    this.#personId = config.personId;
    this.#store = dependencies.store;
    this.#publisher = dependencies.publisher;
    this.#analyze = dependencies.analyze ?? analyzeTranscript;
    this.#store.registerFamilyMember({
      familyId: this.#familyId,
      personId: this.#personId,
      role: "senior",
    });
  }

  async handle(event: ConversationTranscriptReadyV1): Promise<PostCallAnalysisResult> {
    if (!event.data.transcript.some((segment) => segment.speaker === "user")) {
      return { status: "skipped", observationCount: 0 };
    }

    const transcript = formatTranscriptForAnalysis(event);
    const previous = this.#store.findLatest(
      this.#familyId,
      this.#personId,
      event.occurred_at,
    );
    const history = this.#store.findHistory({
      familyId: this.#familyId,
      subjectId: this.#personId,
      before: event.occurred_at,
      maxAgeDays: 30,
      limit: 30,
      excludeCallId: event.data.call_session_id,
    });
    const analysis = await this.#analyze(transcript, {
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
      familyId: this.#familyId,
      subjectId: this.#personId,
      transcript,
      analysis,
    });
    const observationCount = await this.#publisher.sendAnalysis({
      callSessionId: event.data.call_session_id,
      occurredAt: event.occurred_at,
      analysis,
    });

    return { status: analysis.status, observationCount };
  }
}

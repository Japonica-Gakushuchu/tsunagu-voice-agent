import type { ConversationTranscriptReadyV1 } from "../../../../packages/contracts/src/conversation-transcript-ready-v1.js";
import type { TranscriptAnalysis } from "./analysis-schema.js";
import type { AnalysisStore } from "./analysis-store.js";
import { analyzeTranscript } from "./transcript-analyzer.js";
import type { ObservationHandoff } from "../observability/observation-handoff.js";
import type { SubjectIdentityV1 } from "../../../../packages/contracts/src/subject-identity-v1.js";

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
>;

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
  readonly #defaultIdentity: SubjectIdentityV1 | undefined;
  readonly #store: AnalysisStorePort;
  readonly #publisher: ObservationPublisher;
  readonly #analyze: AnalyzeTranscript;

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
    },
  ) {
    this.#apiKey = config.apiKey;
    this.#model = config.model;
    this.#defaultIdentity = config.defaultIdentity;
    this.#store = dependencies.store;
    this.#publisher = dependencies.publisher;
    this.#analyze = dependencies.analyze ?? analyzeTranscript;
  }

  async handle(event: ConversationTranscriptReadyV1): Promise<PostCallAnalysisResult> {
    if (!event.data.transcript.some((segment) => segment.speaker === "user")) {
      return { status: "skipped", observationCount: 0 };
    }
    const subject = event.data.subject ?? this.#defaultIdentity;
    if (!subject) throw new Error("Post-call analysis subject is missing");
    this.#store.registerFamilyMember({
      familyId: subject.family_id,
      personId: subject.person_id,
      role: "senior",
    });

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
      familyId: subject.family_id,
      subjectId: subject.person_id,
      transcript,
      analysis,
    });
    const [observationCount] = await Promise.all([
      this.#publisher.sendAnalysis({
        callSessionId: event.data.call_session_id,
        occurredAt: event.occurred_at,
        analysis,
        subject,
      }),
      this.#publisher.sendCallResult({
        callSessionId: event.data.call_session_id,
        startedAt: event.data.started_at,
        endedAt: event.data.ended_at,
        analysis,
        subject,
      }),
    ]);

    return { status: analysis.status, observationCount };
  }
}

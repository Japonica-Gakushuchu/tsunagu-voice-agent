import type { AnalysisStore } from "./analysis-store.js";
import { processCallTranscript, type StructuredTranscriptAnalyzer } from "./post-call-pipeline.js";

export class AnalysisJobRunner {
  readonly #store: AnalysisStore;
  readonly #apiKey: string;
  readonly #model: string;
  readonly #analyzer: StructuredTranscriptAnalyzer | undefined;
  #timer: NodeJS.Timeout | undefined;
  #active: Promise<boolean> | undefined;

  constructor(input: { store: AnalysisStore; apiKey: string; model: string; analyzer?: StructuredTranscriptAnalyzer }) {
    this.#store = input.store;
    this.#apiKey = input.apiKey;
    this.#model = input.model;
    this.#analyzer = input.analyzer;
  }

  start(intervalMs = 5_000): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.runOnce(), intervalMs);
    this.#timer.unref();
    void this.runOnce();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#active;
  }

  async runOnce(now?: string): Promise<boolean> {
    if (this.#active) return false;
    const active = this.#execute(now);
    this.#active = active;
    try {
      return await active;
    } finally {
      if (this.#active === active) this.#active = undefined;
    }
  }

  async #execute(now?: string): Promise<boolean> {
    const job = this.#store.claimAnalysisJob({ ...(now ? { now } : {}) });
    if (!job) return false;
    try {
      await processCallTranscript({
        transcript: { callSessionId: job.callId, familyId: job.familyId, subjectId: job.subjectId, turns: [], text: job.transcript },
        store: this.#store, apiKey: this.#apiKey, model: this.#model,
        ...(this.#analyzer ? { analyzer: this.#analyzer } : {}),
      });
      this.#store.completeAnalysisJob(job.callId);
    } catch {
      this.#store.retryAnalysisJob(job, "analysis_failed");
    }
    return true;
  }
}

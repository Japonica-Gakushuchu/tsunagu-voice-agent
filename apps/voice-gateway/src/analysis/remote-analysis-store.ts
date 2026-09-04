import { z } from "zod";

import { transcriptAnalysisSchema, type TranscriptAnalysis } from "./analysis-schema.js";
import type { AnalysisStorePort } from "./analysis-store-port.js";
import type { StoredAnalysis } from "./analysis-store.js";
import { buildPersistedConversationSummary } from "./persisted-conversation-summary.js";

const responseSchema = z.object({
  items: z.array(z.object({
    call_id: z.string(),
    transcript: z.string(),
    analysis: transcriptAnalysisSchema,
    analyzed_at: z.iso.datetime(),
  })),
});

export class RemoteAnalysisStoreError extends Error {
  constructor(readonly operation: "history" | "save", readonly status?: number) {
    super(`Remote analysis store ${operation} failed`);
    this.name = "RemoteAnalysisStoreError";
  }
}
export class RemoteAnalysisStore implements AnalysisStorePort {
  readonly #baseUrl: URL;
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;

  constructor(
    config: { baseUrl: string; apiKey: string },
    options: { fetchImpl?: typeof fetch } = {},
  ) {
    this.#baseUrl = new URL(config.baseUrl);
    this.#apiKey = config.apiKey;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  registerFamilyMember(): void {
    // Membership is created transactionally by the data service when saving.
  }

  async findLatest(
    familyId: string,
    subjectId: string,
    before = new Date().toISOString(),
  ): Promise<StoredAnalysis | undefined> {
    const items = await this.#history({
      familyId,
      subjectId,
      before,
      maxAgeDays: 3_650,
      limit: 1,
    });
    return items[0];
  }

  async findHistory(input: {
    familyId: string;
    subjectId: string;
    before: string;
    maxAgeDays: number;
    limit: number;
    excludeCallId?: string;
  }): Promise<TranscriptAnalysis[]> {
    return (await this.#history(input)).map((item) => item.analysis);
  }

  async save(input: {
    callId: string;
    familyId: string;
    subjectId: string;
    transcript: string;
    analysis: TranscriptAnalysis;
  }): Promise<void> {
    let response: Response;
    try {
      response = await this.#fetch(new URL("/api/internal/call-analyses", this.#baseUrl), {
        method: "POST",
        headers: this.#headers(),
        body: JSON.stringify({
          call_id: input.callId,
          family_id: input.familyId,
          person_id: input.subjectId,
          // Keep the legacy field name during the rolling deployment, but never
          // send or persist the full transcript after analysis has completed.
          transcript: buildPersistedConversationSummary(input.analysis),
          analysis: input.analysis,
          analyzed_at: input.analysis.analysisMetadata.analyzedAt,
        }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      throw new RemoteAnalysisStoreError("save");
    }
    if (!response.ok) throw new RemoteAnalysisStoreError("save", response.status);
  }

  async #history(input: {
    familyId: string;
    subjectId: string;
    before: string;
    maxAgeDays: number;
    limit: number;
    excludeCallId?: string;
  }): Promise<StoredAnalysis[]> {
    const url = new URL("/api/internal/analysis-history", this.#baseUrl);
    url.searchParams.set("family_id", input.familyId);
    url.searchParams.set("person_id", input.subjectId);
    url.searchParams.set("before", input.before);
    url.searchParams.set("max_age_days", String(input.maxAgeDays));
    url.searchParams.set("limit", String(input.limit));
    if (input.excludeCallId) url.searchParams.set("exclude_call_id", input.excludeCallId);
    let response: Response;
    try {
      response = await this.#fetch(url, {
        headers: this.#headers(),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      throw new RemoteAnalysisStoreError("history");
    }
    if (!response.ok) throw new RemoteAnalysisStoreError("history", response.status);
    const parsed = responseSchema.safeParse(await response.json());
    if (!parsed.success) throw new RemoteAnalysisStoreError("history", response.status);
    return parsed.data.items.map((item) => ({
      callId: item.call_id,
      transcript: item.transcript,
      analysis: item.analysis,
      analyzedAt: item.analyzed_at,
    }));
  }

  #headers(): Record<string, string> {
    return {
      Accept: "application/json",
      Authorization: `Bearer ${this.#apiKey}`,
      "Content-Type": "application/json",
    };
  }
}


import type { TranscriptAnalysis } from "./analysis-schema.js";
import type { StoredAnalysis } from "./analysis-store.js";

export interface AnalysisStorePort {
  registerFamilyMember(input: {
    familyId: string;
    personId: string;
    role: "senior" | "child";
  }): void | Promise<void>;
  findLatest(
    familyId: string,
    subjectId: string,
    before?: string,
  ): StoredAnalysis | undefined | Promise<StoredAnalysis | undefined>;
  findHistory(input: {
    familyId: string;
    subjectId: string;
    before: string;
    maxAgeDays: number;
    limit: number;
    excludeCallId?: string;
  }): TranscriptAnalysis[] | Promise<TranscriptAnalysis[]>;
  save(input: {
    callId: string;
    familyId: string;
    subjectId: string;
    transcript: string;
    analysis: TranscriptAnalysis;
  }): void | Promise<void>;
}


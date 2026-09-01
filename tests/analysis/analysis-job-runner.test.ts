import { describe, expect, it, vi } from "vitest";
import { AnalysisJobRunner } from "../../apps/voice-gateway/src/analysis/analysis-job-runner.js";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";

const notMentioned = {
  mention_status: "not_mentioned" as const, assessment: "unknown" as const,
  observation: null, confidence: null, evidence: [],
  privacy: { sharing_scope: "record_only" as const, sensitivity: "normal" as const, approval_required: false as const },
};
const analysis = {
  schema_version: "post_call_analysis.v1" as const,
  meal: notMentioned, sleep: notMentioned, outing: notMentioned, mood: notMentioned,
};

function createStore(): AnalysisStore {
  const store = new AnalysisStore(":memory:");
  store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
  return store;
}

describe("AnalysisJobRunner", () => {
  it("persists a job before processing and removes its duplicate transcript after success", async () => {
    const store = createStore();
    store.enqueueAnalysisJob({ callId: "call-1", familyId: "family-1", subjectId: "senior-1", transcript: "ユーザー: 元気だよ" });
    const analyzer = vi.fn(async () => analysis);
    const runner = new AnalysisJobRunner({ store, apiKey: "test-key", model: "test-model", analyzer });

    expect(store.getAnalysisJobStatus("call-1")).toMatchObject({ status: "pending", attemptCount: 0, transcriptRetained: true });
    expect(await runner.runOnce()).toBe(true);
    expect(store.getAnalysisJobStatus("call-1")).toEqual({ status: "completed", attemptCount: 1, transcriptRetained: false, errorCode: null });
    store.close();
  });

  it("keeps a failed job for retry without storing provider error details", async () => {
    const store = createStore();
    store.enqueueAnalysisJob({ callId: "call-2", familyId: "family-1", subjectId: "senior-1", transcript: "retry text" });
    const analyzer = vi.fn(async () => { throw new Error("secret provider response"); });
    const runner = new AnalysisJobRunner({ store, apiKey: "test-key", model: "test-model", analyzer });

    await runner.runOnce();
    expect(store.getAnalysisJobStatus("call-2")).toEqual({
      status: "pending", attemptCount: 1, transcriptRetained: true, errorCode: "analysis_failed",
    });
    expect(JSON.stringify(store.getAnalysisJobStatus("call-2"))).not.toContain("secret provider response");
    store.close();
  });

  it("stops retrying after the configured maximum attempts", async () => {
    const store = createStore();
    store.enqueueAnalysisJob({ callId: "call-3", familyId: "family-1", subjectId: "senior-1", transcript: "failed text", maxAttempts: 1 });
    const runner = new AnalysisJobRunner({
      store, apiKey: "test-key", model: "test-model",
      analyzer: async () => { throw new Error("unavailable"); },
    });

    await runner.runOnce();
    expect(store.getAnalysisJobStatus("call-3")).toMatchObject({ status: "failed", attemptCount: 1 });
    expect(await runner.runOnce()).toBe(false);
    store.close();
  });

  it("waits for an in-flight analysis during graceful shutdown", async () => {
    const store = createStore();
    store.enqueueAnalysisJob({ callId: "call-4", familyId: "family-1", subjectId: "senior-1", transcript: "shutdown text" });
    let release = (): void => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const runner = new AnalysisJobRunner({
      store, apiKey: "test-key", model: "test-model",
      analyzer: async () => { await pending; return analysis; },
    });
    const run = runner.runOnce();
    let stopped = false;
    const stop = runner.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await Promise.all([run, stop]);
    expect(store.getAnalysisJobStatus("call-4")?.status).toBe("completed");
    store.close();
  });
});

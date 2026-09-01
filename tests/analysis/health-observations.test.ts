import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";

const notMentioned = {
  mention_status: "not_mentioned" as const, assessment: "unknown" as const,
  observation: null, confidence: null, evidence: [],
  privacy: { sharing_scope: "record_only" as const, sensitivity: "normal" as const, approval_required: false as const },
};
const privatePrivacy = {
  sharing_scope: "record_only" as const, sensitivity: "sensitive" as const, approval_required: false as const,
};

describe("medication and fall observations", () => {
  it("stores adherence without a product name and carries fall follow-up into the next call", () => {
    const path = join(tmpdir(), `tsunagu-health-${randomUUID()}.db`);
    const store = new AnalysisStore(path);
    try {
      store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
      store.saveStructured({
        callId: "call-1", familyId: "family-1", subjectId: "senior-1",
        transcript: "ユーザー: アムロジピンという高血圧の薬を今朝は飲み忘れた\nユーザー: 昨日転んで腕をぶつけたが、自分で起きられた",
        analysis: {
          schema_version: "post_call_analysis.v1", meal: notMentioned, sleep: notMentioned, outing: notMentioned, mood: notMentioned,
          medication: {
            mention_status: "mentioned", adherence: "missed", purpose: "blood_pressure",
            observation: "アムロジピンを飲み忘れた", confidence: 0.95, evidence: [], requires_follow_up: true, privacy: privatePrivacy,
          },
          fall_or_injury: {
            mention_status: "mentioned", occurred: true, when: "昨日", body_impact: "腕をぶつけた",
            current_complaint: null, mobility_after_event: "able_to_get_up", urgent_indicators: [],
            observation: "昨日転んで腕をぶつけ、自分で起きた", confidence: 0.95,
            evidence: [{ speaker: "user", text: "昨日転んで腕をぶつけたが、自分で起きられた" }],
            requires_follow_up: true, privacy: privatePrivacy,
          },
        },
      });
      const raw = new Database(path, { readonly: true });
      try {
        const json = (raw.prepare("SELECT analysis_json FROM structured_analyses").get() as { analysis_json: string }).analysis_json;
        expect(json).not.toContain("アムロジピン");
        expect(JSON.parse(json).medication).toMatchObject({
          adherence: "missed", purpose: "blood_pressure", observation: "本人は飲み忘れがあったと話した（本人申告: 血圧に関する薬）", evidence: [],
        });
      } finally { raw.close(); }
      const context = store.buildNextCallContext("family-1", "senior-1");
      expect(context).toContain("服薬状況を確認する");
      expect(context).toContain("前回の転倒後の状態");
      expect(context).not.toContain("アムロジピン");
    } finally {
      store.close();
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    }
  });
});

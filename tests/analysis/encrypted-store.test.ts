import { randomBytes, randomUUID } from "node:crypto";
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

describe("encrypted AnalysisStore", () => {
  it("does not leave transcripts, structured analysis, or family payloads as plaintext", () => {
    const path = join(tmpdir(), `tsunagu-encrypted-${randomUUID()}.db`);
    const key = randomBytes(32).toString("base64");
    const store = new AnalysisStore(path, { encryptionKey: key });
    try {
      store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
      store.registerFamilyMember({ familyId: "family-1", personId: "child-1", role: "child" });
      store.saveStructured({
        callId: "call-1", familyId: "family-1", subjectId: "senior-1", transcript: "秘密の会話本文",
        analysis: { schema_version: "post_call_analysis.v1", meal: notMentioned, sleep: notMentioned, outing: notMentioned, mood: notMentioned },
      });
      expect(store.listPendingNotifications("family-1", "child-1", 10)[0]?.payload)
        .toMatchObject({ schema_version: "family_projection.v1" });

      const raw = new Database(path, { readonly: true });
      try {
        const values = [
          (raw.prepare("SELECT content AS value FROM transcripts").get() as { value: string }).value,
          (raw.prepare("SELECT analysis_json AS value FROM structured_analyses").get() as { value: string }).value,
          (raw.prepare("SELECT payload_json AS value FROM family_notifications").get() as { value: string }).value,
        ];
        expect(values.every((value) => value.startsWith("enc:v1:"))).toBe(true);
        expect(values.join(" ")).not.toContain("秘密の会話本文");
        expect(values.join(" ")).not.toContain("family_projection.v1");
      } finally {
        raw.close();
      }
    } finally {
      store.close();
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    }
  });

  it("re-encrypts legacy plaintext in place", () => {
    const path = join(tmpdir(), `tsunagu-reencrypt-${randomUUID()}.db`);
    const key = randomBytes(32).toString("base64");
    const legacy = new AnalysisStore(path);
    legacy.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    legacy.saveStructured({
      callId: "legacy-call", familyId: "family-1", subjectId: "senior-1", transcript: "legacy private text",
      analysis: { schema_version: "post_call_analysis.v1", meal: notMentioned, sleep: notMentioned, outing: notMentioned, mood: notMentioned },
    });
    legacy.close();
    const encrypted = new AnalysisStore(path, { encryptionKey: key });
    try {
      expect(encrypted.reencryptSensitiveData()).toBeGreaterThan(0);
      const raw = new Database(path, { readonly: true });
      try {
        const content = (raw.prepare("SELECT content FROM transcripts").get() as { content: string }).content;
        expect(content).toMatch(/^enc:v1:/);
        expect(content).not.toContain("legacy private text");
      } finally { raw.close(); }
    } finally {
      encrypted.close();
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    }
  });
});

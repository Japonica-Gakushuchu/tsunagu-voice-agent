import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { buildPersistedConversationSummary } from "../../apps/voice-gateway/src/analysis/persisted-conversation-summary.js";
import {
  PersistentDeliveryOutbox,
  type DeliveryTransport,
  type OutboundDelivery,
} from "../../apps/voice-gateway/src/observability/delivery-outbox.js";
import type { SafeLogger } from "../../apps/voice-gateway/src/observability/safe-logger.js";
import {
  SensitiveDataCipher,
  SensitiveDataIntegrityError,
} from "../../apps/voice-gateway/src/security/sensitive-data-cipher.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";

const directories: string[] = [];
const logger: SafeLogger = { info() {}, error() {} };
const failingTransport: DeliveryTransport = {
  async send() {
    return { ok: false, code: "observation_request_failed", retryable: true };
  },
};

function databasePath() {
  const directory = mkdtempSync(join(tmpdir(), "mimoria-encrypted-storage-"));
  directories.push(directory);
  return join(directory, "test.db");
}

function cipher(key: string, allowLegacyPlaintextRead = false) {
  return new SensitiveDataCipher({
    encryptionKey: key,
    allowPlaintextStorage: false,
    allowLegacyPlaintextRead,
  });
}

function outboxConfig(path: string) {
  return {
    databasePath: path,
    maxAttempts: 5,
    baseDelayMs: 100,
    maxDelayMs: 1_000,
    pollIntervalMs: 60_000,
    batchSize: 10,
  };
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("encrypted SQLite storage", () => {
  it("encrypts every analysis value and decrypts it through the scoped store", () => {
    const path = databasePath();
    const key = randomBytes(32).toString("base64");
    const store = new AnalysisStore(path, { cipher: cipher(key) });
    const analysis = createAnalysisFixture("2026-09-02T00:00:00.000Z");
    analysis.shareCandidates.push({
      category: "sleep",
      observation: "眠りについての共有候補",
      reason: "synthetic test",
      evidence: [{ speaker: "user", text: "昨夜は眠れなかった" }],
      approvalRequired: true,
    });
    analysis.conversationNotes.push({
      category: "interests_hobbies",
      summary: "秘密の趣味メモ",
      sensitivity: "normal",
      sharingScope: "family_candidate",
      evidence: [{ speaker: "user", text: "最近は園芸をしている" }],
      approvalRequired: true,
    });
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    store.registerFamilyMember({ familyId: "family-1", personId: "child-1", role: "child" });
    store.save({
      callId: "call-1",
      familyId: "family-1",
      subjectId: "senior-1",
      transcript: "秘密の会話本文",
      analysis,
    });

    expect(store.findByCallId("call-1", "family-1", "senior-1")?.transcript)
      .toBe(buildPersistedConversationSummary(analysis));
    expect(store.listPendingNotifications("family-1", "child-1", 10))
      .toHaveLength(2);
    expect(store.countUnprotectedSensitiveValues()).toBe(0);

    const raw = new Database(path, { readonly: true });
    const values = [
      ...(raw.prepare("SELECT content AS value FROM transcripts").all() as { value: string }[]),
      ...(raw.prepare("SELECT transcript AS value FROM conversation_analyses").all() as { value: string }[]),
      ...(raw.prepare("SELECT analysis_json AS value FROM conversation_analyses").all() as { value: string }[]),
      ...(raw.prepare("SELECT state_json AS value FROM daily_states").all() as { value: string }[]),
      ...(raw.prepare("SELECT baseline_json AS value FROM baselines").all() as { value: string }[]),
      ...(raw.prepare("SELECT summary AS value FROM memories").all() as { value: string }[]),
      ...(raw.prepare("SELECT evidence_json AS value FROM memories").all() as { value: string }[]),
      ...(raw.prepare("SELECT payload_json AS value FROM family_notifications").all() as { value: string }[]),
    ].map((row) => row.value);
    const transcriptRowCount = (raw.prepare("SELECT COUNT(*) count FROM transcripts").get() as { count: number }).count;
    raw.close();

    expect(transcriptRowCount).toBe(0);
    expect(values.length).toBeGreaterThan(6);
    expect(values.every((value) => value.startsWith("enc:v1:aes256gcm:")))
      .toBe(true);
    expect(values.join(" ")).not.toContain("秘密の会話本文");
    expect(values.join(" ")).not.toContain("秘密の趣味メモ");
    expect(values.join(" ")).not.toContain("眠りについての共有候補");
    store.close();
  });

  it("encrypts Outbox payloads and restores them after restart", async () => {
    const path = databasePath();
    const key = randomBytes(32).toString("base64");
    const delivery: OutboundDelivery = {
      kind: "observation",
      idempotencyKey: `observation:${randomUUID()}`,
      payload: { summary: "再起動後に届ける秘密の要約" },
    };
    const first = new PersistentDeliveryOutbox(outboxConfig(path), {
      transport: failingTransport,
      logger,
      cipher: cipher(key),
      now: () => Date.parse("2026-09-02T00:00:00.000Z"),
      random: () => 1,
    });
    await first.deliver(delivery);
    await first.stop();

    const raw = new Database(path, { readonly: true });
    const stored = (raw.prepare(
      "SELECT payload_json FROM delivery_outbox",
    ).get() as { payload_json: string }).payload_json;
    raw.close();
    expect(stored).toMatch(/^enc:v1:aes256gcm:/);
    expect(stored).not.toContain("再起動後に届ける秘密の要約");

    const delivered: OutboundDelivery[] = [];
    const restarted = new PersistentDeliveryOutbox(outboxConfig(path), {
      transport: {
        async send(value) {
          delivered.push(value);
          return { ok: true };
        },
      },
      logger,
      cipher: cipher(key),
      now: () => Date.parse("2026-09-02T00:00:00.100Z"),
      random: () => 1,
    });
    await restarted.flushDue();
    expect(delivered).toEqual([delivery]);
    await restarted.stop();
  });

  it("fails closed for a wrong key and unapproved legacy plaintext", () => {
    const path = databasePath();
    const firstKey = randomBytes(32).toString("base64");
    const first = new AnalysisStore(path, { cipher: cipher(firstKey) });
    const analysis = createAnalysisFixture();
    first.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    first.save({ familyId: "family-1", subjectId: "senior-1", callId: "call-1", transcript: "private", analysis });
    first.close();

    expect(() => new AnalysisStore(path, {
      cipher: cipher(randomBytes(32).toString("base64")),
    })).toThrow(SensitiveDataIntegrityError);

    const legacyPath = databasePath();
    const legacy = new AnalysisStore(legacyPath, {
      cipher: new SensitiveDataCipher({
        allowPlaintextStorage: true,
        allowLegacyPlaintextRead: false,
      }),
    });
    legacy.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    legacy.save({ familyId: "family-1", subjectId: "senior-1", callId: "legacy", transcript: "legacy private", analysis });
    legacy.close();

    expect(() => new AnalysisStore(legacyPath, {
      cipher: cipher(firstKey),
    })).toThrow(SensitiveDataIntegrityError);
  });

  it("re-encrypts explicitly approved legacy analysis and Outbox data in place", async () => {
    const path = databasePath();
    const legacy = new AnalysisStore(path, {
      cipher: new SensitiveDataCipher({
        allowPlaintextStorage: true,
        allowLegacyPlaintextRead: false,
      }),
    });
    const analysis = createAnalysisFixture();
    legacy.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    legacy.save({ familyId: "family-1", subjectId: "senior-1", callId: "legacy", transcript: "legacy private", analysis });
    legacy.close();

    const legacyOutbox = new PersistentDeliveryOutbox(outboxConfig(path), {
      transport: failingTransport,
      logger,
      cipher: new SensitiveDataCipher({
        allowPlaintextStorage: true,
        allowLegacyPlaintextRead: false,
      }),
    });
    await legacyOutbox.deliver({
      kind: "observation",
      idempotencyKey: "legacy-delivery",
      payload: { summary: "legacy Outbox private" },
    });
    await legacyOutbox.stop();

    const key = randomBytes(32).toString("base64");
    const migrationCipher = cipher(key, true);
    const migrating = new AnalysisStore(path, { cipher: migrationCipher });
    const migratingOutbox = new PersistentDeliveryOutbox(outboxConfig(path), {
      transport: failingTransport,
      logger,
      cipher: migrationCipher,
    });
    expect(migrating.countUnprotectedSensitiveValues()).toBeGreaterThan(0);
    expect(migratingOutbox.countUnprotectedPayloads()).toBe(1);
    expect(migrating.reencryptSensitiveData()).toBeGreaterThan(0);
    expect(migratingOutbox.reencryptSensitiveData()).toBe(1);
    expect(migrating.countUnprotectedSensitiveValues()).toBe(0);
    expect(migratingOutbox.countUnprotectedPayloads()).toBe(0);
    await migratingOutbox.stop();
    migrating.close();

    const strictCipher = cipher(key);
    const strict = new AnalysisStore(path, { cipher: strictCipher });
    const strictOutbox = new PersistentDeliveryOutbox(outboxConfig(path), {
      transport: failingTransport,
      logger,
      cipher: strictCipher,
    });
    expect(strict.findByCallId("legacy", "family-1", "senior-1")?.transcript)
      .toBe(buildPersistedConversationSummary(analysis));
    expect(strictOutbox.countUnprotectedPayloads()).toBe(0);
    await strictOutbox.stop();
    strict.close();
  });
});

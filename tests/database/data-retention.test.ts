import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { DataRetentionManager } from "../../apps/voice-gateway/src/database/data-retention.js";
import {
  PersistentDeliveryOutbox,
  type DeliveryTransport,
} from "../../apps/voice-gateway/src/observability/delivery-outbox.js";
import type {
  SafeLogEvent,
  SafeLogFields,
  SafeLogger,
} from "../../apps/voice-gateway/src/observability/safe-logger.js";
import { createAnalysisFixture } from "../helpers/analysis-fixture.js";
import { createPlaintextTestCipher } from "../helpers/test-cipher.js";

const directories: string[] = [];
const transport: DeliveryTransport = {
  async send() {
    return { ok: false, code: "observation_request_failed", retryable: true };
  },
};

class RecordingLogger implements SafeLogger {
  readonly entries: Array<{ event: SafeLogEvent; fields: SafeLogFields }> = [];
  info(event: SafeLogEvent, fields: SafeLogFields = {}) {
    this.entries.push({ event, fields });
  }
  error(event: SafeLogEvent, fields: SafeLogFields = {}) {
    this.entries.push({ event, fields });
  }
}

function databasePath() {
  const directory = mkdtempSync(join(tmpdir(), "mimoria-retention-"));
  directories.push(directory);
  return join(directory, "test.db");
}

function analysisWithNotification(analyzedAt: string) {
  const analysis = createAnalysisFixture(analyzedAt);
  analysis.shareCandidates.push({
    category: "sleep",
    observation: "retention test observation",
    reason: "synthetic test",
    evidence: [{ speaker: "user", text: "synthetic evidence" }],
    approvalRequired: true,
  });
  return analysis;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("DataRetentionManager", () => {
  it("purges expired data at a strict boundary while protecting pending work", async () => {
    const path = databasePath();
    const store = new AnalysisStore(path, { cipher: createPlaintextTestCipher() });
    store.registerFamilyMember({ familyId: "family-1", personId: "senior-1", role: "senior" });
    store.registerFamilyMember({ familyId: "family-1", personId: "child-1", role: "child" });
    store.save({
      familyId: "family-1", subjectId: "senior-1", callId: "expired-call",
      transcript: "expired transcript", analysis: createAnalysisFixture("2026-09-02T23:59:59.999Z"),
    });
    store.save({
      familyId: "family-1", subjectId: "senior-1", callId: "boundary-call",
      transcript: "boundary transcript", analysis: createAnalysisFixture("2026-09-03T00:00:00.000Z"),
    });
    store.save({
      familyId: "family-1", subjectId: "senior-1", callId: "protected-call",
      transcript: "protected transcript", analysis: analysisWithNotification("2026-09-01T00:00:00.000Z"),
    });
    store.save({
      familyId: "family-1", subjectId: "senior-1", callId: "delivered-call",
      transcript: "delivered transcript", analysis: analysisWithNotification("2026-09-01T00:00:00.000Z"),
    });
    const delivered = store.listPendingNotifications("family-1", "child-1", 10)
      .find((item) => item.conversationId === "delivered-call");
    if (!delivered) throw new Error("test notification missing");
    store.markNotificationDelivered("family-1", "child-1", delivered.eventId);

    const outbox = new PersistentDeliveryOutbox({
      databasePath: path,
      maxAttempts: 5,
      baseDelayMs: 100,
      maxDelayMs: 1_000,
      pollIntervalMs: 60_000,
      batchSize: 10,
    }, {
      transport,
      logger: new RecordingLogger(),
      cipher: createPlaintextTestCipher(),
    });
    await outbox.stop();

    const raw = new Database(path);
    const insert = raw.prepare(`
      INSERT INTO delivery_outbox (
        idempotency_key, delivery_kind, payload_json, attempt_count, status,
        next_attempt_at, last_error_code, last_http_status, created_at, updated_at
      ) VALUES (?, 'observation', '{}', 1, ?, ?, 'synthetic', NULL, ?, ?)
    `);
    insert.run("expired-dead", "dead_letter", "2026-09-02T00:00:00.000Z", "2026-09-02T00:00:00.000Z", "2026-09-02T00:00:00.000Z");
    insert.run("boundary-dead", "dead_letter", "2026-09-03T00:00:00.000Z", "2026-09-03T00:00:00.000Z", "2026-09-03T00:00:00.000Z");
    insert.run("expired-pending", "pending", "2026-09-02T00:00:00.000Z", "2026-09-02T00:00:00.000Z", "2026-09-02T00:00:00.000Z");
    raw.close();

    const logger = new RecordingLogger();
    const retention = new DataRetentionManager({
      databasePath: path,
      conversationDays: 7,
      deadLetterDays: 7,
      sweepIntervalMs: 60_000,
    }, {
      logger,
      // 09:00 JST is the same instant as 00:00 UTC. The cutoff must be based
      // on elapsed time, not the host's local calendar or timezone.
      now: () => Date.parse("2026-09-10T09:00:00.000+09:00"),
    });
    const result = retention.sweep();
    expect(result).toEqual({
      deletedConversations: 2,
      deletedDeadLetters: 1,
      protectedPending: 2,
    });
    retention.stop();

    expect(store.findByCallId("expired-call", "family-1", "senior-1"))
      .toBeUndefined();
    expect(store.findByCallId("delivered-call", "family-1", "senior-1"))
      .toBeUndefined();
    expect(store.findByCallId("boundary-call", "family-1", "senior-1"))
      .toBeDefined();
    expect(store.findByCallId("protected-call", "family-1", "senior-1"))
      .toBeDefined();

    const verify = new Database(path, { readonly: true });
    const outboxKeys = (verify.prepare(
      "SELECT idempotency_key FROM delivery_outbox ORDER BY idempotency_key",
    ).all() as Array<{ idempotency_key: string }>).map((row) => row.idempotency_key);
    verify.close();
    expect(outboxKeys).toEqual(["boundary-dead", "expired-pending"]);
    expect(JSON.stringify(logger.entries)).not.toContain("expired transcript");
    expect(JSON.stringify(logger.entries)).not.toContain("expired-dead");
    store.close();
  });

  it("runs on startup, logs deletion counts only, and stops idempotently", () => {
    const path = databasePath();
    const logger = new RecordingLogger();
    const first = new DataRetentionManager({
      databasePath: path,
      conversationDays: 30,
      deadLetterDays: 30,
      sweepIntervalMs: 60_000,
    }, { logger });
    first.start();
    expect(logger.entries).toEqual([{
      event: "retention_sweep_completed",
      fields: {
        deletedConversationCount: 0,
        deletedDeadLetterCount: 0,
        protectedPendingCount: 0,
      },
    }]);
    first.stop();
    first.stop();

    const restarted = new DataRetentionManager({
      databasePath: path,
      conversationDays: 30,
      deadLetterDays: 30,
      sweepIntervalMs: 60_000,
    }, { logger });
    restarted.start();
    expect(logger.entries).toHaveLength(2);
    restarted.stop();
  });
});

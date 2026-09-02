import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";

import { describe, expect, it, vi } from "vitest";

import {
  HandoffHttpTransport,
  PersistentDeliveryOutbox,
  type DeliveryAttemptResult,
  type DeliveryOutboxConfig,
  type DeliveryTransport,
  type OutboundDelivery,
} from "../../apps/voice-gateway/src/observability/delivery-outbox.js";
import type {
  SafeLogEvent,
  SafeLogFields,
  SafeLogger,
} from "../../apps/voice-gateway/src/observability/safe-logger.js";
import { createPlaintextTestCipher } from "../helpers/test-cipher.js";

const delivery: OutboundDelivery = {
  kind: "observation",
  idempotencyKey: "observation:call-1:meal",
  payload: {
    event_id: "call-1:meal",
    family_id: "family-secret-value",
    summary: "restricted observation summary",
  },
};

class RecordingLogger implements SafeLogger {
  readonly entries: { event: SafeLogEvent; fields: SafeLogFields }[] = [];

  info(event: SafeLogEvent, fields: SafeLogFields = {}): void {
    this.entries.push({ event, fields });
  }

  error(event: SafeLogEvent, fields: SafeLogFields = {}): void {
    this.entries.push({ event, fields });
  }
}

class SequenceTransport implements DeliveryTransport {
  readonly deliveries: OutboundDelivery[] = [];
  readonly #results: DeliveryAttemptResult[];

  constructor(results: DeliveryAttemptResult[]) {
    this.#results = results;
  }

  async send(outbound: OutboundDelivery): Promise<DeliveryAttemptResult> {
    this.deliveries.push(outbound);
    return this.#results.shift() ?? { ok: true };
  }
}

function config(databasePath: string, overrides: Partial<DeliveryOutboxConfig> = {}): DeliveryOutboxConfig {
  return {
    databasePath,
    maxAttempts: 5,
    baseDelayMs: 1_000,
    maxDelayMs: 60_000,
    pollIntervalMs: 60_000,
    batchSize: 10,
    ...overrides,
  };
}

function databasePath(): string {
  return join(mkdtempSync(join(tmpdir(), "mimoria-delivery-outbox-")), "test.db");
}

describe("HandoffHttpTransport", () => {
  it("uses the stable idempotency key and never exposes an upstream body", async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const restrictedResponse = "restricted upstream response";
    const transport = new HandoffHttpTransport({
      apiUrl: "https://family.example.test/api/internal/observations",
      ingestKey: "secret-ingest-key-never-log-this-value",
    }, {
      fetchImpl: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        requests.push({ url: String(url), ...(init ? { init } : {}) });
        return new Response(restrictedResponse, { status: 503 });
      }),
    });

    const result = await transport.send(delivery);

    expect(result).toEqual({
      ok: false,
      code: "observation_http_error",
      httpStatus: 503,
      retryable: true,
    });
    expect(new Headers(requests[0]?.init?.headers).get("idempotency-key"))
      .toBe(delivery.idempotencyKey);
    expect(JSON.stringify(result)).not.toContain(restrictedResponse);
  });

  it("routes call results to their endpoint and classifies non-retryable 4xx", async () => {
    const urls: string[] = [];
    const transport = new HandoffHttpTransport({
      apiUrl: "https://family.example.test/api/internal/observations",
      ingestKey: "x".repeat(32),
    }, {
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        urls.push(String(url));
        return new Response(null, { status: 400 });
      }),
    });

    const result = await transport.send({
      kind: "call_result",
      idempotencyKey: "call-result:call-1",
      payload: { conversation_id: "call-1" },
    });

    expect(new URL(urls[0] ?? "").pathname).toBe("/api/internal/call-results");
    expect(result).toEqual({
      ok: false,
      code: "call_result_http_error",
      httpStatus: 400,
      retryable: false,
    });
  });

  it("routes every asynchronous MIMORIA write through the authenticated transport", async () => {
    const requests: { url: string; idempotencyKey: string | null }[] = [];
    const transport = new HandoffHttpTransport({
      apiUrl: "https://family.example.test/api/internal/observations",
      ingestKey: "x".repeat(32),
    }, {
      fetchImpl: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        requests.push({
          url: String(url),
          idempotencyKey: new Headers(init?.headers).get("idempotency-key"),
        });
        return new Response(null, { status: 201 });
      }),
    });

    await transport.send({
      kind: "family_context_interactions",
      idempotencyKey: "family-context-interactions:call-1",
      payload: { conversation_id: "call-1" },
    });
    await transport.send({
      kind: "senior_engagement_metrics",
      idempotencyKey: "senior-engagement-metrics:call-1",
      payload: { conversation_id: "call-1" },
    });

    expect(requests).toEqual([
      {
        url: "https://family.example.test/api/internal/family-context-interactions",
        idempotencyKey: "family-context-interactions:call-1",
      },
      {
        url: "https://family.example.test/api/internal/senior-engagement-metrics",
        idempotencyKey: "senior-engagement-metrics:call-1",
      },
    ]);
  });
});

describe("PersistentDeliveryOutbox", () => {
  it("migrates the v4 kind constraint without losing pending deliveries", async () => {
    const path = databasePath();
    const legacy = new Database(path);
    legacy.exec(`
      CREATE TABLE delivery_outbox (
        idempotency_key TEXT PRIMARY KEY,
        delivery_kind TEXT NOT NULL CHECK(delivery_kind IN ('observation','call_result')),
        payload_json TEXT NOT NULL,
        attempt_count INTEGER NOT NULL,
        status TEXT NOT NULL,
        next_attempt_at TEXT NOT NULL,
        last_error_code TEXT NOT NULL,
        last_http_status INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO delivery_outbox VALUES (
        'observation:legacy', 'observation', '{}', 1, 'pending',
        '2099-01-01T00:00:00.000Z', 'observation_request_failed', NULL,
        '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z'
      );
    `);
    legacy.close();
    const outbox = new PersistentDeliveryOutbox(config(path), {
      transport: new SequenceTransport([{
        ok: false,
        code: "senior_engagement_metrics_request_failed",
        retryable: true,
      }]),
      logger: new RecordingLogger(),
      cipher: createPlaintextTestCipher(),
    });

    await outbox.deliver({
      kind: "senior_engagement_metrics",
      idempotencyKey: "senior-engagement-metrics:new",
      payload: { conversation_id: "new" },
    });
    expect(outbox.stats()).toEqual({ pending: 2, deadLetter: 0 });
    await outbox.stop();

    const migrated = new Database(path, { readonly: true });
    const indexes = migrated.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'delivery_outbox'",
    ).all() as Array<{ name: string }>;
    expect(indexes.map(({ name }) => name)).toContain("idx_delivery_outbox_retention");
    const versions = migrated.prepare(
      "SELECT version FROM schema_migrations ORDER BY version",
    ).all() as Array<{ version: number }>;
    expect(versions.map(({ version }) => version)).toEqual([4, 6, 7]);
    migrated.close();
  });

  it("persists a failed delivery and retries it after process restart", async () => {
    const path = databasePath();
    let now = Date.parse("2026-09-02T00:00:00.000Z");
    const firstTransport = new SequenceTransport([{
      ok: false,
      code: "observation_request_failed",
      retryable: true,
    }]);
    const first = new PersistentDeliveryOutbox(config(path), {
      transport: firstTransport,
      logger: new RecordingLogger(),
      cipher: createPlaintextTestCipher(),
      now: () => now,
      random: () => 1,
    });

    await expect(first.deliver(delivery)).resolves.toBe("queued");
    expect(first.stats()).toEqual({ pending: 1, deadLetter: 0 });
    await first.stop();

    now += 1_000;
    const retryTransport = new SequenceTransport([{ ok: true }]);
    const restarted = new PersistentDeliveryOutbox(config(path), {
      transport: retryTransport,
      logger: new RecordingLogger(),
      cipher: createPlaintextTestCipher(),
      now: () => now,
      random: () => 1,
    });
    restarted.start();

    await vi.waitFor(() => {
      expect(restarted.stats()).toEqual({ pending: 0, deadLetter: 0 });
    });
    expect(retryTransport.deliveries).toEqual([delivery]);
    await restarted.stop();
  });

  it("uses exponential backoff with jitter and one row per idempotency key", async () => {
    const path = databasePath();
    let now = Date.parse("2026-09-02T00:00:00.000Z");
    const transport = new SequenceTransport([
      { ok: false, code: "observation_request_failed", retryable: true },
      { ok: false, code: "observation_request_failed", retryable: true },
      { ok: true },
    ]);
    const outbox = new PersistentDeliveryOutbox(config(path), {
      transport,
      logger: new RecordingLogger(),
      cipher: createPlaintextTestCipher(),
      now: () => now,
      random: () => 0,
    });

    await outbox.deliver(delivery);
    await expect(outbox.deliver(delivery)).resolves.toBe("queued");
    expect(outbox.stats().pending).toBe(1);
    expect(transport.deliveries).toHaveLength(1);
    now += 499;
    await outbox.flushDue();
    expect(transport.deliveries).toHaveLength(1);
    now += 1;
    await outbox.flushDue();
    expect(transport.deliveries).toHaveLength(2);
    expect(outbox.stats().pending).toBe(1);
    now += 999;
    await outbox.flushDue();
    expect(transport.deliveries).toHaveLength(2);
    now += 1;
    await outbox.flushDue();
    expect(transport.deliveries).toHaveLength(3);
    expect(outbox.stats()).toEqual({ pending: 0, deadLetter: 0 });
    await outbox.stop();
  });

  it("commits the pending row before the initial network request", async () => {
    const path = databasePath();
    let now = Date.parse("2026-09-02T00:00:00.000Z");
    let releaseInitial: (() => void) | undefined;
    const initialWait = new Promise<void>((resolve) => {
      releaseInitial = resolve;
    });
    let initialCalls = 0;
    const firstTransport: DeliveryTransport = {
      async send(): Promise<DeliveryAttemptResult> {
        initialCalls += 1;
        await initialWait;
        return { ok: true };
      },
    };
    const first = new PersistentDeliveryOutbox(config(path), {
      transport: firstTransport,
      logger: new RecordingLogger(),
      cipher: createPlaintextTestCipher(),
      now: () => now,
      random: () => 1,
    });

    const inFlight = first.deliver(delivery);
    await vi.waitFor(() => expect(initialCalls).toBe(1));
    expect(first.stats()).toEqual({ pending: 1, deadLetter: 0 });

    now += 10_000;
    const restartedTransport = new SequenceTransport([{ ok: true }]);
    const restarted = new PersistentDeliveryOutbox(config(path), {
      transport: restartedTransport,
      logger: new RecordingLogger(),
      cipher: createPlaintextTestCipher(),
      now: () => now,
      random: () => 1,
    });
    await restarted.flushDue();
    expect(restartedTransport.deliveries).toEqual([delivery]);
    expect(restarted.stats()).toEqual({ pending: 0, deadLetter: 0 });

    releaseInitial?.();
    await inFlight;
    await restarted.stop();
    await first.stop();
  });

  it("keeps permanent failures and exhausted retries as dead letters", async () => {
    const permanentTransport = new SequenceTransport([{
      ok: false,
      code: "call_result_http_error",
      httpStatus: 401,
      retryable: false,
    }]);
    const permanent = new PersistentDeliveryOutbox(config(databasePath()), {
      transport: permanentTransport,
      logger: new RecordingLogger(),
      cipher: createPlaintextTestCipher(),
    });
    const callResult: OutboundDelivery = {
      kind: "call_result",
      idempotencyKey: "call-result:call-1",
      payload: { conversation_id: "call-1" },
    };
    await expect(permanent.deliver(callResult)).resolves.toBe("dead_letter");
    expect(permanent.stats()).toEqual({ pending: 0, deadLetter: 1 });
    await permanent.stop();

    let now = Date.parse("2026-09-02T00:00:00.000Z");
    const retryTransport = new SequenceTransport([
      { ok: false, code: "observation_request_failed", retryable: true },
      { ok: false, code: "observation_request_failed", retryable: true },
    ]);
    const exhausted = new PersistentDeliveryOutbox(config(databasePath(), {
      maxAttempts: 2,
      baseDelayMs: 100,
    }), {
      transport: retryTransport,
      logger: new RecordingLogger(),
      cipher: createPlaintextTestCipher(),
      now: () => now,
      random: () => 1,
    });
    await exhausted.deliver(delivery);
    now += 100;
    await exhausted.flushDue();
    expect(exhausted.stats()).toEqual({ pending: 0, deadLetter: 1 });
    await exhausted.stop();
  });

  it("logs metadata only and waits for an in-flight retry before closing", async () => {
    let now = Date.parse("2026-09-02T00:00:00.000Z");
    let releaseRetry: (() => void) | undefined;
    const retryWait = new Promise<void>((resolve) => {
      releaseRetry = resolve;
    });
    let calls = 0;
    const transport: DeliveryTransport = {
      async send(): Promise<DeliveryAttemptResult> {
        calls += 1;
        if (calls === 1) {
          return { ok: false, code: "observation_request_failed", retryable: true };
        }
        await retryWait;
        return { ok: true };
      },
    };
    const logger = new RecordingLogger();
    const outbox = new PersistentDeliveryOutbox(config(databasePath(), {
      baseDelayMs: 100,
    }), {
      transport,
      logger,
      cipher: createPlaintextTestCipher(),
      now: () => now,
      random: () => 1,
    });
    await outbox.deliver(delivery);
    now += 100;
    const flush = outbox.flushDue();
    await vi.waitFor(() => expect(calls).toBe(2));

    let stopped = false;
    const stop = outbox.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    releaseRetry?.();
    await Promise.all([flush, stop]);
    expect(stopped).toBe(true);

    const logged = JSON.stringify(logger.entries);
    expect(logged).not.toContain("secret-ingest-key");
    expect(logged).not.toContain("family-secret-value");
    expect(logged).not.toContain("restricted observation summary");
    expect(logged).not.toContain(delivery.idempotencyKey);
  });
});

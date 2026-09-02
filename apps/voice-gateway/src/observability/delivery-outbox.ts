import Database from "better-sqlite3";

import type { SafeLogger } from "./safe-logger.js";

const REQUEST_TIMEOUT_MS = 5_000;

export type DeliveryKind = "observation" | "call_result";

export type DeliveryErrorCode =
  | "observation_request_failed"
  | "observation_http_error"
  | "call_result_request_failed"
  | "call_result_http_error"
  | "outbox_payload_invalid";

export type OutboundDelivery = {
  kind: DeliveryKind;
  idempotencyKey: string;
  payload: Record<string, unknown>;
};

export type DeliveryAttemptResult =
  | { ok: true }
  | {
      ok: false;
      code: DeliveryErrorCode;
      retryable: boolean;
      httpStatus?: number;
    };

export interface DeliveryTransport {
  send(delivery: OutboundDelivery): Promise<DeliveryAttemptResult>;
}

export interface ReliableDeliveryPort {
  deliver(delivery: OutboundDelivery): Promise<"delivered" | "queued" | "dead_letter">;
}

export class HandoffHttpTransport implements DeliveryTransport {
  readonly #observationUrl: string;
  readonly #callResultUrl: string;
  readonly #ingestKey: string;
  readonly #fetch: typeof fetch;

  constructor(
    config: { apiUrl: string; ingestKey: string },
    options: { fetchImpl?: typeof fetch } = {},
  ) {
    this.#observationUrl = config.apiUrl;
    const callResultUrl = new URL(config.apiUrl);
    callResultUrl.pathname = "/api/internal/call-results";
    this.#callResultUrl = callResultUrl.toString();
    this.#ingestKey = config.ingestKey;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async send(delivery: OutboundDelivery): Promise<DeliveryAttemptResult> {
    const requestErrorCode = delivery.kind === "observation"
      ? "observation_request_failed"
      : "call_result_request_failed";
    const httpErrorCode = delivery.kind === "observation"
      ? "observation_http_error"
      : "call_result_http_error";
    const url = delivery.kind === "observation"
      ? this.#observationUrl
      : this.#callResultUrl;

    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${this.#ingestKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": delivery.idempotencyKey,
        },
        body: JSON.stringify(delivery.payload),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, code: requestErrorCode, retryable: true };
    }

    if (response.ok) return { ok: true };
    return {
      ok: false,
      code: httpErrorCode,
      httpStatus: response.status,
      retryable: isRetryableStatus(response.status),
    };
  }
}

export type DeliveryOutboxConfig = {
  databasePath: string;
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  pollIntervalMs: number;
  batchSize: number;
};

type DeliveryRow = {
  idempotency_key: string;
  delivery_kind: DeliveryKind;
  payload_json: string;
  attempt_count: number;
  status: "pending" | "dead_letter";
  next_attempt_at: string;
};

export type DeliveryOutboxStats = {
  pending: number;
  deadLetter: number;
};

export class PersistentDeliveryOutbox implements ReliableDeliveryPort {
  readonly #database: Database.Database;
  readonly #transport: DeliveryTransport;
  readonly #logger: SafeLogger;
  readonly #config: DeliveryOutboxConfig;
  readonly #now: () => number;
  readonly #random: () => number;
  readonly #active = new Set<Promise<unknown>>();
  #timer: NodeJS.Timeout | undefined;
  #flushInFlight: Promise<void> | undefined;
  #stopping = false;
  #closed = false;

  constructor(
    config: DeliveryOutboxConfig,
    dependencies: {
      transport: DeliveryTransport;
      logger: SafeLogger;
      now?: () => number;
      random?: () => number;
    },
  ) {
    this.#config = config;
    this.#transport = dependencies.transport;
    this.#logger = dependencies.logger;
    this.#now = dependencies.now ?? Date.now;
    this.#random = dependencies.random ?? Math.random;
    this.#database = new Database(config.databasePath);
    this.#database.pragma("journal_mode = WAL");
    this.#database.pragma("foreign_keys = ON");
    this.#database.pragma("busy_timeout = 5000");
    this.#migrate();
  }

  start(): void {
    if (this.#closed) throw new Error("Delivery outbox is closed");
    if (this.#timer !== undefined) return;
    this.#stopping = false;
    void this.flushDue();
    this.#timer = setInterval(() => {
      void this.flushDue();
    }, this.#config.pollIntervalMs);
    this.#timer.unref();
  }

  async deliver(
    delivery: OutboundDelivery,
  ): Promise<"delivered" | "queued" | "dead_letter"> {
    if (this.#closed || this.#stopping) {
      throw new Error("Delivery outbox is stopping");
    }
    const operation = this.#deliver(delivery);
    return this.#track(operation);
  }

  async flushDue(): Promise<void> {
    if (this.#closed || this.#stopping) return;
    if (this.#flushInFlight !== undefined) return this.#flushInFlight;

    const operation = this.#flushBatch();
    this.#flushInFlight = operation;
    this.#active.add(operation);
    try {
      await operation;
    } finally {
      this.#active.delete(operation);
      this.#flushInFlight = undefined;
    }
  }

  stats(): DeliveryOutboxStats {
    const rows = this.#database.prepare(`
      SELECT status, COUNT(*) AS count
      FROM delivery_outbox
      GROUP BY status
    `).all() as { status: "pending" | "dead_letter"; count: number }[];
    return rows.reduce<DeliveryOutboxStats>((totals, row) => {
      if (row.status === "pending") totals.pending = row.count;
      else totals.deadLetter = row.count;
      return totals;
    }, { pending: 0, deadLetter: 0 });
  }

  async stop(): Promise<void> {
    if (this.#closed) return;
    this.#stopping = true;
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    while (this.#active.size > 0) {
      await Promise.allSettled([...this.#active]);
    }
    this.#database.close();
    this.#closed = true;
  }

  async #deliver(
    delivery: OutboundDelivery,
  ): Promise<"delivered" | "queued" | "dead_letter"> {
    const result = await this.#transport.send(delivery);
    if (result.ok) {
      this.#delete(delivery.idempotencyKey);
      return "delivered";
    }
    const state = this.#recordFailure(delivery, result);
    this.#logFailure(
      state.status === "pending"
        ? "delivery_outbox_queued"
        : "delivery_outbox_dead_lettered",
      delivery.kind,
      state,
      result,
    );
    return state.status === "pending" ? "queued" : "dead_letter";
  }

  async #flushBatch(): Promise<void> {
    const rows = this.#database.prepare(`
      SELECT idempotency_key, delivery_kind, payload_json, attempt_count,
             status, next_attempt_at
      FROM delivery_outbox
      WHERE status = 'pending' AND next_attempt_at <= ?
      ORDER BY next_attempt_at, created_at, idempotency_key
      LIMIT ?
    `).all(this.#iso(this.#now()), this.#config.batchSize) as DeliveryRow[];

    for (const row of rows) {
      let delivery: OutboundDelivery;
      try {
        const parsed = JSON.parse(row.payload_json) as unknown;
        if (!isRecord(parsed)) throw new Error("invalid payload");
        delivery = {
          kind: row.delivery_kind,
          idempotencyKey: row.idempotency_key,
          payload: parsed,
        };
      } catch {
        const result: Exclude<DeliveryAttemptResult, { ok: true }> = {
          ok: false,
          code: "outbox_payload_invalid",
          retryable: false,
        };
        const state = this.#recordRetryFailure(row, result);
        this.#logFailure("delivery_outbox_dead_lettered", row.delivery_kind, state, result);
        continue;
      }

      const result = await this.#transport.send(delivery);
      if (result.ok) {
        this.#delete(row.idempotency_key);
        this.#logger.info("delivery_outbox_retry_succeeded", {
          deliveryKind: row.delivery_kind,
          attemptCount: row.attempt_count + 1,
        });
        continue;
      }

      const state = this.#recordRetryFailure(row, result);
      this.#logFailure(
        state.status === "pending"
          ? "delivery_outbox_retry_failed"
          : "delivery_outbox_dead_lettered",
        row.delivery_kind,
        state,
        result,
      );
    }
  }

  #recordFailure(
    delivery: OutboundDelivery,
    failure: Exclude<DeliveryAttemptResult, { ok: true }>,
  ): { attemptCount: number; status: "pending" | "dead_letter" } {
    const existing = this.#database.prepare(`
      SELECT attempt_count, status
      FROM delivery_outbox
      WHERE idempotency_key = ?
    `).get(delivery.idempotencyKey) as {
      attempt_count: number;
      status: "pending" | "dead_letter";
    } | undefined;
    if (existing?.status === "dead_letter") {
      return { attemptCount: existing.attempt_count, status: "dead_letter" };
    }
    const attemptCount = (existing?.attempt_count ?? 0) + 1;
    const status = this.#status(attemptCount, failure.retryable);
    const now = this.#now();
    const nextAttemptAt = this.#iso(now + this.#retryDelay(attemptCount));
    this.#database.prepare(`
      INSERT INTO delivery_outbox (
        idempotency_key, delivery_kind, payload_json, attempt_count, status,
        next_attempt_at, last_error_code, last_http_status, created_at, updated_at
      ) VALUES (
        @idempotencyKey, @kind, @payloadJson, @attemptCount, @status,
        @nextAttemptAt, @errorCode, @httpStatus, @now, @now
      )
      ON CONFLICT(idempotency_key) DO UPDATE SET
        delivery_kind = excluded.delivery_kind,
        payload_json = excluded.payload_json,
        attempt_count = excluded.attempt_count,
        status = excluded.status,
        next_attempt_at = excluded.next_attempt_at,
        last_error_code = excluded.last_error_code,
        last_http_status = excluded.last_http_status,
        updated_at = excluded.updated_at
    `).run({
      idempotencyKey: delivery.idempotencyKey,
      kind: delivery.kind,
      payloadJson: JSON.stringify(delivery.payload),
      attemptCount,
      status,
      nextAttemptAt,
      errorCode: failure.code,
      httpStatus: failure.httpStatus ?? null,
      now: this.#iso(now),
    });
    return { attemptCount, status };
  }

  #recordRetryFailure(
    row: DeliveryRow,
    failure: Exclude<DeliveryAttemptResult, { ok: true }>,
  ): { attemptCount: number; status: "pending" | "dead_letter" } {
    const attemptCount = row.attempt_count + 1;
    const status = this.#status(attemptCount, failure.retryable);
    const now = this.#now();
    this.#database.prepare(`
      UPDATE delivery_outbox
      SET attempt_count = ?, status = ?, next_attempt_at = ?,
          last_error_code = ?, last_http_status = ?, updated_at = ?
      WHERE idempotency_key = ? AND status = 'pending'
    `).run(
      attemptCount,
      status,
      this.#iso(now + this.#retryDelay(attemptCount)),
      failure.code,
      failure.httpStatus ?? null,
      this.#iso(now),
      row.idempotency_key,
    );
    return { attemptCount, status };
  }

  #status(
    attemptCount: number,
    retryable: boolean,
  ): "pending" | "dead_letter" {
    return retryable && attemptCount < this.#config.maxAttempts
      ? "pending"
      : "dead_letter";
  }

  #retryDelay(attemptCount: number): number {
    const exponent = Math.min(attemptCount - 1, 30);
    const cap = Math.min(
      this.#config.baseDelayMs * (2 ** exponent),
      this.#config.maxDelayMs,
    );
    return Math.floor(cap / 2 + this.#random() * cap / 2);
  }

  #delete(idempotencyKey: string): void {
    this.#database.prepare(
      "DELETE FROM delivery_outbox WHERE idempotency_key = ?",
    ).run(idempotencyKey);
  }

  #logFailure(
    event:
      | "delivery_outbox_queued"
      | "delivery_outbox_retry_failed"
      | "delivery_outbox_dead_lettered",
    kind: DeliveryKind,
    state: { attemptCount: number; status: "pending" | "dead_letter" },
    failure: Exclude<DeliveryAttemptResult, { ok: true }>,
  ): void {
    const fields = {
      deliveryKind: kind,
      attemptCount: state.attemptCount,
      deliveryErrorCode: failure.code,
      ...(failure.httpStatus === undefined
        ? {}
        : { handoffHttpStatus: failure.httpStatus }),
    };
    if (event === "delivery_outbox_queued") this.#logger.info(event, fields);
    else this.#logger.error(event, fields);
  }

  async #track<T>(operation: Promise<T>): Promise<T> {
    this.#active.add(operation);
    try {
      return await operation;
    } finally {
      this.#active.delete(operation);
    }
  }

  #iso(timestamp: number): string {
    return new Date(timestamp).toISOString();
  }

  #migrate(): void {
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS delivery_outbox (
        idempotency_key TEXT PRIMARY KEY,
        delivery_kind TEXT NOT NULL CHECK(delivery_kind IN ('observation','call_result')),
        payload_json TEXT NOT NULL,
        attempt_count INTEGER NOT NULL CHECK(attempt_count >= 1),
        status TEXT NOT NULL CHECK(status IN ('pending','dead_letter')),
        next_attempt_at TEXT NOT NULL,
        last_error_code TEXT NOT NULL,
        last_http_status INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_delivery_outbox_due
        ON delivery_outbox(status, next_attempt_at);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at)
        VALUES (4, CURRENT_TIMESTAMP);
    `);
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

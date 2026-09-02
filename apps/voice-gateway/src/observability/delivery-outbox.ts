import Database from "better-sqlite3";

import type { SensitiveDataCipher } from "../security/sensitive-data-cipher.js";
import type { SafeLogger } from "./safe-logger.js";

const REQUEST_TIMEOUT_MS = 5_000;
const INITIAL_DELIVERY_LEASE_MS = REQUEST_TIMEOUT_MS + 5_000;

export type DeliveryKind =
  | "observation"
  | "call_result"
  | "family_context_interactions"
  | "senior_engagement_metrics";

export type DeliveryErrorCode =
  | "observation_request_failed"
  | "observation_http_error"
  | "call_result_request_failed"
  | "call_result_http_error"
  | "family_context_interactions_request_failed"
  | "family_context_interactions_http_error"
  | "senior_engagement_metrics_request_failed"
  | "senior_engagement_metrics_http_error"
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
  readonly #familyContextInteractionsUrl: string;
  readonly #seniorEngagementMetricsUrl: string;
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
    const familyContextInteractionsUrl = new URL(config.apiUrl);
    familyContextInteractionsUrl.pathname = "/api/internal/family-context-interactions";
    this.#familyContextInteractionsUrl = familyContextInteractionsUrl.toString();
    const seniorEngagementMetricsUrl = new URL(config.apiUrl);
    seniorEngagementMetricsUrl.pathname = "/api/internal/senior-engagement-metrics";
    this.#seniorEngagementMetricsUrl = seniorEngagementMetricsUrl.toString();
    this.#ingestKey = config.ingestKey;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async send(delivery: OutboundDelivery): Promise<DeliveryAttemptResult> {
    const requestErrorCode = deliveryErrorCode(delivery.kind, "request");
    const httpErrorCode = deliveryErrorCode(delivery.kind, "http");
    const url = this.#url(delivery.kind);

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

  #url(kind: DeliveryKind): string {
    switch (kind) {
      case "observation": return this.#observationUrl;
      case "call_result": return this.#callResultUrl;
      case "family_context_interactions": return this.#familyContextInteractionsUrl;
      case "senior_engagement_metrics": return this.#seniorEngagementMetricsUrl;
    }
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
  readonly #cipher: SensitiveDataCipher;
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
      cipher: SensitiveDataCipher;
      now?: () => number;
      random?: () => number;
    },
  ) {
    this.#config = config;
    this.#transport = dependencies.transport;
    this.#logger = dependencies.logger;
    this.#cipher = dependencies.cipher;
    this.#now = dependencies.now ?? Date.now;
    this.#random = dependencies.random ?? Math.random;
    this.#database = new Database(config.databasePath);
    this.#database.pragma("journal_mode = WAL");
    this.#database.pragma("foreign_keys = ON");
    this.#database.pragma("busy_timeout = 5000");
    this.#migrate();
    try {
      this.#assertReadableSensitiveData();
    } catch (error) {
      this.#database.close();
      throw error;
    }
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
    const staged = this.#stage(delivery);
    if (!staged.inserted) {
      return staged.row.status === "pending" ? "queued" : "dead_letter";
    }

    const result = await this.#attempt(delivery);
    if (result.ok) {
      this.#delete(delivery.idempotencyKey);
      return "delivered";
    }
    const state = this.#recordRetryFailure(staged.row, result);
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
        const parsed = JSON.parse(this.#cipher.reveal(
          row.payload_json,
          this.#payloadContext(row.idempotency_key),
        )) as unknown;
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

      const result = await this.#attempt(delivery);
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

  #stage(delivery: OutboundDelivery): { inserted: boolean; row: DeliveryRow } {
    const now = this.#now();
    return this.#database.transaction(() => {
      const inserted = this.#database.prepare(`
        INSERT INTO delivery_outbox (
          idempotency_key, delivery_kind, payload_json, attempt_count, status,
          next_attempt_at, last_error_code, last_http_status, created_at, updated_at
        ) VALUES (
          @idempotencyKey, @kind, @payloadJson, 0, 'pending',
          @nextAttemptAt, 'not_attempted', NULL, @now, @now
        )
        ON CONFLICT(idempotency_key) DO NOTHING
      `).run({
        idempotencyKey: delivery.idempotencyKey,
        kind: delivery.kind,
        payloadJson: this.#cipher.protect(
          JSON.stringify(delivery.payload),
          this.#payloadContext(delivery.idempotencyKey),
        ),
        nextAttemptAt: this.#iso(now + INITIAL_DELIVERY_LEASE_MS),
        now: this.#iso(now),
      }).changes === 1;

      const row = this.#database.prepare(`
        SELECT idempotency_key, delivery_kind, payload_json, attempt_count,
               status, next_attempt_at
        FROM delivery_outbox
        WHERE idempotency_key = ?
      `).get(delivery.idempotencyKey) as DeliveryRow | undefined;
      if (!row) throw new Error("Failed to stage delivery");
      return { inserted, row };
    })();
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

  countUnprotectedPayloads(): number {
    const rows = this.#database.prepare(
      "SELECT payload_json FROM delivery_outbox",
    ).all() as { payload_json: string }[];
    return rows.filter((row) => !this.#cipher.isProtected(row.payload_json)).length;
  }

  reencryptSensitiveData(): number {
    if (!this.#cipher.encryptionEnabled) {
      throw new Error("Outbox encryption is not enabled");
    }
    const rows = this.#database.prepare(
      "SELECT idempotency_key, payload_json FROM delivery_outbox",
    ).all() as Array<{ idempotency_key: string; payload_json: string }>;
    let count = 0;
    this.#database.transaction(() => {
      for (const row of rows) {
        if (this.#cipher.isProtected(row.payload_json)) continue;
        const context = this.#payloadContext(row.idempotency_key);
        const plaintext = this.#cipher.reveal(row.payload_json, context);
        this.#database.prepare(
          "UPDATE delivery_outbox SET payload_json = ? WHERE idempotency_key = ?",
        ).run(this.#cipher.protect(plaintext, context), row.idempotency_key);
        count += 1;
      }
    })();
    return count;
  }

  #payloadContext(idempotencyKey: string): string {
    return `delivery_outbox.payload_json:${idempotencyKey}`;
  }

  #assertReadableSensitiveData(): void {
    const rows = this.#database.prepare(
      "SELECT idempotency_key, payload_json FROM delivery_outbox",
    ).all() as Array<{ idempotency_key: string; payload_json: string }>;
    for (const row of rows) {
      if (this.#cipher.isProtected(row.payload_json)) {
        this.#cipher.reveal(
          row.payload_json,
          this.#payloadContext(row.idempotency_key),
        );
      } else if (!this.#cipher.acceptsLegacyPlaintext) {
        throw new Error("Outbox contains unprotected sensitive data");
      }
    }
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

  async #attempt(delivery: OutboundDelivery): Promise<DeliveryAttemptResult> {
    try {
      return await this.#transport.send(delivery);
    } catch {
      return {
        ok: false,
        code: deliveryErrorCode(delivery.kind, "request"),
        retryable: true,
      };
    }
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
        delivery_kind TEXT NOT NULL CHECK(delivery_kind IN (
          'observation','call_result','family_context_interactions','senior_engagement_metrics'
        )),
        payload_json TEXT NOT NULL,
        attempt_count INTEGER NOT NULL CHECK(attempt_count >= 0),
        status TEXT NOT NULL CHECK(status IN ('pending','dead_letter')),
        next_attempt_at TEXT NOT NULL,
        last_error_code TEXT NOT NULL,
        last_http_status INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_delivery_outbox_due
        ON delivery_outbox(status, next_attempt_at);
      CREATE INDEX IF NOT EXISTS idx_delivery_outbox_retention
        ON delivery_outbox(status, julianday(updated_at));
      INSERT OR IGNORE INTO schema_migrations(version, applied_at)
        VALUES (4, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at)
        VALUES (6, CURRENT_TIMESTAMP);
    `);

    const table = this.#database.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'delivery_outbox'",
    ).get() as { sql?: string } | undefined;
    if (!table?.sql?.includes("family_context_interactions")) {
      this.#database.transaction(() => {
        this.#database.exec(`
          ALTER TABLE delivery_outbox RENAME TO delivery_outbox_v4;
          CREATE TABLE delivery_outbox (
            idempotency_key TEXT PRIMARY KEY,
            delivery_kind TEXT NOT NULL CHECK(delivery_kind IN (
              'observation','call_result','family_context_interactions','senior_engagement_metrics'
            )),
            payload_json TEXT NOT NULL,
            attempt_count INTEGER NOT NULL CHECK(attempt_count >= 0),
            status TEXT NOT NULL CHECK(status IN ('pending','dead_letter')),
            next_attempt_at TEXT NOT NULL,
            last_error_code TEXT NOT NULL,
            last_http_status INTEGER,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO delivery_outbox
          SELECT * FROM delivery_outbox_v4;
          DROP TABLE delivery_outbox_v4;
          CREATE INDEX idx_delivery_outbox_due
            ON delivery_outbox(status, next_attempt_at);
        `);
      })();
    }
    this.#database.prepare(
      "INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (5, CURRENT_TIMESTAMP)",
    ).run();
    this.#database.exec(`
      CREATE INDEX IF NOT EXISTS idx_delivery_outbox_retention
        ON delivery_outbox(status, julianday(updated_at));
    `);
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deliveryErrorCode(
  kind: DeliveryKind,
  failure: "request" | "http",
): DeliveryErrorCode {
  return `${kind}_${failure}_failed`.replace("_http_failed", "_http_error") as DeliveryErrorCode;
}

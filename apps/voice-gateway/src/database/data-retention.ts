import Database from "better-sqlite3";

import type { SafeLogger } from "../observability/safe-logger.js";

const DAY_MS = 86_400_000;

export type DataRetentionConfig = {
  databasePath: string;
  conversationDays: number;
  deadLetterDays: number;
  sweepIntervalMs: number;
};

export type DataRetentionResult = {
  deletedConversations: number;
  deletedDeadLetters: number;
  protectedPending: number;
};

export class DataRetentionManager {
  readonly #database: Database.Database;
  readonly #config: DataRetentionConfig;
  readonly #logger: SafeLogger;
  readonly #now: () => number;
  #timer: NodeJS.Timeout | undefined;
  #closed = false;

  constructor(
    config: DataRetentionConfig,
    dependencies: { logger: SafeLogger; now?: () => number },
  ) {
    this.#validate(config);
    this.#config = config;
    this.#logger = dependencies.logger;
    this.#now = dependencies.now ?? Date.now;
    this.#database = new Database(config.databasePath);
    this.#database.pragma("journal_mode = WAL");
    this.#database.pragma("foreign_keys = ON");
    this.#database.pragma("busy_timeout = 5000");
  }

  start(): void {
    if (this.#closed) throw new Error("Data retention manager is closed");
    if (this.#timer !== undefined) return;
    this.#runScheduledSweep();
    this.#timer = setInterval(() => {
      this.#runScheduledSweep();
    }, this.#config.sweepIntervalMs);
    this.#timer.unref();
  }

  sweep(): DataRetentionResult {
    if (this.#closed) throw new Error("Data retention manager is closed");
    const now = this.#now();
    const conversationCutoff = new Date(
      now - this.#config.conversationDays * DAY_MS,
    ).toISOString();
    const deadLetterCutoff = new Date(
      now - this.#config.deadLetterDays * DAY_MS,
    ).toISOString();
    let deletedConversations = 0;
    let deletedDeadLetters = 0;
    let protectedPending = 0;

    this.#database.transaction(() => {
      if (this.#tableExists("conversations")) {
        if (this.#tableExists("family_notifications")) {
          protectedPending += (this.#database.prepare(`
            SELECT COUNT(*) AS count
            FROM conversations conversation
            WHERE julianday(conversation.analyzed_at) < julianday(?)
              AND EXISTS (
                SELECT 1
                FROM family_notifications notification
                WHERE notification.conversation_id = conversation.id
                  AND notification.status = 'pending'
              )
          `).get(conversationCutoff) as { count: number }).count;
          deletedConversations = this.#database.prepare(`
            DELETE FROM conversations
            WHERE julianday(analyzed_at) < julianday(?)
              AND NOT EXISTS (
                SELECT 1
                FROM family_notifications notification
                WHERE notification.conversation_id = conversations.id
                  AND notification.status = 'pending'
              )
          `).run(conversationCutoff).changes;
        } else {
          deletedConversations = this.#database.prepare(
            "DELETE FROM conversations WHERE julianday(analyzed_at) < julianday(?)",
          ).run(conversationCutoff).changes;
        }
      }

      if (this.#tableExists("delivery_outbox")) {
        protectedPending += (this.#database.prepare(`
          SELECT COUNT(*) AS count
          FROM delivery_outbox
          WHERE status = 'pending'
            AND julianday(updated_at) < julianday(?)
        `).get(deadLetterCutoff) as { count: number }).count;
        deletedDeadLetters = this.#database.prepare(`
          DELETE FROM delivery_outbox
          WHERE status = 'dead_letter'
            AND julianday(updated_at) < julianday(?)
        `).run(deadLetterCutoff).changes;
      }
    })();

    return { deletedConversations, deletedDeadLetters, protectedPending };
  }

  stop(): void {
    if (this.#closed) return;
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    this.#database.close();
    this.#closed = true;
  }

  #runScheduledSweep(): void {
    try {
      const result = this.sweep();
      this.#logger.info("retention_sweep_completed", {
        deletedConversationCount: result.deletedConversations,
        deletedDeadLetterCount: result.deletedDeadLetters,
        protectedPendingCount: result.protectedPending,
      });
    } catch {
      this.#logger.error("retention_sweep_failed");
    }
  }

  #tableExists(table: "conversations" | "family_notifications" | "delivery_outbox") {
    return this.#database.prepare(`
      SELECT 1
      FROM sqlite_master
      WHERE type = 'table' AND name = ?
    `).get(table) !== undefined;
  }

  #validate(config: DataRetentionConfig): void {
    if (
      !config.databasePath
      || !Number.isInteger(config.conversationDays)
      || config.conversationDays < 1
      || config.conversationDays > 365
      || !Number.isInteger(config.deadLetterDays)
      || config.deadLetterDays < 1
      || config.deadLetterDays > 365
      || !Number.isInteger(config.sweepIntervalMs)
      || config.sweepIntervalMs < 1
    ) {
      throw new Error("Invalid data retention configuration");
    }
  }
}

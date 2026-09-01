import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import type { FamilyNotificationV1 } from "../../../../packages/contracts/src/family-notification-v1.js";
import {
  type FamilyProjectionV1,
  type PostCallAnalysisV1,
  postCallAnalysisV1Schema,
} from "../../../../packages/contracts/src/post-call-analysis-v1.js";
import type { TranscriptAnalysis } from "./analysis-schema.js";
import { transcriptAnalysisSchema } from "./analysis-schema.js";
import { evaluateStructuredSafety } from "./structured-safety.js";
import {
  createFamilyProjectionFromTranscriptAnalysis,
  createFamilyProjection,
  type FamilyTopic,
} from "../family/projection-policy.js";

type AnalysisRow = { call_id: string; transcript: string; analysis_json: string; analyzed_at: string };
type NotificationRow = { event_id: string; subject_id: string; conversation_id: string; event_type: string; payload_json: string; status: string; created_at: string; delivered_at: string | null };
type AuditRow = { id: string; event_type: string; family_id: string; actor_person_id: string | null; subject_person_id: string | null; conversation_id: string | null; target_event_id: string | null; metadata_json: string; created_at: string };
export type StoredAnalysis = { callId: string; transcript: string; analysis: TranscriptAnalysis; analyzedAt: string };
export type FamilyNotification = FamilyNotificationV1;
export type FamilyRole = "senior" | "child";
export type InboundIdentity = { familyId: string; subjectId: string };
export type AnalysisJob = {
  callId: string; familyId: string; subjectId: string; transcript: string;
  attemptCount: number; maxAttempts: number;
};
export type AuditEvent = {
  id: string;
  eventType: string;
  familyId: string;
  actorPersonId: string | null;
  subjectPersonId: string | null;
  conversationId: string | null;
  targetEventId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export class AnalysisStore {
  readonly #database: Database.Database;
  constructor(path: string) {
    this.#database = new Database(path);
    this.#database.pragma("journal_mode = WAL");
    this.#database.pragma("foreign_keys = ON");
    this.#migrate();
  }

  #migrate(): void {
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS families (
        id TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS persons (
        id TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS family_members (
        family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
        person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('senior','child')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(family_id, person_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_one_senior_per_family
        ON family_members(family_id) WHERE role='senior';
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, subject_id TEXT, status TEXT NOT NULL, analyzed_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_conversations_subject_time ON conversations(subject_id, analyzed_at DESC);
      CREATE TABLE IF NOT EXISTS conversation_owners (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        family_id TEXT NOT NULL REFERENCES families(id),
        subject_person_id TEXT NOT NULL REFERENCES persons(id),
        FOREIGN KEY(family_id, subject_person_id)
          REFERENCES family_members(family_id, person_id)
      );
      CREATE INDEX IF NOT EXISTS idx_conversation_owners_subject
        ON conversation_owners(family_id, subject_person_id);
      CREATE TABLE IF NOT EXISTS transcripts (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS conversation_analyses (
        call_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        transcript TEXT NOT NULL, analysis_json TEXT NOT NULL, analyzed_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_conversation_analyses_analyzed_at ON conversation_analyses(analyzed_at);
      CREATE TABLE IF NOT EXISTS daily_states (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        state_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS baselines (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        baseline_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        subject_id TEXT, category TEXT NOT NULL, summary TEXT NOT NULL, sensitivity TEXT NOT NULL,
        sharing_scope TEXT NOT NULL, approval_required INTEGER NOT NULL, evidence_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_memories_subject_time ON memories(subject_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS family_notifications (
        event_id TEXT PRIMARY KEY, subject_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, delivered_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_family_notifications_pending ON family_notifications(status, created_at);
      CREATE TABLE IF NOT EXISTS family_projections (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        family_id TEXT NOT NULL REFERENCES families(id),
        subject_person_id TEXT NOT NULL REFERENCES persons(id),
        schema_version TEXT NOT NULL,
        projection_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS structured_analyses (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        schema_version TEXT NOT NULL,
        analysis_json TEXT NOT NULL,
        analyzed_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS family_topic_consents (
        family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
        subject_person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
        topic TEXT NOT NULL CHECK(topic IN ('meal','sleep','outing','mood')),
        status TEXT NOT NULL CHECK(status IN ('granted','revoked')),
        policy_version TEXT NOT NULL,
        granted_at TEXT,
        revoked_at TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(family_id, subject_person_id, topic)
      );
      CREATE TABLE IF NOT EXISTS safety_assessments (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        flags_json TEXT NOT NULL,
        requires_human_review INTEGER NOT NULL,
        rule_version TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        family_id TEXT NOT NULL REFERENCES families(id),
        actor_person_id TEXT REFERENCES persons(id),
        subject_person_id TEXT REFERENCES persons(id),
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        target_event_id TEXT,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_events_family_time
        ON audit_events(family_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS inbound_identities (
        provider TEXT NOT NULL,
        lookup_hash TEXT NOT NULL,
        family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
        subject_person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(provider, lookup_hash),
        FOREIGN KEY(family_id, subject_person_id)
          REFERENCES family_members(family_id, person_id)
      );
      CREATE INDEX IF NOT EXISTS idx_inbound_identities_subject
        ON inbound_identities(family_id, subject_person_id);
      CREATE TABLE IF NOT EXISTS analysis_jobs (
        call_id TEXT PRIMARY KEY,
        family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
        subject_person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
        transcript_text TEXT,
        status TEXT NOT NULL CHECK(status IN ('pending','processing','completed','failed')),
        attempt_count INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        next_attempt_at TEXT NOT NULL,
        lease_expires_at TEXT,
        last_error_code TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(family_id, subject_person_id)
          REFERENCES family_members(family_id, person_id)
      );
      CREATE INDEX IF NOT EXISTS idx_analysis_jobs_available
        ON analysis_jobs(status, next_attempt_at, lease_expires_at);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (1, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (2, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (3, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (4, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (5, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (6, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (7, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (8, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (9, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (10, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (11, CURRENT_TIMESTAMP);
      DELETE FROM family_notifications
        WHERE json_extract(payload_json, '$.schema_version') IS NULL
           OR json_extract(payload_json, '$.schema_version') != 'family_projection.v1';
    `);
  }

  registerFamilyMember(input: { familyId: string; personId: string; role: FamilyRole }): void {
    this.#database.transaction(() => {
      this.#database.prepare("INSERT OR IGNORE INTO families(id) VALUES (?)").run(input.familyId);
      this.#database.prepare("INSERT OR IGNORE INTO persons(id) VALUES (?)").run(input.personId);
      this.#database.prepare(`INSERT INTO family_members(family_id,person_id,role) VALUES (?,?,?)
        ON CONFLICT(family_id,person_id) DO UPDATE SET role=excluded.role`).run(input.familyId, input.personId, input.role);
    })();
  }

  registerInboundIdentity(input: { provider: "twilio"; lookupHash: string; familyId: string; subjectId: string }): void {
    if (!/^[a-f0-9]{64}$/.test(input.lookupHash)) throw new Error("invalid identity lookup hash");
    const member = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?")
      .get(input.familyId, input.subjectId) as { role: string } | undefined;
    if (member?.role !== "senior") throw new Error("inbound identity subject must be the senior member of the family");
    this.#database.transaction(() => {
      const existing = this.#database.prepare(`SELECT family_id,subject_person_id FROM inbound_identities
        WHERE provider=? AND lookup_hash=?`).get(input.provider, input.lookupHash) as { family_id: string; subject_person_id: string } | undefined;
      if (existing && (existing.family_id !== input.familyId || existing.subject_person_id !== input.subjectId)) {
        throw new Error("inbound identity is already assigned to another subject");
      }
      this.#database.prepare(`INSERT INTO inbound_identities(provider,lookup_hash,family_id,subject_person_id)
        VALUES (?,?,?,?) ON CONFLICT(provider,lookup_hash) DO UPDATE SET updated_at=CURRENT_TIMESTAMP`)
        .run(input.provider, input.lookupHash, input.familyId, input.subjectId);
      this.#recordAudit({
        eventType: "inbound_identity.registered.v1", familyId: input.familyId,
        actorPersonId: input.subjectId, subjectPersonId: input.subjectId,
        metadata: { provider: input.provider },
      });
    })();
  }

  resolveInboundIdentity(provider: "twilio", lookupHash: string): InboundIdentity | undefined {
    if (!/^[a-f0-9]{64}$/.test(lookupHash)) return undefined;
    const row = this.#database.prepare(`SELECT family_id,subject_person_id FROM inbound_identities
      WHERE provider=? AND lookup_hash=?`).get(provider, lookupHash) as { family_id: string; subject_person_id: string } | undefined;
    return row ? { familyId: row.family_id, subjectId: row.subject_person_id } : undefined;
  }

  enqueueAnalysisJob(input: { callId: string; familyId: string; subjectId: string; transcript: string; maxAttempts?: number; createdAt?: string }): void {
    const transcript = input.transcript.trim();
    if (!transcript) throw new Error("analysis job transcript must not be empty");
    const member = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?")
      .get(input.familyId, input.subjectId) as { role: string } | undefined;
    if (member?.role !== "senior") throw new Error("analysis job subject must be the senior member of the family");
    const createdAt = input.createdAt ?? new Date().toISOString();
    this.#database.prepare(`INSERT INTO analysis_jobs(call_id,family_id,subject_person_id,transcript_text,status,max_attempts,next_attempt_at,created_at,updated_at)
      VALUES (?,?,?,?,'pending',?,?,?,?) ON CONFLICT(call_id) DO NOTHING`).run(
      input.callId, input.familyId, input.subjectId, transcript,
      input.maxAttempts ?? 5, createdAt, createdAt, createdAt,
    );
  }

  claimAnalysisJob(input: { now?: string; leaseMs?: number } = {}): AnalysisJob | undefined {
    const now = input.now ?? new Date().toISOString();
    const leaseExpiresAt = new Date(Date.parse(now) + (input.leaseMs ?? 60_000)).toISOString();
    return this.#database.transaction(() => {
      const row = this.#database.prepare(`SELECT call_id,family_id,subject_person_id,transcript_text,attempt_count,max_attempts
        FROM analysis_jobs WHERE transcript_text IS NOT NULL AND attempt_count < max_attempts
          AND ((status='pending' AND next_attempt_at<=?) OR (status='processing' AND lease_expires_at<=?))
        ORDER BY next_attempt_at,created_at LIMIT 1`).get(now, now) as {
          call_id: string; family_id: string; subject_person_id: string; transcript_text: string;
          attempt_count: number; max_attempts: number;
        } | undefined;
      if (!row) return undefined;
      const changed = this.#database.prepare(`UPDATE analysis_jobs SET status='processing',attempt_count=attempt_count+1,
        lease_expires_at=?,updated_at=? WHERE call_id=? AND attempt_count=?`).run(
        leaseExpiresAt, now, row.call_id, row.attempt_count,
      ).changes;
      if (changed !== 1) return undefined;
      return {
        callId: row.call_id, familyId: row.family_id, subjectId: row.subject_person_id,
        transcript: row.transcript_text, attemptCount: row.attempt_count + 1, maxAttempts: row.max_attempts,
      };
    })();
  }

  completeAnalysisJob(callId: string, completedAt = new Date().toISOString()): void {
    this.#database.prepare(`UPDATE analysis_jobs SET status='completed',transcript_text=NULL,lease_expires_at=NULL,
      last_error_code=NULL,updated_at=? WHERE call_id=? AND status='processing'`).run(completedAt, callId);
  }

  retryAnalysisJob(job: AnalysisJob, errorCode: string, now = new Date()): void {
    const exhausted = job.attemptCount >= job.maxAttempts;
    const delayMs = Math.min(15 * 60_000, 5_000 * 2 ** Math.max(0, job.attemptCount - 1));
    const nextAttemptAt = new Date(now.getTime() + delayMs).toISOString();
    this.#database.prepare(`UPDATE analysis_jobs SET status=?,next_attempt_at=?,lease_expires_at=NULL,
      last_error_code=?,updated_at=? WHERE call_id=? AND status='processing'`).run(
      exhausted ? "failed" : "pending", nextAttemptAt, errorCode, now.toISOString(), job.callId,
    );
  }

  getAnalysisJobStatus(callId: string): { status: string; attemptCount: number; transcriptRetained: boolean; errorCode: string | null } | undefined {
    const row = this.#database.prepare(`SELECT status,attempt_count,transcript_text,last_error_code FROM analysis_jobs WHERE call_id=?`)
      .get(callId) as { status: string; attempt_count: number; transcript_text: string | null; last_error_code: string | null } | undefined;
    return row ? { status: row.status, attemptCount: row.attempt_count, transcriptRetained: row.transcript_text !== null, errorCode: row.last_error_code } : undefined;
  }

  setFamilyTopicConsent(input: { familyId: string; subjectId: string; topic: FamilyTopic; granted: boolean; policyVersion: string; occurredAt?: string }): void {
    const occurredAt = input.occurredAt ?? new Date().toISOString();
    const member = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?").get(input.familyId, input.subjectId) as { role: string } | undefined;
    if (member?.role !== "senior") throw new Error("consent subject must be the senior member of the family");
    this.#database.transaction(() => {
      this.#database.prepare(`INSERT INTO family_topic_consents(family_id,subject_person_id,topic,status,policy_version,granted_at,revoked_at,updated_at)
        VALUES (@familyId,@subjectId,@topic,@status,@policyVersion,@grantedAt,@revokedAt,@occurredAt)
        ON CONFLICT(family_id,subject_person_id,topic) DO UPDATE SET status=excluded.status,policy_version=excluded.policy_version,
          granted_at=excluded.granted_at,revoked_at=excluded.revoked_at,updated_at=excluded.updated_at`).run({
        familyId: input.familyId, subjectId: input.subjectId, topic: input.topic,
        status: input.granted ? "granted" : "revoked", policyVersion: input.policyVersion,
        grantedAt: input.granted ? occurredAt : null, revokedAt: input.granted ? null : occurredAt,
        occurredAt,
      });
      this.#recordAudit({
        eventType: input.granted ? "family_topic_consent.granted.v1" : "family_topic_consent.revoked.v1",
        familyId: input.familyId, actorPersonId: input.subjectId, subjectPersonId: input.subjectId,
        metadata: { topic: input.topic, policy_version: input.policyVersion }, createdAt: occurredAt,
      });
    })();
  }

  getApprovedFamilyTopics(familyId: string, subjectId: string): ReadonlySet<FamilyTopic> {
    const rows = this.#database.prepare(`SELECT topic FROM family_topic_consents
      WHERE family_id=? AND subject_person_id=? AND status='granted'`).all(familyId, subjectId) as Array<{ topic: FamilyTopic }>;
    return new Set(rows.map((row) => row.topic));
  }

  save(input: { callId: string; familyId: string; subjectId: string; transcript: string; analysis: TranscriptAnalysis }): void {
    const analysis = transcriptAnalysisSchema.parse(input.analysis);
    this.#database.transaction(() => {
      const subject = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?").get(input.familyId, input.subjectId) as { role: string } | undefined;
      if (subject?.role !== "senior") throw new Error("conversation subject must be the senior member of the family");
      this.#database.prepare(`INSERT INTO conversations(id,subject_id,status,analyzed_at) VALUES (@id,@subjectId,@status,@analyzedAt)
        ON CONFLICT(id) DO UPDATE SET subject_id=excluded.subject_id,status=excluded.status,analyzed_at=excluded.analyzed_at,updated_at=CURRENT_TIMESTAMP`).run({ id: input.callId, subjectId: input.subjectId, status: analysis.status, analyzedAt: analysis.analysisMetadata.analyzedAt });
      this.#database.prepare(`INSERT INTO conversation_owners(conversation_id,family_id,subject_person_id) VALUES (?,?,?)
        ON CONFLICT(conversation_id) DO UPDATE SET family_id=excluded.family_id,subject_person_id=excluded.subject_person_id`).run(input.callId, input.familyId, input.subjectId);
      this.#database.prepare(`INSERT INTO transcripts(conversation_id,content) VALUES (?,?) ON CONFLICT(conversation_id) DO UPDATE SET content=excluded.content`).run(input.callId, input.transcript);
      this.#database.prepare(`INSERT INTO conversation_analyses(call_id,transcript,analysis_json,analyzed_at) VALUES (@callId,@transcript,@json,@analyzedAt)
        ON CONFLICT(call_id) DO UPDATE SET transcript=excluded.transcript,analysis_json=excluded.analysis_json,analyzed_at=excluded.analyzed_at,updated_at=CURRENT_TIMESTAMP`).run({ callId: input.callId, transcript: input.transcript, json: JSON.stringify(analysis), analyzedAt: analysis.analysisMetadata.analyzedAt });
      this.#replaceJson("daily_states", "state_json", input.callId, analysis.dailyState);
      this.#replaceJson("baselines", "baseline_json", input.callId, { info: analysis.baselineInfo, changes: analysis.baselineChanges });
      this.#database.prepare("DELETE FROM memories WHERE conversation_id=?").run(input.callId);
      this.#database.prepare("DELETE FROM family_notifications WHERE conversation_id=? AND status='pending'").run(input.callId);
      for (const note of analysis.conversationNotes) {
        this.#database.prepare(`INSERT INTO memories(id,conversation_id,subject_id,category,summary,sensitivity,sharing_scope,approval_required,evidence_json)
          VALUES (@id,@conversationId,@subjectId,@category,@summary,@sensitivity,@sharingScope,@approvalRequired,@evidenceJson)`).run({ id: randomUUID(), conversationId: input.callId, subjectId: input.subjectId, category: note.category, summary: note.summary, sensitivity: note.sensitivity, sharingScope: note.sharingScope, approvalRequired: note.approvalRequired ? 1 : 0, evidenceJson: JSON.stringify(note.evidence) });
      }
      this.#saveFamilyProjection(input.callId, input.familyId, input.subjectId, analysis, this.getApprovedFamilyTopics(input.familyId, input.subjectId));
    })();
  }

  saveStructured(input: { callId: string; familyId: string; subjectId: string; transcript: string; analysis: PostCallAnalysisV1; analyzedAt?: string }): void {
    const analysis = postCallAnalysisV1Schema.parse(input.analysis);
    const analyzedAt = input.analyzedAt ?? new Date().toISOString();
    this.#database.transaction(() => {
      const subject = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?").get(input.familyId, input.subjectId) as { role: string } | undefined;
      if (subject?.role !== "senior") throw new Error("conversation subject must be the senior member of the family");
      this.#database.prepare(`INSERT INTO conversations(id,subject_id,status,analyzed_at) VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET subject_id=excluded.subject_id,status=excluded.status,analyzed_at=excluded.analyzed_at,updated_at=CURRENT_TIMESTAMP`).run(input.callId, input.subjectId, "analyzed", analyzedAt);
      this.#database.prepare(`INSERT INTO conversation_owners(conversation_id,family_id,subject_person_id) VALUES (?,?,?)
        ON CONFLICT(conversation_id) DO UPDATE SET family_id=excluded.family_id,subject_person_id=excluded.subject_person_id`).run(input.callId, input.familyId, input.subjectId);
      this.#database.prepare(`INSERT INTO transcripts(conversation_id,content) VALUES (?,?)
        ON CONFLICT(conversation_id) DO UPDATE SET content=excluded.content`).run(input.callId, input.transcript);
      this.#database.prepare(`INSERT INTO structured_analyses(conversation_id,schema_version,analysis_json,analyzed_at) VALUES (?,'post_call_analysis.v1',?,?)
        ON CONFLICT(conversation_id) DO UPDATE SET schema_version=excluded.schema_version,analysis_json=excluded.analysis_json,analyzed_at=excluded.analyzed_at,updated_at=CURRENT_TIMESTAMP`).run(input.callId, JSON.stringify(analysis), analyzedAt);
      const safetyFlags = evaluateStructuredSafety(input.transcript);
      this.#database.prepare(`INSERT INTO safety_assessments(conversation_id,flags_json,requires_human_review,rule_version)
        VALUES (?,?,?,'structured-safety.v1') ON CONFLICT(conversation_id) DO UPDATE SET flags_json=excluded.flags_json,
        requires_human_review=excluded.requires_human_review,rule_version=excluded.rule_version,updated_at=CURRENT_TIMESTAMP`).run(
        input.callId, JSON.stringify(safetyFlags), safetyFlags.length > 0 ? 1 : 0,
      );
      this.#replaceJson("daily_states", "state_json", input.callId, analysis);
      this.#database.prepare("DELETE FROM family_notifications WHERE conversation_id=? AND status='pending'").run(input.callId);
      const projection = createFamilyProjection(analysis, this.getApprovedFamilyTopics(input.familyId, input.subjectId));
      this.#persistFamilyProjection(input.callId, input.familyId, input.subjectId, projection);
    })();
  }

  #replaceJson(table: "daily_states" | "baselines", column: "state_json" | "baseline_json", conversationId: string, value: unknown): void {
    this.#database.prepare(`INSERT INTO ${table}(conversation_id,${column}) VALUES (?,?) ON CONFLICT(conversation_id) DO UPDATE SET ${column}=excluded.${column}`).run(conversationId, JSON.stringify(value));
  }

  #saveFamilyProjection(conversationId: string, familyId: string, subjectId: string, analysis: TranscriptAnalysis, approvedTopics: ReadonlySet<FamilyTopic>): void {
    const projection = createFamilyProjectionFromTranscriptAnalysis(analysis, approvedTopics);
    this.#persistFamilyProjection(conversationId, familyId, subjectId, projection);
  }

  #persistFamilyProjection(conversationId: string, familyId: string, subjectId: string, projection: FamilyProjectionV1): void {
    const serialized = JSON.stringify(projection);
    this.#database.prepare(`INSERT INTO family_projections(conversation_id,family_id,subject_person_id,schema_version,projection_json)
      VALUES (?, ?, ?, 'family_projection.v1', ?)
      ON CONFLICT(conversation_id) DO UPDATE SET projection_json=excluded.projection_json,schema_version=excluded.schema_version,updated_at=CURRENT_TIMESTAMP`).run(conversationId, familyId, subjectId, serialized);
    const eventId = randomUUID();
    const createdAt = new Date().toISOString();
    this.#database.prepare(`INSERT INTO family_notifications(event_id,subject_id,conversation_id,event_type,payload_json,created_at)
      VALUES (?, ?, ?, 'family.notification.created.v1', ?, ?)`).run(eventId, subjectId, conversationId, serialized, createdAt);
    const sharedTopics = (["meal", "sleep", "outing", "mood"] as const)
      .filter((topic) => projection[`${topic}_status`] !== "unknown");
    this.#recordAudit({
      eventType: "family_projection.created.v1", familyId, subjectPersonId: subjectId,
      conversationId, targetEventId: eventId,
      metadata: { schema_version: projection.schema_version, overall_status: projection.overall_status, shared_topics: sharedTopics },
      createdAt,
    });
  }

  findByCallId(callId: string, familyId: string, subjectId: string): StoredAnalysis | undefined {
    const row = this.#database.prepare(`SELECT a.call_id,a.transcript,a.analysis_json,a.analyzed_at
      FROM conversation_analyses a JOIN conversation_owners o ON o.conversation_id=a.call_id
      WHERE a.call_id=? AND o.family_id=? AND o.subject_person_id=?`).get(callId, familyId, subjectId) as AnalysisRow | undefined;
    return row ? this.#deserialize(row) : undefined;
  }
  findLatest(familyId: string, subjectId: string, before?: string): StoredAnalysis | undefined {
    const row = before ? this.#database.prepare(`SELECT a.call_id,a.transcript,a.analysis_json,a.analyzed_at FROM conversation_analyses a
      JOIN conversation_owners o ON o.conversation_id=a.call_id WHERE o.family_id=? AND o.subject_person_id=? AND a.analyzed_at<? ORDER BY a.analyzed_at DESC LIMIT 1`).get(familyId, subjectId, before) : this.#database.prepare(`SELECT a.call_id,a.transcript,a.analysis_json,a.analyzed_at FROM conversation_analyses a
      JOIN conversation_owners o ON o.conversation_id=a.call_id WHERE o.family_id=? AND o.subject_person_id=? ORDER BY a.analyzed_at DESC LIMIT 1`).get(familyId, subjectId);
    return row ? this.#deserialize(row as AnalysisRow) : undefined;
  }
  findHistory(input: { familyId: string; subjectId: string; before: string; maxAgeDays: number; limit: number; excludeCallId?: string }): TranscriptAnalysis[] {
    const cutoff = new Date(Date.parse(input.before) - input.maxAgeDays * 86_400_000).toISOString();
    const rows = this.#database.prepare(`SELECT call_id,transcript,analysis_json,analyzed_at FROM (
      SELECT a.call_id,a.transcript,a.analysis_json,a.analyzed_at FROM conversation_analyses a
      JOIN conversation_owners o ON o.conversation_id=a.call_id
      WHERE o.family_id=@familyId AND o.subject_person_id=@subjectId AND a.analyzed_at>=@cutoff AND a.analyzed_at<@before AND a.call_id!=@excludeCallId
      ORDER BY a.analyzed_at DESC LIMIT @limit) ORDER BY analyzed_at ASC`).all({ familyId: input.familyId, subjectId: input.subjectId, cutoff, before: input.before, excludeCallId: input.excludeCallId ?? "", limit: input.limit }) as AnalysisRow[];
    return rows.map((row) => this.#deserialize(row).analysis);
  }
  listPendingNotifications(familyId: string, viewerPersonId: string, limit: number): FamilyNotification[] {
    this.#assertChildMembership(familyId, viewerPersonId);
    const rows = this.#database.prepare(`SELECT n.event_id,n.subject_id,n.conversation_id,n.event_type,n.payload_json,n.status,n.created_at,n.delivered_at
      FROM family_notifications n JOIN conversation_owners o ON o.conversation_id=n.conversation_id
      WHERE o.family_id=? AND n.status='pending' ORDER BY n.created_at,n.event_id LIMIT ?`).all(familyId, limit) as NotificationRow[];
    return rows.map((row) => this.#notification(row));
  }
  markNotificationDelivered(familyId: string, viewerPersonId: string, eventId: string): boolean {
    this.#assertChildMembership(familyId, viewerPersonId);
    const deliveredAt = new Date().toISOString();
    return this.#database.transaction(() => {
      const row = this.#database.prepare(`SELECT n.conversation_id,n.subject_id FROM family_notifications n
        JOIN conversation_owners o ON o.conversation_id=n.conversation_id
        WHERE n.event_id=? AND n.status='pending' AND o.family_id=?`).get(eventId, familyId) as { conversation_id: string; subject_id: string } | undefined;
      if (!row) return false;
      const changed = this.#database.prepare(`UPDATE family_notifications SET status='delivered',delivered_at=?
        WHERE event_id=? AND status='pending'`).run(deliveredAt, eventId).changes === 1;
      if (!changed) return false;
      this.#recordAudit({
        eventType: "family_notification.acknowledged.v1", familyId, actorPersonId: viewerPersonId,
        subjectPersonId: row.subject_id, conversationId: row.conversation_id, targetEventId: eventId,
        metadata: {}, createdAt: deliveredAt,
      });
      return true;
    })();
  }
  listAuditEvents(familyId: string, limit = 100): AuditEvent[] {
    const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
    const rows = this.#database.prepare(`SELECT id,event_type,family_id,actor_person_id,subject_person_id,
      conversation_id,target_event_id,metadata_json,created_at FROM audit_events
      WHERE family_id=? ORDER BY created_at DESC,id DESC LIMIT ?`).all(familyId, safeLimit) as AuditRow[];
    return rows.map((row) => ({
      id: row.id, eventType: row.event_type, familyId: row.family_id,
      actorPersonId: row.actor_person_id, subjectPersonId: row.subject_person_id,
      conversationId: row.conversation_id, targetEventId: row.target_event_id,
      metadata: JSON.parse(row.metadata_json) as Record<string, unknown>, createdAt: row.created_at,
    }));
  }
  #recordAudit(input: { eventType: string; familyId: string; actorPersonId?: string; subjectPersonId?: string; conversationId?: string; targetEventId?: string; metadata: Record<string, unknown>; createdAt?: string }): void {
    this.#database.prepare(`INSERT INTO audit_events(id,event_type,family_id,actor_person_id,subject_person_id,
      conversation_id,target_event_id,metadata_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)`).run(
      randomUUID(), input.eventType, input.familyId, input.actorPersonId ?? null, input.subjectPersonId ?? null,
      input.conversationId ?? null, input.targetEventId ?? null, JSON.stringify(input.metadata), input.createdAt ?? new Date().toISOString(),
    );
  }
  #assertChildMembership(familyId: string, personId: string): void {
    const member = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?").get(familyId, personId) as { role: string } | undefined;
    if (member?.role !== "child") throw new Error("family access denied");
  }
  #deserialize(row: AnalysisRow): StoredAnalysis { return { callId: row.call_id, transcript: row.transcript, analysis: transcriptAnalysisSchema.parse(JSON.parse(row.analysis_json)), analyzedAt: row.analyzed_at }; }
  #notification(row: NotificationRow): FamilyNotification { return { eventId: row.event_id, eventType: "family.notification.created.v1", subjectId: row.subject_id, conversationId: row.conversation_id, payload: JSON.parse(row.payload_json) as Record<string, unknown>, status: row.status as "pending" | "delivered", createdAt: row.created_at, deliveredAt: row.delivered_at }; }
  close(): void { this.#database.close(); }
}

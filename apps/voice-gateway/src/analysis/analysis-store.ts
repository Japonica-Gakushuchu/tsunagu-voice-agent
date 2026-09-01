import { createHash, randomBytes, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import type { FamilyNotificationV1 } from "../../../../packages/contracts/src/family-notification-v1.js";
import {
  type FamilyProjectionV1,
  type PostCallAnalysisV1,
  familyProjectionV1Schema,
  postCallAnalysisV1Schema,
} from "../../../../packages/contracts/src/post-call-analysis-v1.js";
import type { TranscriptAnalysis } from "./analysis-schema.js";
import { transcriptAnalysisSchema } from "./analysis-schema.js";
import { evaluateStructuredSafety } from "../safety/user-emergency-detector.js";
import { SensitiveDataCipher } from "../security/sensitive-data-cipher.js";
import {
  createFamilyProjectionFromTranscriptAnalysis,
  createFamilyProjection,
  type FamilyTopic,
} from "../family/projection-policy.js";

type AnalysisRow = { call_id: string; transcript: string; analysis_json: string; analyzed_at: string };
type NotificationRow = { event_id: string; subject_id: string; conversation_id: string; event_type: string; payload_json: string; status: string; created_at: string; delivered_at: string | null };
type AuditRow = { id: string; event_type: string; family_id: string; actor_person_id: string | null; subject_person_id: string | null; conversation_id: string | null; target_event_id: string | null; metadata_json: string; created_at: string };

function medicationPurposeFromTranscript(transcript: string): "blood_pressure" | "blood_sugar" | "pain" | "sleep" | "other" | "unknown" | null {
  const userText = transcript.split(/\r?\n/).filter((line) => /^(?:本人|ユーザー|user)\s*[:：]/i.test(line)).join("\n");
  if (/(?:高血圧|血圧).{0,8}(?:薬|くすり)/u.test(userText)) return "blood_pressure";
  if (/(?:血糖|糖尿病).{0,8}(?:薬|くすり)/u.test(userText)) return "blood_sugar";
  if (/(?:痛み止め|痛みの薬)/u.test(userText)) return "pain";
  if (/(?:睡眠|眠る|寝る).{0,8}(?:薬|くすり)/u.test(userText)) return "sleep";
  return null;
}

function safeMedicationObservation(adherence: string, purpose: string | null): string {
  const adherenceText: Record<string, string> = {
    taken_as_usual: "本人は普段どおり服薬できたと話した",
    missed: "本人は飲み忘れがあったと話した",
    changed: "本人は普段と異なる服薬状況を話した",
    problem_reported: "本人は服薬について困りごとを話した",
    unknown: "本人から服薬について発言があったが状況は不明",
  };
  const purposeText: Record<string, string> = {
    blood_pressure: "（本人申告: 血圧に関する薬）", blood_sugar: "（本人申告: 血糖に関する薬）",
    pain: "（本人申告: 痛みに関する薬）", sleep: "（本人申告: 睡眠に関する薬）",
  };
  return `${adherenceText[adherence] ?? adherenceText.unknown}${purpose ? purposeText[purpose] ?? "" : ""}`;
}
export type StoredAnalysis = { callId: string; transcript: string; analysis: TranscriptAnalysis; analyzedAt: string };
export type FamilyNotification = FamilyNotificationV1;
export type FamilyProjectionRecord = { conversationId: string; subjectId: string; analyzedAt: string; projection: FamilyProjectionV1 };
export type FamilyInvitation = { id: string; familyId: string; expiresAt: string; status: "pending" | "accepted" | "revoked"; createdAt: string };
export type InitialFamilyLink = {
  id: string; familyId: string; subjectId: string;
  status: "awaiting_postal_code" | "awaiting_phone_approval" | "approved" | "rejected" | "locked" | "expired";
  expiresAt: string; failedAttempts: number; createdAt: string;
};
export type FamilyRole = "senior" | "child";
export type InboundIdentity = { familyId: string; subjectId: string };
export type AnalysisJob = {
  callId: string; familyId: string; subjectId: string; transcript: string;
  attemptCount: number; maxAttempts: number;
};
export type ConversationMemory = { id: string; category: string; summary: string; status: "active" | "corrected"; createdAt: string; updatedAt: string };
export type HumanReviewCase = { id: string; callId: string; familyId: string; subjectId: string; category: string; evidence: string; status: "pending" | "acknowledged" | "resolved"; familyShareDecision: "not_requested" | "approved" | "denied"; createdAt: string };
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
  readonly #cipher: SensitiveDataCipher;
  constructor(path: string, options: { encryptionKey?: string } = {}) {
    this.#database = new Database(path);
    this.#cipher = new SensitiveDataCipher(options.encryptionKey);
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
      CREATE TABLE IF NOT EXISTS person_profiles (
        person_id TEXT PRIMARY KEY REFERENCES persons(id) ON DELETE CASCADE,
        display_name TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS notification_preferences (
        family_id TEXT NOT NULL,
        person_id TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        attention_only INTEGER NOT NULL DEFAULT 0,
        quiet_hours_start TEXT,
        quiet_hours_end TEXT,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(family_id,person_id),
        FOREIGN KEY(family_id,person_id) REFERENCES family_members(family_id,person_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS conversation_memories_v2 (
        id TEXT PRIMARY KEY,
        family_id TEXT NOT NULL,
        subject_person_id TEXT NOT NULL,
        source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        category TEXT NOT NULL,
        summary TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active','corrected')),
        correction_of TEXT REFERENCES conversation_memories_v2(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(family_id,subject_person_id) REFERENCES family_members(family_id,person_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_conversation_memories_v2_subject
        ON conversation_memories_v2(family_id,subject_person_id,status,updated_at DESC);
      CREATE TABLE IF NOT EXISTS human_review_cases (
        id TEXT PRIMARY KEY,
        call_id TEXT NOT NULL,
        family_id TEXT NOT NULL,
        subject_person_id TEXT NOT NULL,
        category TEXT NOT NULL,
        evidence_text TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','acknowledged','resolved')),
        family_share_decision TEXT NOT NULL CHECK(family_share_decision IN ('not_requested','approved','denied')) DEFAULT 'not_requested',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(call_id,category),
        FOREIGN KEY(family_id,subject_person_id) REFERENCES family_members(family_id,person_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_human_review_cases_pending ON human_review_cases(status,created_at);
      CREATE TABLE IF NOT EXISTS family_invitations (
        id TEXT PRIMARY KEY,
        family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
        created_by_person_id TEXT NOT NULL REFERENCES persons(id),
        token_hash TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK(status IN ('pending','accepted','revoked')),
        expires_at TEXT NOT NULL,
        accepted_by_person_id TEXT REFERENCES persons(id),
        created_at TEXT NOT NULL,
        accepted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_family_invitations_family_status
        ON family_invitations(family_id,status,expires_at);
      CREATE TABLE IF NOT EXISTS initial_family_links (
        id TEXT PRIMARY KEY,
        family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
        subject_person_id TEXT NOT NULL REFERENCES persons(id),
        applicant_person_id TEXT REFERENCES persons(id),
        postal_code_hash TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK(status IN ('awaiting_postal_code','awaiting_phone_approval','approved','rejected','locked','expired')),
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        code_verified_at TEXT,
        phone_decided_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(family_id,subject_person_id) REFERENCES family_members(family_id,person_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_initial_family_links_status
        ON initial_family_links(status,expires_at);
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
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (12, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (13, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (14, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (15, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (16, CURRENT_TIMESTAMP);
      DELETE FROM family_notifications
        WHERE json_valid(payload_json)=1 AND
          (json_extract(payload_json, '$.schema_version') IS NULL
           OR json_extract(payload_json, '$.schema_version') != 'family_projection.v1');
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

  createFamilyInvitation(input: { familyId: string; inviterPersonId: string; ttlMinutes?: number }): FamilyInvitation & { token: string } {
    this.#assertChildMembership(input.familyId, input.inviterPersonId);
    const ttlMinutes = input.ttlMinutes ?? 24 * 60;
    if (!Number.isInteger(ttlMinutes) || ttlMinutes < 5 || ttlMinutes > 7 * 24 * 60) throw new Error("invalid invitation expiry");
    const id = randomUUID();
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ttlMinutes * 60_000).toISOString();
    this.#database.transaction(() => {
      this.#database.prepare(`INSERT INTO family_invitations
        (id,family_id,created_by_person_id,token_hash,status,expires_at,created_at)
        VALUES (?,?,?,?,'pending',?,?)`).run(id, input.familyId, input.inviterPersonId, tokenHash, expiresAt, createdAt);
      this.#recordAudit({
        eventType: "family_invitation.created.v1", familyId: input.familyId,
        actorPersonId: input.inviterPersonId,
        targetEventId: id, metadata: { expiresAt },
      });
    })();
    return { id, familyId: input.familyId, token, status: "pending", expiresAt, createdAt };
  }

  acceptFamilyInvitation(input: { familyId: string; childPersonId: string; token: string }): void {
    const tokenHash = createHash("sha256").update(input.token).digest("hex");
    const now = new Date().toISOString();
    this.#database.transaction(() => {
      const invitation = this.#database.prepare(`SELECT id,family_id,status,expires_at FROM family_invitations
        WHERE token_hash=?`).get(tokenHash) as { id: string; family_id: string; status: string; expires_at: string } | undefined;
      if (!invitation || invitation.family_id !== input.familyId || invitation.status !== "pending" || invitation.expires_at <= now) {
        throw new Error("invitation is invalid or expired");
      }
      this.#database.prepare("INSERT OR IGNORE INTO persons(id) VALUES (?)").run(input.childPersonId);
      this.#database.prepare(`INSERT INTO family_members(family_id,person_id,role) VALUES (?,?,'child')
        ON CONFLICT(family_id,person_id) DO UPDATE SET role='child'`).run(input.familyId, input.childPersonId);
      const updated = this.#database.prepare(`UPDATE family_invitations SET status='accepted',accepted_by_person_id=?,accepted_at=?
        WHERE id=? AND status='pending'`).run(input.childPersonId, now, invitation.id);
      if (updated.changes !== 1) throw new Error("invitation was already used");
      this.#recordAudit({
        eventType: "family_invitation.accepted.v1", familyId: input.familyId,
        actorPersonId: input.childPersonId,
        targetEventId: invitation.id, metadata: {},
      });
    })();
  }

  createInitialFamilyLink(input: { familyId: string; subjectId: string; ttlDays?: number }): InitialFamilyLink & { postalCode: string } {
    this.#assertSeniorMembership(input.familyId, input.subjectId);
    const childCount = (this.#database.prepare("SELECT COUNT(*) AS count FROM family_members WHERE family_id=? AND role='child'")
      .get(input.familyId) as { count: number }).count;
    if (childCount > 0) throw new Error("initial linking is already complete");
    const ttlDays = input.ttlDays ?? 10;
    if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > 30) throw new Error("invalid initial link expiry");
    const id = randomUUID();
    const postalCode = randomBytes(9).toString("base64url").toUpperCase();
    const codeHash = createHash("sha256").update(postalCode).digest("hex");
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ttlDays * 86_400_000).toISOString();
    this.#database.transaction(() => {
      this.#database.prepare(`INSERT INTO initial_family_links
        (id,family_id,subject_person_id,postal_code_hash,status,expires_at,created_at,updated_at)
        VALUES (?,?,?,?,'awaiting_postal_code',?,?,?)`)
        .run(id, input.familyId, input.subjectId, codeHash, expiresAt, createdAt, createdAt);
      this.#recordAudit({
        eventType: "initial_family_link.created.v1", familyId: input.familyId,
        subjectPersonId: input.subjectId, targetEventId: id, metadata: { expiresAt }, createdAt,
      });
    })();
    return { id, familyId: input.familyId, subjectId: input.subjectId, postalCode, status: "awaiting_postal_code", expiresAt, failedAttempts: 0, createdAt };
  }

  verifyInitialFamilyLinkCode(input: { requestId: string; familyId: string; applicantPersonId: string; postalCode: string }): InitialFamilyLink {
    const now = new Date().toISOString();
    const codeHash = createHash("sha256").update(input.postalCode.trim().toUpperCase()).digest("hex");
    const result = this.#database.transaction((): InitialFamilyLink | Error => {
      const row = this.#database.prepare(`SELECT id,family_id,subject_person_id,postal_code_hash,status,failed_attempts,expires_at,created_at
        FROM initial_family_links WHERE id=? AND family_id=?`).get(input.requestId, input.familyId) as {
          id: string; family_id: string; subject_person_id: string; postal_code_hash: string; status: InitialFamilyLink["status"];
          failed_attempts: number; expires_at: string; created_at: string;
        } | undefined;
      if (!row || row.status !== "awaiting_postal_code") return new Error("initial link request is unavailable");
      if (row.expires_at <= now) {
        this.#database.prepare("UPDATE initial_family_links SET status='expired',updated_at=? WHERE id=?").run(now, row.id);
        return new Error("initial link request expired");
      }
      if (row.postal_code_hash !== codeHash) {
        const attempts = row.failed_attempts + 1;
        this.#database.prepare("UPDATE initial_family_links SET failed_attempts=?,status=?,updated_at=? WHERE id=?")
          .run(attempts, attempts >= 5 ? "locked" : "awaiting_postal_code", now, row.id);
        this.#recordAudit({
          eventType: attempts >= 5 ? "initial_family_link.locked.v1" : "initial_family_link.code_failed.v1",
          familyId: row.family_id, subjectPersonId: row.subject_person_id,
          targetEventId: row.id, metadata: { failedAttempts: attempts }, createdAt: now,
        });
        return new Error("postal code did not match");
      }
      this.#database.prepare("INSERT OR IGNORE INTO persons(id) VALUES (?)").run(input.applicantPersonId);
      this.#database.prepare(`UPDATE initial_family_links SET applicant_person_id=?,status='awaiting_phone_approval',
        code_verified_at=?,updated_at=? WHERE id=?`).run(input.applicantPersonId, now, now, row.id);
      this.#recordAudit({
        eventType: "initial_family_link.code_verified.v1", familyId: row.family_id,
        actorPersonId: input.applicantPersonId, subjectPersonId: row.subject_person_id,
        targetEventId: row.id, metadata: {}, createdAt: now,
      });
      return { id: row.id, familyId: row.family_id, subjectId: row.subject_person_id, status: "awaiting_phone_approval", expiresAt: row.expires_at, failedAttempts: row.failed_attempts, createdAt: row.created_at };
    })();
    if (result instanceof Error) throw result;
    return result;
  }

  decideInitialFamilyLink(input: { requestId: string; approved: boolean }): void {
    const now = new Date().toISOString();
    this.#database.transaction(() => {
      const row = this.#database.prepare(`SELECT family_id,subject_person_id,applicant_person_id,status,expires_at
        FROM initial_family_links WHERE id=?`).get(input.requestId) as {
          family_id: string; subject_person_id: string; applicant_person_id: string | null; status: string; expires_at: string;
        } | undefined;
      if (!row || row.status !== "awaiting_phone_approval" || !row.applicant_person_id || row.expires_at <= now) {
        throw new Error("initial link is not awaiting phone approval");
      }
      if (input.approved) {
        this.#database.prepare("INSERT INTO family_members(family_id,person_id,role) VALUES (?,?,'child')")
          .run(row.family_id, row.applicant_person_id);
      }
      this.#database.prepare("UPDATE initial_family_links SET status=?,phone_decided_at=?,updated_at=? WHERE id=?")
        .run(input.approved ? "approved" : "rejected", now, now, input.requestId);
      this.#recordAudit({
        eventType: input.approved ? "initial_family_link.approved.v1" : "initial_family_link.rejected.v1",
        familyId: row.family_id, actorPersonId: row.subject_person_id, subjectPersonId: row.subject_person_id,
        targetEventId: input.requestId, metadata: {}, createdAt: now,
      });
    })();
  }

  getInitialFamilyLink(requestId: string, familyId: string, applicantPersonId: string): InitialFamilyLink | undefined {
    const row = this.#database.prepare(`SELECT id,family_id,subject_person_id,status,failed_attempts,expires_at,created_at
      FROM initial_family_links WHERE id=? AND family_id=? AND applicant_person_id=?`).get(requestId, familyId, applicantPersonId) as {
        id: string; family_id: string; subject_person_id: string; status: InitialFamilyLink["status"];
        failed_attempts: number; expires_at: string; created_at: string;
      } | undefined;
    return row ? { id: row.id, familyId: row.family_id, subjectId: row.subject_person_id, status: row.status, expiresAt: row.expires_at, failedAttempts: row.failed_attempts, createdAt: row.created_at } : undefined;
  }

  setPersonDisplayName(personId: string, displayName: string): void {
    const normalized = displayName.trim();
    if (!normalized || normalized.length > 80) throw new Error("display name must be 1-80 characters");
    const person = this.#database.prepare("SELECT 1 FROM persons WHERE id=?").get(personId);
    if (!person) throw new Error("person not found");
    this.#database.prepare(`INSERT INTO person_profiles(person_id,display_name) VALUES (?,?)
      ON CONFLICT(person_id) DO UPDATE SET display_name=excluded.display_name,updated_at=CURRENT_TIMESTAMP`)
      .run(personId, this.#cipher.protect(normalized));
  }

  listFamilyMembers(familyId: string, viewerPersonId: string): Array<{ personId: string; role: FamilyRole; displayName: string | null }> {
    this.#assertChildMembership(familyId, viewerPersonId);
    const rows = this.#database.prepare(`SELECT m.person_id,m.role,p.display_name FROM family_members m
      LEFT JOIN person_profiles p ON p.person_id=m.person_id WHERE m.family_id=? ORDER BY m.role DESC,m.person_id`)
      .all(familyId) as Array<{ person_id: string; role: FamilyRole; display_name: string | null }>;
    return rows.map((row) => ({
      personId: row.person_id, role: row.role,
      displayName: row.display_name ? this.#cipher.reveal(row.display_name) : null,
    }));
  }

  getNotificationPreferences(familyId: string, viewerPersonId: string): { enabled: boolean; attentionOnly: boolean; quietHoursStart: string | null; quietHoursEnd: string | null } {
    this.#assertChildMembership(familyId, viewerPersonId);
    const row = this.#database.prepare(`SELECT enabled,attention_only,quiet_hours_start,quiet_hours_end
      FROM notification_preferences WHERE family_id=? AND person_id=?`).get(familyId, viewerPersonId) as {
        enabled: number; attention_only: number; quiet_hours_start: string | null; quiet_hours_end: string | null;
      } | undefined;
    return row ? { enabled: row.enabled === 1, attentionOnly: row.attention_only === 1, quietHoursStart: row.quiet_hours_start, quietHoursEnd: row.quiet_hours_end }
      : { enabled: true, attentionOnly: false, quietHoursStart: null, quietHoursEnd: null };
  }

  setNotificationPreferences(input: { familyId: string; viewerPersonId: string; enabled: boolean; attentionOnly: boolean; quietHoursStart: string | null; quietHoursEnd: string | null }): void {
    this.#assertChildMembership(input.familyId, input.viewerPersonId);
    this.#database.prepare(`INSERT INTO notification_preferences(family_id,person_id,enabled,attention_only,quiet_hours_start,quiet_hours_end)
      VALUES (?,?,?,?,?,?) ON CONFLICT(family_id,person_id) DO UPDATE SET enabled=excluded.enabled,
      attention_only=excluded.attention_only,quiet_hours_start=excluded.quiet_hours_start,quiet_hours_end=excluded.quiet_hours_end,updated_at=CURRENT_TIMESTAMP`)
      .run(input.familyId, input.viewerPersonId, input.enabled ? 1 : 0, input.attentionOnly ? 1 : 0, input.quietHoursStart, input.quietHoursEnd);
  }

  unlinkChildMember(familyId: string, viewerPersonId: string): void {
    this.#assertChildMembership(familyId, viewerPersonId);
    this.#database.transaction(() => {
      this.#database.prepare("DELETE FROM audit_events WHERE family_id=? AND actor_person_id=?").run(familyId, viewerPersonId);
      this.#database.prepare("DELETE FROM notification_preferences WHERE family_id=? AND person_id=?").run(familyId, viewerPersonId);
      this.#database.prepare("DELETE FROM family_members WHERE family_id=? AND person_id=? AND role='child'").run(familyId, viewerPersonId);
      this.#database.prepare("DELETE FROM persons WHERE id=? AND NOT EXISTS (SELECT 1 FROM family_members WHERE person_id=?)")
        .run(viewerPersonId, viewerPersonId);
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
      input.callId, input.familyId, input.subjectId, this.#cipher.protect(transcript),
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
        transcript: this.#cipher.reveal(row.transcript_text), attemptCount: row.attempt_count + 1, maxAttempts: row.max_attempts,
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

  purgeExpiredData(input: { conversationsBefore: string; auditBefore: string; finishedJobsBefore: string }): { conversations: number; auditEvents: number; jobs: number } {
    for (const value of Object.values(input)) {
      if (Number.isNaN(Date.parse(value))) throw new Error("retention cutoff must be an ISO date-time");
    }
    return this.#database.transaction(() => {
      const auditEvents = this.#database.prepare("DELETE FROM audit_events WHERE created_at < ?").run(input.auditBefore).changes;
      const jobs = this.#database.prepare(`DELETE FROM analysis_jobs WHERE status IN ('completed','failed') AND updated_at < ?`)
        .run(input.finishedJobsBefore).changes;
      const conversations = this.#database.prepare("DELETE FROM conversations WHERE analyzed_at < ?")
        .run(input.conversationsBefore).changes;
      return { conversations, auditEvents, jobs };
    })();
  }

  reencryptSensitiveData(): number {
    if (!this.#cipher.enabled) throw new Error("DATA_ENCRYPTION_KEY is required for re-encryption");
    const columns = [
      ["transcripts", "content"],
      ["conversation_analyses", "transcript"], ["conversation_analyses", "analysis_json"],
      ["daily_states", "state_json"], ["baselines", "baseline_json"],
      ["memories", "summary"], ["memories", "evidence_json"],
      ["family_notifications", "payload_json"], ["family_projections", "projection_json"],
      ["structured_analyses", "analysis_json"], ["safety_assessments", "flags_json"],
      ["analysis_jobs", "transcript_text"],
      ["person_profiles", "display_name"],
      ["conversation_memories_v2", "summary"],
      ["human_review_cases", "evidence_text"],
    ] as const;
    return this.#database.transaction(() => {
      let changed = 0;
      for (const [table, column] of columns) {
        const rows = this.#database.prepare(`SELECT rowid,${column} AS value FROM ${table} WHERE ${column} IS NOT NULL`)
          .all() as Array<{ rowid: number; value: string }>;
        const update = this.#database.prepare(`UPDATE ${table} SET ${column}=? WHERE rowid=?`);
        for (const row of rows) {
          if (row.value.startsWith("enc:v1:")) continue;
          changed += update.run(this.#cipher.protect(row.value), row.rowid).changes;
        }
      }
      return changed;
    })();
  }

  deleteConversationData(input: { callId: string; familyId: string; subjectId: string }): boolean {
    return this.#database.transaction(() => {
      this.#database.prepare("DELETE FROM audit_events WHERE conversation_id=?").run(input.callId);
      this.#database.prepare("DELETE FROM analysis_jobs WHERE call_id=? AND family_id=? AND subject_person_id=?")
        .run(input.callId, input.familyId, input.subjectId);
      return this.#database.prepare(`DELETE FROM conversations WHERE id=? AND id IN
        (SELECT conversation_id FROM conversation_owners WHERE family_id=? AND subject_person_id=?)`)
        .run(input.callId, input.familyId, input.subjectId).changes === 1;
    })();
  }

  deleteSubjectData(familyId: string, subjectId: string): boolean {
    return this.#database.transaction(() => {
      const member = this.#database.prepare("SELECT 1 FROM family_members WHERE family_id=? AND person_id=?")
        .get(familyId, subjectId);
      if (!member) return false;
      this.#database.prepare("DELETE FROM audit_events WHERE family_id=? AND (subject_person_id=? OR actor_person_id=?)")
        .run(familyId, subjectId, subjectId);
      this.#database.prepare("DELETE FROM analysis_jobs WHERE family_id=? AND subject_person_id=?").run(familyId, subjectId);
      const conversationIds = this.#database.prepare("SELECT conversation_id FROM conversation_owners WHERE family_id=? AND subject_person_id=?")
        .all(familyId, subjectId) as Array<{ conversation_id: string }>;
      for (const row of conversationIds) this.#database.prepare("DELETE FROM conversations WHERE id=?").run(row.conversation_id);
      this.#database.prepare("DELETE FROM inbound_identities WHERE family_id=? AND subject_person_id=?").run(familyId, subjectId);
      this.#database.prepare("DELETE FROM family_topic_consents WHERE family_id=? AND subject_person_id=?").run(familyId, subjectId);
      this.#database.prepare("DELETE FROM family_members WHERE family_id=? AND person_id=?").run(familyId, subjectId);
      this.#database.prepare("DELETE FROM persons WHERE id=? AND NOT EXISTS (SELECT 1 FROM family_members WHERE person_id=?)")
        .run(subjectId, subjectId);
      return true;
    })();
  }

  deleteFamilyData(familyId: string): boolean {
    return this.#database.transaction(() => {
      const family = this.#database.prepare("SELECT 1 FROM families WHERE id=?").get(familyId);
      if (!family) return false;
      const persons = this.#database.prepare("SELECT person_id FROM family_members WHERE family_id=?").all(familyId) as Array<{ person_id: string }>;
      this.#database.prepare("DELETE FROM audit_events WHERE family_id=?").run(familyId);
      this.#database.prepare("DELETE FROM analysis_jobs WHERE family_id=?").run(familyId);
      const conversations = this.#database.prepare("SELECT conversation_id FROM conversation_owners WHERE family_id=?").all(familyId) as Array<{ conversation_id: string }>;
      for (const row of conversations) this.#database.prepare("DELETE FROM conversations WHERE id=?").run(row.conversation_id);
      this.#database.prepare("DELETE FROM inbound_identities WHERE family_id=?").run(familyId);
      this.#database.prepare("DELETE FROM family_topic_consents WHERE family_id=?").run(familyId);
      this.#database.prepare("DELETE FROM family_members WHERE family_id=?").run(familyId);
      this.#database.prepare("DELETE FROM families WHERE id=?").run(familyId);
      for (const person of persons) {
        this.#database.prepare("DELETE FROM persons WHERE id=? AND NOT EXISTS (SELECT 1 FROM family_members WHERE person_id=?)")
          .run(person.person_id, person.person_id);
      }
      return true;
    })();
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
      const protectedTranscript = this.#cipher.protect(input.transcript);
      this.#database.prepare(`INSERT INTO transcripts(conversation_id,content) VALUES (?,?) ON CONFLICT(conversation_id) DO UPDATE SET content=excluded.content`).run(input.callId, protectedTranscript);
      this.#database.prepare(`INSERT INTO conversation_analyses(call_id,transcript,analysis_json,analyzed_at) VALUES (@callId,@transcript,@json,@analyzedAt)
        ON CONFLICT(call_id) DO UPDATE SET transcript=excluded.transcript,analysis_json=excluded.analysis_json,analyzed_at=excluded.analyzed_at,updated_at=CURRENT_TIMESTAMP`).run({ callId: input.callId, transcript: protectedTranscript, json: this.#cipher.protect(JSON.stringify(analysis)), analyzedAt: analysis.analysisMetadata.analyzedAt });
      this.#replaceJson("daily_states", "state_json", input.callId, analysis.dailyState);
      this.#replaceJson("baselines", "baseline_json", input.callId, { info: analysis.baselineInfo, changes: analysis.baselineChanges });
      this.#database.prepare("DELETE FROM memories WHERE conversation_id=?").run(input.callId);
      this.#database.prepare("DELETE FROM family_notifications WHERE conversation_id=? AND status='pending'").run(input.callId);
      for (const note of analysis.conversationNotes) {
        this.#database.prepare(`INSERT INTO memories(id,conversation_id,subject_id,category,summary,sensitivity,sharing_scope,approval_required,evidence_json)
          VALUES (@id,@conversationId,@subjectId,@category,@summary,@sensitivity,@sharingScope,@approvalRequired,@evidenceJson)`).run({ id: randomUUID(), conversationId: input.callId, subjectId: input.subjectId, category: note.category, summary: this.#cipher.protect(note.summary), sensitivity: note.sensitivity, sharingScope: note.sharingScope, approvalRequired: note.approvalRequired ? 1 : 0, evidenceJson: this.#cipher.protect(JSON.stringify(note.evidence)) });
      }
      this.#saveFamilyProjection(input.callId, input.familyId, input.subjectId, analysis, this.getApprovedFamilyTopics(input.familyId, input.subjectId), input.transcript);
    })();
  }

  saveStructured(input: { callId: string; familyId: string; subjectId: string; transcript: string; analysis: PostCallAnalysisV1; analyzedAt?: string }): void {
    const parsedAnalysis = postCallAnalysisV1Schema.parse(input.analysis);
    const explicitPurpose = medicationPurposeFromTranscript(input.transcript);
    const analysis = postCallAnalysisV1Schema.parse(parsedAnalysis.medication.mention_status === "not_mentioned" ? parsedAnalysis : {
      ...parsedAnalysis,
      medication: parsedAnalysis.medication.mention_status === "mentioned" ? {
        ...parsedAnalysis.medication,
        purpose: explicitPurpose ?? "unknown",
        observation: safeMedicationObservation(parsedAnalysis.medication.adherence, explicitPurpose),
        evidence: [],
      } : {
        ...parsedAnalysis.medication, purpose: null,
        observation: "本人から服薬について発言があったが状況は不明", evidence: [],
      },
    });
    const analyzedAt = input.analyzedAt ?? new Date().toISOString();
    this.#database.transaction(() => {
      const subject = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?").get(input.familyId, input.subjectId) as { role: string } | undefined;
      if (subject?.role !== "senior") throw new Error("conversation subject must be the senior member of the family");
      this.#database.prepare(`INSERT INTO conversations(id,subject_id,status,analyzed_at) VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET subject_id=excluded.subject_id,status=excluded.status,analyzed_at=excluded.analyzed_at,updated_at=CURRENT_TIMESTAMP`).run(input.callId, input.subjectId, "analyzed", analyzedAt);
      this.#database.prepare(`INSERT INTO conversation_owners(conversation_id,family_id,subject_person_id) VALUES (?,?,?)
        ON CONFLICT(conversation_id) DO UPDATE SET family_id=excluded.family_id,subject_person_id=excluded.subject_person_id`).run(input.callId, input.familyId, input.subjectId);
      this.#database.prepare(`INSERT INTO transcripts(conversation_id,content) VALUES (?,?)
        ON CONFLICT(conversation_id) DO UPDATE SET content=excluded.content`).run(input.callId, this.#cipher.protect(input.transcript));
      this.#database.prepare(`INSERT INTO structured_analyses(conversation_id,schema_version,analysis_json,analyzed_at) VALUES (?,'post_call_analysis.v1',?,?)
        ON CONFLICT(conversation_id) DO UPDATE SET schema_version=excluded.schema_version,analysis_json=excluded.analysis_json,analyzed_at=excluded.analyzed_at,updated_at=CURRENT_TIMESTAMP`).run(input.callId, this.#cipher.protect(JSON.stringify(analysis)), analyzedAt);
      const safetyFlags = evaluateStructuredSafety(input.transcript);
      this.#database.prepare(`INSERT INTO safety_assessments(conversation_id,flags_json,requires_human_review,rule_version)
        VALUES (?,?,?,'structured-safety.v1') ON CONFLICT(conversation_id) DO UPDATE SET flags_json=excluded.flags_json,
        requires_human_review=excluded.requires_human_review,rule_version=excluded.rule_version,updated_at=CURRENT_TIMESTAMP`).run(
        input.callId, this.#cipher.protect(JSON.stringify(safetyFlags)), safetyFlags.length > 0 ? 1 : 0,
      );
      this.#replaceJson("daily_states", "state_json", input.callId, analysis);
      this.#database.prepare("DELETE FROM family_notifications WHERE conversation_id=? AND status='pending'").run(input.callId);
      const projection = createFamilyProjection(analysis, this.getApprovedFamilyTopics(input.familyId, input.subjectId), input.transcript);
      this.#persistFamilyProjection(input.callId, input.familyId, input.subjectId, projection);
      for (const memory of analysis.conversation_memories) {
        if (memory.memory_scope !== "conversation_memory" || memory.sensitivity !== "normal" || !this.#isSafeConversationMemory(memory.summary)) continue;
        const now = new Date().toISOString();
        this.#database.prepare(`INSERT INTO conversation_memories_v2(id,family_id,subject_person_id,source_conversation_id,category,summary,status,created_at,updated_at)
          VALUES (?,?,?,?,?,?,'active',?,?)`).run(
          randomUUID(), input.familyId, input.subjectId, input.callId, memory.category,
          this.#cipher.protect(memory.summary), now, now,
        );
      }
    })();
  }

  listConversationMemories(familyId: string, subjectId: string, limit = 20): ConversationMemory[] {
    this.#assertSeniorMembership(familyId, subjectId);
    const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
    const rows = this.#database.prepare(`SELECT id,category,summary,status,created_at,updated_at
      FROM conversation_memories_v2 WHERE family_id=? AND subject_person_id=? AND status='active'
      ORDER BY updated_at DESC,id DESC LIMIT ?`).all(familyId, subjectId, safeLimit) as Array<{
        id: string; category: string; summary: string; status: "active"; created_at: string; updated_at: string;
      }>;
    return rows.map((row) => ({ id: row.id, category: row.category, summary: this.#cipher.reveal(row.summary), status: row.status, createdAt: row.created_at, updatedAt: row.updated_at }));
  }

  correctConversationMemory(input: { familyId: string; subjectId: string; memoryId: string; summary: string }): ConversationMemory {
    this.#assertSeniorMembership(input.familyId, input.subjectId);
    const summary = input.summary.trim();
    if (!summary || summary.length > 200 || !this.#isSafeConversationMemory(summary)) throw new Error("memory correction is not safe to store");
    return this.#database.transaction(() => {
      const existing = this.#database.prepare(`SELECT category FROM conversation_memories_v2
        WHERE id=? AND family_id=? AND subject_person_id=? AND status='active'`).get(input.memoryId, input.familyId, input.subjectId) as { category: string } | undefined;
      if (!existing) throw new Error("memory not found");
      const now = new Date().toISOString();
      this.#database.prepare("UPDATE conversation_memories_v2 SET status='corrected',updated_at=? WHERE id=?").run(now, input.memoryId);
      const id = randomUUID();
      this.#database.prepare(`INSERT INTO conversation_memories_v2(id,family_id,subject_person_id,category,summary,status,correction_of,created_at,updated_at)
        VALUES (?,?,?,?,?,'active',?,?,?)`).run(id, input.familyId, input.subjectId, existing.category, this.#cipher.protect(summary), input.memoryId, now, now);
      return { id, category: existing.category, summary, status: "active" as const, createdAt: now, updatedAt: now };
    })();
  }

  deleteConversationMemory(familyId: string, subjectId: string, memoryId: string): boolean {
    this.#assertSeniorMembership(familyId, subjectId);
    return this.#database.prepare("DELETE FROM conversation_memories_v2 WHERE id=? AND family_id=? AND subject_person_id=?")
      .run(memoryId, familyId, subjectId).changes === 1;
  }

  buildNextCallContext(familyId: string, subjectId: string, memoryLimit = 5): string {
    const memories = this.listConversationMemories(familyId, subjectId, Math.min(10, memoryLimit));
    const latest = this.#database.prepare(`SELECT analysis_json FROM structured_analyses a JOIN conversation_owners o
      ON o.conversation_id=a.conversation_id WHERE o.family_id=? AND o.subject_person_id=? ORDER BY a.analyzed_at DESC LIMIT 1`)
      .get(familyId, subjectId) as { analysis_json: string } | undefined;
    const discussed: string[] = [];
    const followUpTopics: string[] = [];
    if (latest) {
      const analysis = postCallAnalysisV1Schema.parse(JSON.parse(this.#cipher.reveal(latest.analysis_json)));
      for (const topic of ["meal", "sleep", "outing", "mood"] as const) {
        if (analysis[topic].mention_status === "mentioned") discussed.push(topic);
      }
      if (analysis.medication.mention_status === "mentioned") {
        discussed.push("medication");
        if (["missed", "changed", "problem_reported"].includes(analysis.medication.adherence) || analysis.medication.requires_follow_up) {
          followUpTopics.push("服薬状況を確認する（薬名・用量は聞かず、普段どおり飲めたかと困りごとだけ）");
        }
      }
      if (analysis.fall_or_injury.mention_status === "mentioned") {
        discussed.push("fall_or_injury");
        if (analysis.fall_or_injury.occurred || analysis.fall_or_injury.requires_follow_up) {
          followUpTopics.push("前回の転倒後の状態を、診断せず本人の申告として確認する");
        }
      }
    }
    return JSON.stringify({ previous_discussed_topics: discussed, follow_up_topics: followUpTopics, conversation_memories: memories.map((memory) => ({ category: memory.category, summary: memory.summary })) });
  }

  recordHumanReviewCase(input: { callId: string; familyId: string; subjectId: string; category: string; evidence: string }): string {
    this.#assertSeniorMembership(input.familyId, input.subjectId);
    const existing = this.#database.prepare("SELECT id FROM human_review_cases WHERE call_id=? AND category=?")
      .get(input.callId, input.category) as { id: string } | undefined;
    if (existing) return existing.id;
    const id = randomUUID();
    const now = new Date().toISOString();
    this.#database.prepare(`INSERT INTO human_review_cases(id,call_id,family_id,subject_person_id,category,evidence_text,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,'pending',?,?)`).run(
      id, input.callId, input.familyId, input.subjectId, input.category,
      this.#cipher.protect(input.evidence.slice(0, 500)), now, now,
    );
    return id;
  }

  listPendingHumanReviewCases(limit = 100): HumanReviewCase[] {
    const rows = this.#database.prepare(`SELECT id,call_id,family_id,subject_person_id,category,evidence_text,status,family_share_decision,created_at
      FROM human_review_cases WHERE status='pending' ORDER BY created_at,id LIMIT ?`).all(Math.max(1, Math.min(500, Math.trunc(limit)))) as Array<{
        id: string; call_id: string; family_id: string; subject_person_id: string; category: string; evidence_text: string;
        status: "pending"; family_share_decision: HumanReviewCase["familyShareDecision"]; created_at: string;
      }>;
    return rows.map((row) => ({
      id: row.id, callId: row.call_id, familyId: row.family_id, subjectId: row.subject_person_id,
      category: row.category, evidence: this.#cipher.reveal(row.evidence_text), status: row.status,
      familyShareDecision: row.family_share_decision, createdAt: row.created_at,
    }));
  }

  setHumanReviewFamilyShareDecision(input: { reviewId: string; familyId: string; subjectId: string; decision: "approved" | "denied" }): boolean {
    this.#assertSeniorMembership(input.familyId, input.subjectId);
    return this.#database.prepare(`UPDATE human_review_cases SET family_share_decision=?,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND family_id=? AND subject_person_id=?`).run(input.decision, input.reviewId, input.familyId, input.subjectId).changes === 1;
  }

  #replaceJson(table: "daily_states" | "baselines", column: "state_json" | "baseline_json", conversationId: string, value: unknown): void {
    this.#database.prepare(`INSERT INTO ${table}(conversation_id,${column}) VALUES (?,?) ON CONFLICT(conversation_id) DO UPDATE SET ${column}=excluded.${column}`).run(conversationId, this.#cipher.protect(JSON.stringify(value)));
  }

  #saveFamilyProjection(conversationId: string, familyId: string, subjectId: string, analysis: TranscriptAnalysis, approvedTopics: ReadonlySet<FamilyTopic>, sourceTranscript?: string): void {
    const projection = createFamilyProjectionFromTranscriptAnalysis(analysis, approvedTopics, sourceTranscript);
    this.#persistFamilyProjection(conversationId, familyId, subjectId, projection);
  }

  #persistFamilyProjection(conversationId: string, familyId: string, subjectId: string, projection: FamilyProjectionV1): void {
    const serialized = this.#cipher.protect(JSON.stringify(projection));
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
    return this.listNotifications({ familyId, viewerPersonId, status: "pending", limit }).data;
  }
  listNotifications(input: { familyId: string; viewerPersonId: string; status: "pending" | "delivered" | "all"; limit: number; beforeCreatedAt?: string; beforeEventId?: string }): { data: FamilyNotification[]; nextCursor: { createdAt: string; eventId: string } | null } {
    this.#assertChildMembership(input.familyId, input.viewerPersonId);
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(input.limit)));
    const rows = this.#database.prepare(`SELECT n.event_id,n.subject_id,n.conversation_id,n.event_type,n.payload_json,n.status,n.created_at,n.delivered_at
      FROM family_notifications n JOIN conversation_owners o ON o.conversation_id=n.conversation_id
      WHERE o.family_id=@familyId AND (@status='all' OR n.status=@status)
        AND (@beforeCreatedAt='' OR n.created_at<@beforeCreatedAt OR (n.created_at=@beforeCreatedAt AND n.event_id<@beforeEventId))
      ORDER BY n.created_at DESC,n.event_id DESC LIMIT @fetchLimit`).all({
      familyId: input.familyId, status: input.status, beforeCreatedAt: input.beforeCreatedAt ?? "",
      beforeEventId: input.beforeEventId ?? "", fetchLimit: safeLimit + 1,
    }) as NotificationRow[];
    const page = rows.slice(0, safeLimit);
    const last = page.at(-1);
    return {
      data: page.map((row) => this.#notification(row)),
      nextCursor: rows.length > safeLimit && last ? { createdAt: last.created_at, eventId: last.event_id } : null,
    };
  }

  findLatestFamilyProjection(familyId: string, viewerPersonId: string, subjectId: string): FamilyProjectionRecord | undefined {
    this.#assertChildMembership(familyId, viewerPersonId);
    this.#assertSeniorMembership(familyId, subjectId);
    const row = this.#database.prepare(`SELECT p.conversation_id,p.subject_person_id,c.analyzed_at,p.projection_json
      FROM family_projections p JOIN conversations c ON c.id=p.conversation_id
      WHERE p.family_id=? AND p.subject_person_id=? ORDER BY c.analyzed_at DESC,p.conversation_id DESC LIMIT 1`)
      .get(familyId, subjectId) as { conversation_id: string; subject_person_id: string; analyzed_at: string; projection_json: string } | undefined;
    return row ? this.#projectionRecord(row) : undefined;
  }

  listFamilyProjectionHistory(input: { familyId: string; viewerPersonId: string; subjectId: string; granularity: "day" | "week"; limit: number; beforeAnalyzedAt?: string; beforeConversationId?: string }): { data: Array<FamilyProjectionRecord & { periodStart: string }>; nextCursor: { analyzedAt: string; conversationId: string } | null } {
    this.#assertChildMembership(input.familyId, input.viewerPersonId);
    this.#assertSeniorMembership(input.familyId, input.subjectId);
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(input.limit)));
    const rows = this.#database.prepare(`SELECT p.conversation_id,p.subject_person_id,c.analyzed_at,p.projection_json
      FROM family_projections p JOIN conversations c ON c.id=p.conversation_id
      WHERE p.family_id=@familyId AND p.subject_person_id=@subjectId
        AND (@beforeAnalyzedAt='' OR c.analyzed_at<@beforeAnalyzedAt OR (c.analyzed_at=@beforeAnalyzedAt AND p.conversation_id<@beforeConversationId))
      ORDER BY c.analyzed_at DESC,p.conversation_id DESC LIMIT 1000`).all({
      familyId: input.familyId, subjectId: input.subjectId, beforeAnalyzedAt: input.beforeAnalyzedAt ?? "",
      beforeConversationId: input.beforeConversationId ?? "",
    }) as Array<{ conversation_id: string; subject_person_id: string; analyzed_at: string; projection_json: string }>;
    const seen = new Set<string>();
    const grouped: Array<FamilyProjectionRecord & { periodStart: string }> = [];
    for (const row of rows) {
      const date = new Date(row.analyzed_at);
      const periodStart = input.granularity === "day" ? row.analyzed_at.slice(0, 10) : this.#utcWeekStart(date);
      if (seen.has(periodStart)) continue;
      seen.add(periodStart);
      grouped.push({ ...this.#projectionRecord(row), periodStart });
      if (grouped.length > safeLimit) break;
    }
    const page = grouped.slice(0, safeLimit);
    const last = page.at(-1);
    return {
      data: page,
      nextCursor: grouped.length > safeLimit && last ? { analyzedAt: last.analyzedAt, conversationId: last.conversationId } : null,
    };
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
  #assertSeniorMembership(familyId: string, personId: string): void {
    const member = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?").get(familyId, personId) as { role: string } | undefined;
    if (member?.role !== "senior") throw new Error("family subject access denied");
  }
  #projectionRecord(row: { conversation_id: string; subject_person_id: string; analyzed_at: string; projection_json: string }): FamilyProjectionRecord {
    return { conversationId: row.conversation_id, subjectId: row.subject_person_id, analyzedAt: row.analyzed_at, projection: familyProjectionV1Schema.parse(JSON.parse(this.#cipher.reveal(row.projection_json))) };
  }
  #utcWeekStart(date: Date): string {
    const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const day = start.getUTCDay();
    start.setUTCDate(start.getUTCDate() - (day === 0 ? 6 : day - 1));
    return start.toISOString().slice(0, 10);
  }
  #isSafeConversationMemory(summary: string): boolean {
    return !/(?:口座|カード番号|暗証番号|パスワード|認証コード|秘密鍵|マイナンバー|相続|遺言|借金|病名|診断|服薬|薬を|認知症|癌|がん|うつ病|自殺|自傷)/i.test(summary);
  }
  #deserialize(row: AnalysisRow): StoredAnalysis { return { callId: row.call_id, transcript: this.#cipher.reveal(row.transcript), analysis: transcriptAnalysisSchema.parse(JSON.parse(this.#cipher.reveal(row.analysis_json))), analyzedAt: row.analyzed_at }; }
  #notification(row: NotificationRow): FamilyNotification { return { eventId: row.event_id, eventType: "family.notification.created.v1", subjectId: row.subject_id, conversationId: row.conversation_id, payload: JSON.parse(this.#cipher.reveal(row.payload_json)) as Record<string, unknown>, status: row.status as "pending" | "delivered", createdAt: row.created_at, deliveredAt: row.delivered_at }; }
  close(): void { this.#database.close(); }
}

export function createAnalysisStoreFromEnvironment(path: string, environment: NodeJS.ProcessEnv = process.env): AnalysisStore {
  const encryptionKey = environment.DATA_ENCRYPTION_KEY;
  return new AnalysisStore(path, { ...(encryptionKey ? { encryptionKey } : {}) });
}

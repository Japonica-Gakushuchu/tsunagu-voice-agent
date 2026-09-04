import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import type { FamilyNotificationV1 } from "../../../../packages/contracts/src/family-notification-v1.js";
import type { TranscriptAnalysis } from "./analysis-schema.js";
import { transcriptAnalysisSchema } from "./analysis-schema.js";
import { buildPersistedConversationSummary } from "./persisted-conversation-summary.js";
import { SensitiveDataIntegrityError } from "../security/sensitive-data-cipher.js";
import type { SensitiveDataCipher } from "../security/sensitive-data-cipher.js";

type AnalysisRow = { call_id: string; transcript: string; analysis_json: string; analyzed_at: string };
type NotificationRow = { event_id: string; subject_id: string; conversation_id: string; event_type: string; payload_json: string; status: string; created_at: string; delivered_at: string | null };
/** `transcript` is a legacy wire/storage name; its value is a minimized summary. */
export type StoredAnalysis = { callId: string; transcript: string; analysis: TranscriptAnalysis; analyzedAt: string };
export type FamilyNotification = FamilyNotificationV1;
export type FamilyRole = "senior" | "child";
export type GoogleFamilyScope = {
  familyId: string;
  viewerPersonId: string;
  subjectPersonId: string;
};
export const outboundCallStatuses = ["pending", "dialing", "ringing", "answered", "completed", "failed", "no_answer"] as const;
export type OutboundCallStatus = (typeof outboundCallStatuses)[number];
export type OutboundCallRequest = {
  id: string; familyId: string; subjectId: string; status: OutboundCallStatus;
  attemptCount: number; maxAttempts: number; twilioCallSid: string | null;
};
export type PublicTrend = { category: "meal" | "sleep" | "outing" | "mood" | "activity"; period: "7d" | "30d"; familyCount: number; totalFamilyCount: number; share: number; generatedAt: string };

function validOutboundTransition(from: OutboundCallStatus, to: Exclude<OutboundCallStatus, "pending" | "dialing">): boolean {
  return (from === "dialing" && ["ringing", "answered", "completed", "failed", "no_answer"].includes(to))
    || (from === "ringing" && ["answered", "completed", "failed", "no_answer"].includes(to))
    || (from === "answered" && ["completed", "failed"].includes(to));
}

const sensitiveColumns = [
  { table: "transcripts", key: "conversation_id", columns: ["content"] },
  { table: "conversation_analyses", key: "call_id", columns: ["transcript", "analysis_json"] },
  { table: "daily_states", key: "conversation_id", columns: ["state_json"] },
  { table: "baselines", key: "conversation_id", columns: ["baseline_json"] },
  { table: "memories", key: "id", columns: ["summary", "evidence_json"] },
  { table: "family_notifications", key: "event_id", columns: ["payload_json"] },
] as const;

export class AnalysisStore {
  readonly #database: Database.Database;
  readonly #cipher: SensitiveDataCipher;

  constructor(path: string, options: { cipher: SensitiveDataCipher }) {
    this.#database = new Database(path);
    this.#cipher = options.cipher;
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
      CREATE TABLE IF NOT EXISTS google_family_memberships (
        google_subject TEXT NOT NULL,
        family_id TEXT NOT NULL,
        viewer_person_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(google_subject, family_id),
        FOREIGN KEY(family_id, viewer_person_id)
          REFERENCES family_members(family_id, person_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_google_family_memberships_subject
        ON google_family_memberships(google_subject);
      CREATE TABLE IF NOT EXISTS phone_subject_identities (
        phone_number TEXT PRIMARY KEY,
        family_id TEXT NOT NULL,
        subject_person_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(family_id, subject_person_id)
          REFERENCES family_members(family_id, person_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, subject_id TEXT, status TEXT NOT NULL, analyzed_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_conversations_subject_time ON conversations(subject_id, analyzed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_conversations_retention
        ON conversations(julianday(analyzed_at));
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
      CREATE INDEX IF NOT EXISTS idx_family_notifications_conversation_status
        ON family_notifications(conversation_id, status);
      CREATE TABLE IF NOT EXISTS outbound_call_requests (
        id TEXT PRIMARY KEY,
        family_id TEXT NOT NULL,
        subject_person_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','dialing','ringing','answered','completed','failed','no_answer')),
        attempt_count INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL,
        twilio_call_sid TEXT UNIQUE,
        last_error_code TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(family_id, subject_person_id) REFERENCES family_members(family_id, person_id) ON DELETE CASCADE
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_outbound_calls_one_active_subject
        ON outbound_call_requests(family_id, subject_person_id)
        WHERE status IN ('pending','dialing','ringing','answered');
      CREATE INDEX IF NOT EXISTS idx_outbound_calls_active ON outbound_call_requests(status, created_at);
      CREATE TABLE IF NOT EXISTS outbound_call_opt_outs (
        family_id TEXT NOT NULL,
        subject_person_id TEXT NOT NULL,
        opted_out INTEGER NOT NULL CHECK(opted_out IN (0,1)),
        updated_at TEXT NOT NULL,
        PRIMARY KEY(family_id, subject_person_id),
        FOREIGN KEY(family_id, subject_person_id) REFERENCES family_members(family_id, person_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS public_trends (category TEXT NOT NULL,period TEXT NOT NULL,family_count INTEGER NOT NULL,total_family_count INTEGER NOT NULL,share REAL NOT NULL,generated_at TEXT NOT NULL,PRIMARY KEY(category,period));
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (1, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (2, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (3, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (5, CURRENT_TIMESTAMP);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (6, CURRENT_TIMESTAMP);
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

  linkGoogleUser(input: {
    googleSubject: string;
    familyId: string;
    viewerPersonId: string;
  }): void {
    const member = this.#database.prepare(
      "SELECT role FROM family_members WHERE family_id=? AND person_id=?",
    ).get(input.familyId, input.viewerPersonId) as { role: string } | undefined;
    if (member?.role !== "child") throw new Error("Google user must be a child family member");
    this.#database.prepare(`INSERT INTO google_family_memberships
      (google_subject,family_id,viewer_person_id) VALUES (?,?,?)
      ON CONFLICT(google_subject,family_id) DO UPDATE SET
        viewer_person_id=excluded.viewer_person_id`).run(
      input.googleSubject,
      input.familyId,
      input.viewerPersonId,
    );
  }

  listGoogleFamilyScopes(googleSubject: string): GoogleFamilyScope[] {
    return this.#database.prepare(`SELECT
      membership.family_id AS familyId,
      membership.viewer_person_id AS viewerPersonId,
      senior.person_id AS subjectPersonId
      FROM google_family_memberships membership
      JOIN family_members senior ON senior.family_id=membership.family_id
        AND senior.role='senior'
      WHERE membership.google_subject=?
      ORDER BY membership.created_at,membership.family_id`).all(
      googleSubject,
    ) as GoogleFamilyScope[];
  }

  registerPhoneSubject(input: {
    phoneNumber: string;
    familyId: string;
    subjectPersonId: string;
  }): void {
    const member = this.#database.prepare(
      "SELECT role FROM family_members WHERE family_id=? AND person_id=?",
    ).get(input.familyId, input.subjectPersonId) as { role: string } | undefined;
    if (member?.role !== "senior") throw new Error("phone subject must be the senior member");
    this.#database.prepare(`INSERT INTO phone_subject_identities
      (phone_number,family_id,subject_person_id) VALUES (?,?,?)
      ON CONFLICT(phone_number) DO UPDATE SET family_id=excluded.family_id,
        subject_person_id=excluded.subject_person_id`).run(
      input.phoneNumber,
      input.familyId,
      input.subjectPersonId,
    );
  }

  resolvePhoneSubject(phoneNumber: string): { family_id: string; person_id: string } | undefined {
    const row = this.#database.prepare(`SELECT family_id,subject_person_id
      FROM phone_subject_identities WHERE phone_number=?`).get(phoneNumber) as
      | { family_id: string; subject_person_id: string }
      | undefined;
    return row
      ? { family_id: row.family_id, person_id: row.subject_person_id }
      : undefined;
  }

  resolveSubjectPhone(familyId: string, subjectId: string): string | undefined {
    const row = this.#database.prepare(`SELECT phone_number FROM phone_subject_identities
      WHERE family_id=? AND subject_person_id=?`).get(familyId, subjectId) as { phone_number: string } | undefined;
    return row?.phone_number;
  }

  setOutboundCallOptOut(input: { familyId: string; subjectId: string; optedOut: boolean }): void {
    const member = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?")
      .get(input.familyId, input.subjectId) as { role: string } | undefined;
    if (member?.role !== "senior") throw new Error("outbound call subject must be the senior member");
    this.#database.prepare(`INSERT INTO outbound_call_opt_outs(family_id,subject_person_id,opted_out,updated_at)
      VALUES (?,?,?,?) ON CONFLICT(family_id,subject_person_id) DO UPDATE SET opted_out=excluded.opted_out,updated_at=excluded.updated_at`)
      .run(input.familyId, input.subjectId, input.optedOut ? 1 : 0, new Date().toISOString());
  }

  isOutboundCallOptedOut(familyId: string, subjectId: string): boolean {
    const row = this.#database.prepare("SELECT opted_out FROM outbound_call_opt_outs WHERE family_id=? AND subject_person_id=?")
      .get(familyId, subjectId) as { opted_out: number } | undefined;
    return row?.opted_out === 1;
  }

  createOutboundCallRequest(input: { id: string; familyId: string; subjectId: string; maxAttempts: number; createdAt?: string }): OutboundCallRequest {
    if (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1) throw new Error("invalid max attempts");
    const member = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?")
      .get(input.familyId, input.subjectId) as { role: string } | undefined;
    if (member?.role !== "senior") throw new Error("outbound call subject must be the senior member");
    const now = input.createdAt ?? new Date().toISOString();
    this.#database.prepare(`INSERT INTO outbound_call_requests(id,family_id,subject_person_id,status,max_attempts,created_at,updated_at)
      VALUES (?,?,?,'pending',?,?,?)`).run(input.id, input.familyId, input.subjectId, input.maxAttempts, now, now);
    return this.getOutboundCallRequest(input.id)!;
  }

  getOutboundCallRequest(id: string): OutboundCallRequest | undefined {
    const row = this.#database.prepare(`SELECT id,family_id,subject_person_id,status,attempt_count,max_attempts,twilio_call_sid
      FROM outbound_call_requests WHERE id=?`).get(id) as { id: string; family_id: string; subject_person_id: string; status: OutboundCallStatus; attempt_count: number; max_attempts: number; twilio_call_sid: string | null } | undefined;
    return row ? { id: row.id, familyId: row.family_id, subjectId: row.subject_person_id, status: row.status, attemptCount: row.attempt_count, maxAttempts: row.max_attempts, twilioCallSid: row.twilio_call_sid } : undefined;
  }

  countActiveOutboundCalls(): number {
    return (this.#database.prepare("SELECT COUNT(*) count FROM outbound_call_requests WHERE status IN ('pending','dialing','ringing','answered')").get() as { count: number }).count;
  }

  getActiveOutboundCallForSubject(familyId: string, subjectId: string): OutboundCallRequest | undefined {
    const row = this.#database.prepare(`SELECT id FROM outbound_call_requests WHERE family_id=? AND subject_person_id=?
      AND status IN ('pending','dialing','ringing','answered') LIMIT 1`).get(familyId, subjectId) as { id: string } | undefined;
    return row ? this.getOutboundCallRequest(row.id) : undefined;
  }

  beginOutboundDial(id: string): OutboundCallRequest | undefined {
    this.#database.prepare(`UPDATE outbound_call_requests SET status='dialing',attempt_count=attempt_count+1,updated_at=?
      WHERE id=? AND status='pending' AND attempt_count<max_attempts`).run(new Date().toISOString(), id);
    return this.getOutboundCallRequest(id);
  }

  attachOutboundTwilioCall(id: string, sid: string): OutboundCallRequest | undefined {
    this.#database.prepare("UPDATE outbound_call_requests SET twilio_call_sid=?,updated_at=? WHERE id=? AND status='dialing'")
      .run(sid, new Date().toISOString(), id);
    return this.getOutboundCallRequest(id);
  }

  failOutboundCall(id: string, errorCode: string): void {
    this.#database.prepare("UPDATE outbound_call_requests SET status='failed',last_error_code=?,updated_at=? WHERE id=? AND status IN ('pending','dialing','ringing','answered')")
      .run(errorCode, new Date().toISOString(), id);
  }

  applyOutboundCallStatus(input: { id: string; status: Exclude<OutboundCallStatus, "pending" | "dialing">; twilioCallSid?: string }): OutboundCallRequest | undefined {
    const current = this.getOutboundCallRequest(input.id);
    if (!current || !validOutboundTransition(current.status, input.status)) return current;
    if (input.twilioCallSid && current.twilioCallSid && input.twilioCallSid !== current.twilioCallSid) return current;
    this.#database.prepare("UPDATE outbound_call_requests SET status=?,twilio_call_sid=COALESCE(twilio_call_sid,?),updated_at=? WHERE id=?")
      .run(input.status, input.twilioCallSid ?? null, new Date().toISOString(), input.id);
    return this.getOutboundCallRequest(input.id);
  }

  generatePublicTrends(now = new Date(), minimumFamilies = 10): PublicTrend[] {
    const rows = this.#database.prepare(`SELECT a.call_id,a.analysis_json,a.analyzed_at,o.family_id FROM conversation_analyses a JOIN conversation_owners o ON o.conversation_id=a.call_id WHERE a.analyzed_at>=? AND a.analyzed_at<=?`)
      .all(new Date(now.getTime() - 60 * 86_400_000).toISOString(), now.toISOString()) as Array<{ call_id: string; analysis_json: string; analyzed_at: string; family_id: string }>;
    const categories = ["meal", "sleep", "outing", "mood", "activity"] as const; const output: PublicTrend[] = [];
    for (const [period, days] of [["7d", 7], ["30d", 30]] as const) {
      const start = new Date(now.getTime() - days * 86_400_000).toISOString(); const total = new Set<string>(); const counts = new Map<string, Set<string>>();
      for (const row of rows) {
        if (row.analyzed_at < start) continue;
        const analysis = transcriptAnalysisSchema.parse(JSON.parse(this.#reveal("conversation_analyses", "analysis_json", row.call_id, row.analysis_json)));
        total.add(row.family_id);
        for (const category of categories) { const value = analysis.dailyState[category]; if (value.status !== "unknown" && value.summary && value.evidence.length) { const set = counts.get(category) ?? new Set<string>(); set.add(row.family_id); counts.set(category, set); } }
      }
      this.#database.prepare("DELETE FROM public_trends WHERE period=?").run(period);
      for (const category of categories) { const familyCount = counts.get(category)?.size ?? 0; if (familyCount < minimumFamilies) continue; const trend = { category, period, familyCount, totalFamilyCount: total.size, share: total.size ? familyCount / total.size : 0, generatedAt: now.toISOString() }; output.push(trend); this.#database.prepare("INSERT INTO public_trends VALUES (?,?,?,?,?,?)").run(category, period, familyCount, total.size, trend.share, trend.generatedAt); }
    }
    return output;
  }

  listPublicTrends(period: "7d" | "30d"): PublicTrend[] {
    return (this.#database.prepare("SELECT category,period,family_count,total_family_count,share,generated_at FROM public_trends WHERE period=? ORDER BY category").all(period) as Array<{ category: PublicTrend["category"]; period: PublicTrend["period"]; family_count: number; total_family_count: number; share: number; generated_at: string }>).map((row) => ({ category: row.category, period: row.period, familyCount: row.family_count, totalFamilyCount: row.total_family_count, share: row.share, generatedAt: row.generated_at }));
  }

  syncIdentityBinding(input: {
    googleSubject: string;
    familyId: string;
    viewerPersonId: string;
    subjectPersonId: string;
    phoneNumber: string;
  }): void {
    this.#database.transaction(() => {
      this.registerFamilyMember({ familyId: input.familyId, personId: input.viewerPersonId, role: "child" });
      this.registerFamilyMember({ familyId: input.familyId, personId: input.subjectPersonId, role: "senior" });
      this.linkGoogleUser({ googleSubject: input.googleSubject, familyId: input.familyId, viewerPersonId: input.viewerPersonId });
      this.registerPhoneSubject({ phoneNumber: input.phoneNumber, familyId: input.familyId, subjectPersonId: input.subjectPersonId });
    })();
  }

  save(input: { callId: string; familyId: string; subjectId: string; transcript: string; analysis: TranscriptAnalysis }): void {
    const analysis = transcriptAnalysisSchema.parse(input.analysis);
    const persistedSummary = buildPersistedConversationSummary(analysis);
    this.#database.transaction(() => {
      const subject = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?").get(input.familyId, input.subjectId) as { role: string } | undefined;
      if (subject?.role !== "senior") throw new Error("conversation subject must be the senior member of the family");
      this.#database.prepare(`INSERT INTO conversations(id,subject_id,status,analyzed_at) VALUES (@id,@subjectId,@status,@analyzedAt)
        ON CONFLICT(id) DO UPDATE SET subject_id=excluded.subject_id,status=excluded.status,analyzed_at=excluded.analyzed_at,updated_at=CURRENT_TIMESTAMP`).run({ id: input.callId, subjectId: input.subjectId, status: analysis.status, analyzedAt: analysis.analysisMetadata.analyzedAt });
      this.#database.prepare(`INSERT INTO conversation_owners(conversation_id,family_id,subject_person_id) VALUES (?,?,?)
        ON CONFLICT(conversation_id) DO UPDATE SET family_id=excluded.family_id,subject_person_id=excluded.subject_person_id`).run(input.callId, input.familyId, input.subjectId);
      this.#database.prepare("DELETE FROM transcripts WHERE conversation_id=?").run(input.callId);
      this.#database.prepare(`INSERT INTO conversation_analyses(call_id,transcript,analysis_json,analyzed_at) VALUES (@callId,@transcript,@json,@analyzedAt)
        ON CONFLICT(call_id) DO UPDATE SET transcript=excluded.transcript,analysis_json=excluded.analysis_json,analyzed_at=excluded.analyzed_at,updated_at=CURRENT_TIMESTAMP`).run({
        callId: input.callId,
        transcript: this.#protect("conversation_analyses", "transcript", input.callId, persistedSummary),
        json: this.#protect("conversation_analyses", "analysis_json", input.callId, JSON.stringify(analysis)),
        analyzedAt: analysis.analysisMetadata.analyzedAt,
      });
      this.#replaceJson("daily_states", "state_json", input.callId, analysis.dailyState);
      this.#replaceJson("baselines", "baseline_json", input.callId, { info: analysis.baselineInfo, changes: analysis.baselineChanges });
      this.#database.prepare("DELETE FROM memories WHERE conversation_id=?").run(input.callId);
      this.#database.prepare("DELETE FROM family_notifications WHERE conversation_id=? AND status='pending'").run(input.callId);
      for (const note of analysis.conversationNotes) {
        const memoryId = randomUUID();
        this.#database.prepare(`INSERT INTO memories(id,conversation_id,subject_id,category,summary,sensitivity,sharing_scope,approval_required,evidence_json)
          VALUES (@id,@conversationId,@subjectId,@category,@summary,@sensitivity,@sharingScope,@approvalRequired,@evidenceJson)`).run({
          id: memoryId,
          conversationId: input.callId,
          subjectId: input.subjectId,
          category: note.category,
          summary: this.#protect("memories", "summary", memoryId, note.summary),
          sensitivity: note.sensitivity,
          sharingScope: note.sharingScope,
          approvalRequired: note.approvalRequired ? 1 : 0,
          evidenceJson: this.#protect("memories", "evidence_json", memoryId, JSON.stringify(note.evidence)),
        });
      }
      this.#enqueueNotifications(input.callId, input.subjectId, analysis, input.transcript);
    })();
  }

  #replaceJson(table: "daily_states" | "baselines", column: "state_json" | "baseline_json", conversationId: string, value: unknown): void {
    this.#database.prepare(`INSERT INTO ${table}(conversation_id,${column}) VALUES (?,?) ON CONFLICT(conversation_id) DO UPDATE SET ${column}=excluded.${column}`).run(
      conversationId,
      this.#protect(table, column, conversationId, JSON.stringify(value)),
    );
  }

  #enqueueNotifications(conversationId: string, subjectId: string, analysis: TranscriptAnalysis, transcript: string): void {
    if (/(?:家族|息子|娘|子ども|子供|誰にも)?(?:に(?:は|も)?)?(?:言わ|話さ|伝え|知らせ|共有し)(?:ないで|んといて|ないでね|ないでください)|(?:内緒|秘密)(?:にして|にしといて|でお願い)/u.test(transcript.normalize("NFKC"))) return;
    const candidates: Record<string, unknown>[] = [
      ...analysis.shareCandidates.map((item) => ({ kind: "share_candidate", ...item })),
      ...analysis.conversationNotes.filter((item) => item.sharingScope === "family_candidate").map((item) => ({ kind: "memory_candidate", category: item.category, summary: item.summary, approvalRequired: item.approvalRequired })),
    ];
    for (const candidate of candidates) {
      const eventId = randomUUID();
      this.#database.prepare(`INSERT INTO family_notifications(event_id,subject_id,conversation_id,event_type,payload_json,created_at) VALUES (?, ?, ?, 'family.notification.created.v1', ?, ?)`)
        .run(
          eventId,
          subjectId,
          conversationId,
          this.#protect("family_notifications", "payload_json", eventId, JSON.stringify(candidate)),
          new Date().toISOString(),
        );
    }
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
    return this.#database.prepare(`UPDATE family_notifications SET status='delivered',delivered_at=?
      WHERE event_id=? AND status='pending' AND conversation_id IN
        (SELECT conversation_id FROM conversation_owners WHERE family_id=?)`).run(new Date().toISOString(), eventId, familyId).changes === 1;
  }
  #assertChildMembership(familyId: string, personId: string): void {
    const member = this.#database.prepare("SELECT role FROM family_members WHERE family_id=? AND person_id=?").get(familyId, personId) as { role: string } | undefined;
    if (member?.role !== "child") throw new Error("family access denied");
  }
  countUnprotectedSensitiveValues(): number {
    let count = 0;
    this.#forEachSensitiveValue((_table, _column, _id, value) => {
      if (!this.#cipher.isProtected(value)) count += 1;
    });
    return count;
  }

  reencryptSensitiveData(): number {
    if (!this.#cipher.encryptionEnabled) {
      throw new SensitiveDataIntegrityError();
    }
    let count = 0;
    this.#database.transaction(() => {
      this.#forEachSensitiveValue((table, column, id, value) => {
        if (this.#cipher.isProtected(value)) return;
        const protectedValue = this.#protect(
          table,
          column,
          id,
          this.#cipher.reveal(value, this.#context(table, column, id)),
        );
        this.#database.prepare(
          `UPDATE ${table} SET ${column} = ? WHERE ${this.#keyColumn(table)} = ?`,
        ).run(protectedValue, id);
        count += 1;
      });
    })();
    return count;
  }

  #deserialize(row: AnalysisRow): StoredAnalysis {
    return {
      callId: row.call_id,
      transcript: this.#reveal("conversation_analyses", "transcript", row.call_id, row.transcript),
      analysis: transcriptAnalysisSchema.parse(JSON.parse(
        this.#reveal("conversation_analyses", "analysis_json", row.call_id, row.analysis_json),
      )),
      analyzedAt: row.analyzed_at,
    };
  }

  #notification(row: NotificationRow): FamilyNotification {
    return {
      eventId: row.event_id,
      eventType: "family.notification.created.v1",
      subjectId: row.subject_id,
      conversationId: row.conversation_id,
      payload: JSON.parse(this.#reveal(
        "family_notifications",
        "payload_json",
        row.event_id,
        row.payload_json,
      )) as Record<string, unknown>,
      status: row.status as "pending" | "delivered",
      createdAt: row.created_at,
      deliveredAt: row.delivered_at,
    };
  }

  #protect(table: string, column: string, id: string, value: string): string {
    return this.#cipher.protect(value, this.#context(table, column, id));
  }

  #reveal(table: string, column: string, id: string, value: string): string {
    return this.#cipher.reveal(value, this.#context(table, column, id));
  }

  #context(table: string, column: string, id: string): string {
    return `${table}.${column}:${id}`;
  }

  #keyColumn(table: string): string {
    const spec = sensitiveColumns.find((item) => item.table === table);
    if (!spec) throw new SensitiveDataIntegrityError();
    return spec.key;
  }

  #forEachSensitiveValue(
    visitor: (table: string, column: string, id: string, value: string) => void,
  ): void {
    for (const spec of sensitiveColumns) {
      const rows = this.#database.prepare(
        `SELECT ${spec.key}, ${spec.columns.join(", ")} FROM ${spec.table}`,
      ).all() as Array<Record<string, string>>;
      for (const row of rows) {
        const id = row[spec.key];
        if (typeof id !== "string") continue;
        for (const column of spec.columns) {
          const value = row[column];
          if (typeof value === "string") visitor(spec.table, column, id, value);
        }
      }
    }
  }

  #assertReadableSensitiveData(): void {
    this.#forEachSensitiveValue((table, column, id, value) => {
      if (this.#cipher.isProtected(value)) {
        this.#reveal(table, column, id, value);
      } else if (!this.#cipher.acceptsLegacyPlaintext) {
        throw new SensitiveDataIntegrityError();
      }
    });
  }
  close(): void { this.#database.close(); }
}

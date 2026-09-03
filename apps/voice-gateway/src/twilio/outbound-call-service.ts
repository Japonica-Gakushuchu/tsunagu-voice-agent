import type { AnalysisStore, OutboundCallRequest, OutboundCallStatus } from "../analysis/analysis-store.js";
import type { CallSessionRegistry } from "../call/session-registry.js";

export interface TwilioCallsApi {
  create(input: { to: string; from: string; url: string; method: "POST"; statusCallback: string; statusCallbackMethod: "POST"; statusCallbackEvent: readonly string[] }): Promise<{ sid: string }>;
}
export type OutboundCallResult = { accepted: true; request: OutboundCallRequest } | { accepted: false; reason: "disabled" | "contact_missing" | "opted_out" | "outside_allowed_hours" | "duplicate" | "concurrency_limit" | "twilio_failed" | "invalid_configuration" };

export class OutboundCallService {
  constructor(private readonly dependencies: {
    store: AnalysisStore; sessions: CallSessionRegistry; twilio: TwilioCallsApi;
    config: { enabled: boolean; publicBaseUrl: string; fromNumber: string; maxConcurrent: number; maxAttempts: number; timezone: string; allowedStartHour: number; allowedEndHour: number };
    now?: () => Date;
  }) {}

  async start(input: { familyId: string; subjectId: string }): Promise<OutboundCallResult> {
    const { store, sessions, twilio, config } = this.dependencies;
    if (!config.enabled) return { accepted: false, reason: "disabled" };
    if (!/^\+[1-9]\d{7,14}$/.test(config.fromNumber) || config.maxConcurrent < 1 || config.maxAttempts < 1) return { accepted: false, reason: "invalid_configuration" };
    if (store.isOutboundCallOptedOut(input.familyId, input.subjectId)) return { accepted: false, reason: "opted_out" };
    const now = (this.dependencies.now ?? (() => new Date()))();
    try {
      const hour = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: config.timezone }).format(now));
      if (hour < config.allowedStartHour || hour >= config.allowedEndHour) return { accepted: false, reason: "outside_allowed_hours" };
    } catch { return { accepted: false, reason: "invalid_configuration" }; }
    if (store.countActiveOutboundCalls() >= config.maxConcurrent) return { accepted: false, reason: "concurrency_limit" };
    if (store.getActiveOutboundCallForSubject(input.familyId, input.subjectId)) return { accepted: false, reason: "duplicate" };
    const phoneNumber = store.resolveSubjectPhone(input.familyId, input.subjectId);
    if (!phoneNumber) return { accepted: false, reason: "contact_missing" };
    const subject = { family_id: input.familyId, person_id: input.subjectId };
    const session = sessions.createOutbound(subject);
    try {
      store.createOutboundCallRequest({ id: session.id, ...input, maxAttempts: config.maxAttempts });
      store.beginOutboundDial(session.id);
      const voiceUrl = new URL("/v1/twilio/voice", config.publicBaseUrl); voiceUrl.searchParams.set("session", session.id);
      const callback = new URL("/v1/twilio/call-status", config.publicBaseUrl); callback.searchParams.set("session", session.id);
      const created = await twilio.create({ to: phoneNumber, from: config.fromNumber, url: voiceUrl.toString(), method: "POST", statusCallback: callback.toString(), statusCallbackMethod: "POST", statusCallbackEvent: ["initiated", "ringing", "answered", "completed", "busy", "no-answer", "failed", "canceled"] });
      return { accepted: true, request: store.attachOutboundTwilioCall(session.id, created.sid)! };
    } catch {
      store.failOutboundCall(session.id, "twilio_create_failed"); sessions.delete(session.id);
      return { accepted: false, reason: "twilio_failed" };
    }
  }

  applyStatus(input: { sessionId: string; status: Exclude<OutboundCallStatus, "pending" | "dialing">; twilioCallSid: string }): OutboundCallRequest | undefined {
    return this.dependencies.store.applyOutboundCallStatus({ id: input.sessionId, status: input.status, twilioCallSid: input.twilioCallSid });
  }
}

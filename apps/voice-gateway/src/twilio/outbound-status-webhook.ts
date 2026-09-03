import type { FastifyInstance } from "fastify";
import type { AnalysisStore, OutboundCallStatus } from "../analysis/analysis-store.js";
import type { VoiceGatewayConfig } from "../config.js";
import { normalizeTwilioFormParameters, validateTwilioSignature } from "../security/twilio-signature.js";

const statuses: Record<string, Exclude<OutboundCallStatus, "pending" | "dialing"> | undefined> = {
  ringing: "ringing", answered: "answered", completed: "completed", busy: "failed", "no-answer": "no_answer", failed: "failed", canceled: "failed",
};
export async function registerOutboundStatusWebhook(app: FastifyInstance, input: { config: VoiceGatewayConfig; store: AnalysisStore }): Promise<void> {
  app.post("/v1/twilio/call-status", async (request, reply) => {
    const parameters = normalizeTwilioFormParameters(request.body);
    const signature = typeof request.headers["x-twilio-signature"] === "string" ? request.headers["x-twilio-signature"] : undefined;
    if (!parameters || !validateTwilioSignature({ authToken: input.config.twilioAuthToken, signature, url: `${input.config.publicBaseUrl}${request.url}`, parameters })) return reply.code(401).send("Unauthorized");
    const sessionId = new URL(request.url, "http://localhost").searchParams.get("session");
    const status = parameters.CallStatus ? statuses[parameters.CallStatus] : undefined;
    if (!sessionId || !status || !parameters.CallSid) return reply.code(400).send("Invalid request");
    const call = input.store.getOutboundCallRequest(sessionId);
    if (!call || (call.twilioCallSid && call.twilioCallSid !== parameters.CallSid)) return reply.code(404).send("Not Found");
    input.store.applyOutboundCallStatus({ id: sessionId, status, twilioCallSid: parameters.CallSid });
    return reply.code(204).send();
  });
}

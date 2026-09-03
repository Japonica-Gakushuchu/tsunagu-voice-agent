import type { FastifyInstance } from "fastify";
import twilio from "twilio";

import type { VoiceGatewayConfig } from "../config.js";
import type { CallSessionRegistry } from "../call/session-registry.js";
import { PhoneNumberAllowlist } from "../security/phone-allowlist.js";
import {
  normalizeTwilioFormParameters,
  validateTwilioSignature,
} from "../security/twilio-signature.js";
import { createTwilioMediaStreamUrl } from "./media-stream-url.js";
import type { SubjectIdentityV1 } from "../../../../packages/contracts/src/subject-identity-v1.js";

export interface PhoneSubjectResolver {
  resolvePhoneSubject(phoneNumber: string): SubjectIdentityV1 | undefined | Promise<SubjectIdentityV1 | undefined>;
}

export const TWILIO_VOICE_WEBHOOK_PATH = "/v1/twilio/voice";

const AI_DISCLOSURE = "ミモリアAIとの会話です。";
const SAFE_ENDING = "それでは、また。";

export async function registerTwilioVoiceWebhook(
  app: FastifyInstance,
  input: {
    config: VoiceGatewayConfig;
    sessions: CallSessionRegistry;
    subjectResolver?: PhoneSubjectResolver;
  },
): Promise<void> {
  const allowlist = new PhoneNumberAllowlist(input.config.allowedPhoneNumbers);

  app.post(TWILIO_VOICE_WEBHOOK_PATH, async (request, reply) => {
    const parameters = normalizeTwilioFormParameters(request.body);
    const signatureHeader = request.headers["x-twilio-signature"];
    const signature =
      typeof signatureHeader === "string" ? signatureHeader : undefined;
    const webhookUrl = `${input.config.publicBaseUrl}${request.url}`;

    if (
      parameters === undefined ||
      !validateTwilioSignature({
        authToken: input.config.twilioAuthToken,
        signature,
        url: webhookUrl,
        parameters,
      })
    ) {
      return reply.code(401).type("text/plain").send("Unauthorized");
    }

    const direction = parameters.Direction?.startsWith("outbound")
      ? "outbound"
      : "inbound";
    const participantNumber =
      direction === "outbound" ? parameters.To : parameters.From;
    if (!allowlist.allows(participantNumber)) {
      return reply.code(403).type("text/plain").send("Forbidden");
    }
    const subject = participantNumber === undefined
      ? undefined
      : input.config.participantIdentities.get(participantNumber)
        ?? await input.subjectResolver?.resolvePhoneSubject(participantNumber);
    if (input.config.postCallAnalysisEnabled && subject === undefined) {
      return reply.code(403).type("text/plain").send("Forbidden");
    }

    const session =
      direction === "outbound"
        ? input.sessions.createOutbound(subject)
        : input.sessions.createInbound(subject);
    session.stateMachine.transition("validate_webhook");
    session.stateMachine.transition("request_stream");

    const response = new twilio.twiml.VoiceResponse();
    response.say({ language: "ja-JP" }, AI_DISCLOSURE);
    const connect = response.connect();
    const stream = connect.stream({
      url: createTwilioMediaStreamUrl(input.config.publicBaseUrl),
    });
    stream.parameter({ name: "callSessionId", value: session.id });
    response.say({ language: "ja-JP" }, SAFE_ENDING);
    response.hangup();

    return reply.code(200).type("text/xml").send(response.toString());
  });
}

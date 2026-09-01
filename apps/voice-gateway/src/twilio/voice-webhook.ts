import type { FastifyInstance } from "fastify";
import twilio from "twilio";

import type { VoiceGatewayConfig } from "../config.js";
import type { InboundIdentity } from "../analysis/analysis-store.js";
import type { CallSessionRegistry } from "../call/session-registry.js";
import { PhoneNumberAllowlist } from "../security/phone-allowlist.js";
import {
  normalizeTwilioFormParameters,
  validateTwilioSignature,
} from "../security/twilio-signature.js";
import { createTwilioMediaStreamUrl } from "./media-stream-url.js";

export const TWILIO_VOICE_WEBHOOK_PATH = "/v1/twilio/voice";

const AI_DISCLOSURE =
  "この電話は、つなぐAIとの会話です。医療診断や緊急通報を行うサービスではありません。";
const SAFE_ENDING = "接続を終了します。ご利用ありがとうございました。";

export async function registerTwilioVoiceWebhook(
  app: FastifyInstance,
  input: {
    config: VoiceGatewayConfig;
    sessions: CallSessionRegistry;
    identityResolver?: (phoneNumber: string) => InboundIdentity | undefined;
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

    const caller = parameters.From;
    if (typeof caller !== "string" || !allowlist.allows(caller)) {
      return reply.code(403).type("text/plain").send("Forbidden");
    }

    const identity = input.identityResolver?.(caller);
    if (input.identityResolver && !identity) {
      return reply.code(403).type("text/plain").send("Forbidden");
    }
    const session = input.sessions.createInbound(identity);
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

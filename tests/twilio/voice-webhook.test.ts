import twilio from "twilio";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { CallSessionRegistry } from "../../apps/voice-gateway/src/call/session-registry.js";
import { buildVoiceGateway } from "../../apps/voice-gateway/src/server.js";
import { TWILIO_VOICE_WEBHOOK_PATH } from "../../apps/voice-gateway/src/twilio/voice-webhook.js";
import { createTestConfig } from "../helpers/test-config.js";
import { AnalysisStore } from "../../apps/voice-gateway/src/analysis/analysis-store.js";
import { createPlaintextTestCipher } from "../helpers/test-cipher.js";

describe("Twilio voice webhook", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it("rejects an invalid signature before creating a call session", async () => {
    const config = createTestConfig();
    const sessions = new CallSessionRegistry();
    app = await buildVoiceGateway(config, { sessions });

    const response = await app.inject({
      method: "POST",
      url: TWILIO_VOICE_WEBHOOK_PATH,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": "invalid-signature",
      },
      payload: new URLSearchParams({ From: "+815000000001" }).toString(),
    });

    expect(response.statusCode).toBe(401);
    expect(sessions.size).toBe(0);
  });

  it("rejects an allowlist-external caller with a valid signature", async () => {
    const config = createTestConfig();
    const sessions = new CallSessionRegistry();
    app = await buildVoiceGateway(config, { sessions });
    const parameters = { From: "+815000000002" };
    const signature = twilio.getExpectedTwilioSignature(
      config.twilioAuthToken,
      `${config.publicBaseUrl}${TWILIO_VOICE_WEBHOOK_PATH}`,
      parameters,
    );

    const response = await app.inject({
      method: "POST",
      url: TWILIO_VOICE_WEBHOOK_PATH,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature,
      },
      payload: new URLSearchParams(parameters).toString(),
    });

    expect(response.statusCode).toBe(403);
    expect(sessions.size).toBe(0);
  });

  it("returns AI disclosure and a bidirectional Connect Stream for an allowed caller", async () => {
    const config = createTestConfig();
    const sessions = new CallSessionRegistry();
    app = await buildVoiceGateway(config, { sessions });
    const parameters = { From: "+815000000001" };
    const signature = twilio.getExpectedTwilioSignature(
      config.twilioAuthToken,
      `${config.publicBaseUrl}${TWILIO_VOICE_WEBHOOK_PATH}`,
      parameters,
    );

    const response = await app.inject({
      method: "POST",
      url: TWILIO_VOICE_WEBHOOK_PATH,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature,
      },
      payload: new URLSearchParams(parameters).toString(),
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/xml");
    expect(response.body).toContain("ミモリアAIとの会話です");
    expect(response.body).not.toContain("医療診断や緊急通報");
    expect(response.body).toContain("<Connect>");
    expect(response.body).toContain(
      '<Stream url="wss://voice.example.test/v1/twilio/media-stream">',
    );
    expect(response.body).toContain("それでは、また");
    expect(sessions.size).toBe(1);
  });

  it("attaches the caller-specific family person to the call session", async () => {
    const config = createTestConfig();
    const subject = {
      family_id: "00000000-0000-4000-8000-000000000010",
      person_id: "00000000-0000-4000-8000-000000000011",
    };
    config.postCallAnalysisEnabled = true;
    config.participantIdentities = new Map([["+815000000001", subject]]);
    const sessions = new CallSessionRegistry();
    app = await buildVoiceGateway(config, { sessions });
    const parameters = { From: "+815000000001" };
    const signature = twilio.getExpectedTwilioSignature(
      config.twilioAuthToken,
      `${config.publicBaseUrl}${TWILIO_VOICE_WEBHOOK_PATH}`,
      parameters,
    );

    const response = await app.inject({
      method: "POST",
      url: TWILIO_VOICE_WEBHOOK_PATH,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature,
      },
      payload: new URLSearchParams(parameters).toString(),
    });

    expect(response.statusCode).toBe(200);
    const sessionId = response.body.match(/value="([0-9a-f-]{36})"/)?.[1];
    expect(sessions.claim(sessionId ?? "")?.subject).toEqual(subject);
  });

  it("automatically resolves a registered phone without the JSON participant map", async () => {
    const config = createTestConfig();
    config.postCallAnalysisEnabled = true;
    const store = new AnalysisStore(":memory:", { cipher: createPlaintextTestCipher() });
    store.registerFamilyMember({ familyId: "family-db", personId: "senior-db", role: "senior" });
    store.registerPhoneSubject({
      phoneNumber: "+815000000001",
      familyId: "family-db",
      subjectPersonId: "senior-db",
    });
    const sessions = new CallSessionRegistry();
    app = await buildVoiceGateway(config, { sessions, analysisStore: store });
    const parameters = { From: "+815000000001" };
    const signature = twilio.getExpectedTwilioSignature(
      config.twilioAuthToken,
      `${config.publicBaseUrl}${TWILIO_VOICE_WEBHOOK_PATH}`,
      parameters,
    );
    const response = await app.inject({
      method: "POST",
      url: TWILIO_VOICE_WEBHOOK_PATH,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature,
      },
      payload: new URLSearchParams(parameters).toString(),
    });

    expect(response.statusCode).toBe(200);
    const sessionId = response.body.match(/value="([0-9a-f-]{36})"/)?.[1];
    expect(sessions.claim(sessionId ?? "")?.subject).toEqual({
      family_id: "family-db",
      person_id: "senior-db",
    });
    await app.close();
    app = undefined;
    store.close();
  });

  it("allows a signed outbound call only when its destination is allowlisted", async () => {
    const config = createTestConfig();
    const sessions = new CallSessionRegistry();
    app = await buildVoiceGateway(config, { sessions });
    const parameters = {
      From: "+15005550006",
      To: "+815000000001",
      Direction: "outbound-api",
    };
    const signature = twilio.getExpectedTwilioSignature(
      config.twilioAuthToken,
      `${config.publicBaseUrl}${TWILIO_VOICE_WEBHOOK_PATH}`,
      parameters,
    );

    const response = await app.inject({
      method: "POST",
      url: TWILIO_VOICE_WEBHOOK_PATH,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature,
      },
      payload: new URLSearchParams(parameters).toString(),
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("<Connect>");
    expect(sessions.size).toBe(1);
    const sessionId = response.body.match(/value="([0-9a-f-]{36})"/)?.[1];
    expect(sessionId).toBeDefined();
    const session = sessions.claim(sessionId ?? "");
    expect(session?.direction).toBe("outbound");
  });

  it("rejects a signed outbound call to a destination outside the allowlist", async () => {
    const config = createTestConfig();
    const sessions = new CallSessionRegistry();
    app = await buildVoiceGateway(config, { sessions });
    const parameters = {
      From: "+15005550006",
      To: "+815000000002",
      Direction: "outbound-api",
    };
    const signature = twilio.getExpectedTwilioSignature(
      config.twilioAuthToken,
      `${config.publicBaseUrl}${TWILIO_VOICE_WEBHOOK_PATH}`,
      parameters,
    );

    const response = await app.inject({
      method: "POST",
      url: TWILIO_VOICE_WEBHOOK_PATH,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature,
      },
      payload: new URLSearchParams(parameters).toString(),
    });

    expect(response.statusCode).toBe(403);
    expect(sessions.size).toBe(0);
  });
});

import twilio from "twilio";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CallSessionRegistry } from "../../apps/voice-gateway/src/call/session-registry.js";
import type { SafeLogger } from "../../apps/voice-gateway/src/observability/safe-logger.js";
import type { RealtimeProviderSession } from "../../apps/voice-gateway/src/providers/realtime-provider.js";
import { buildVoiceGateway } from "../../apps/voice-gateway/src/server.js";
import {
  createTwilioMediaStreamUrl,
  TWILIO_MEDIA_STREAM_PATH,
} from "../../apps/voice-gateway/src/twilio/media-stream-url.js";
import { createTestConfig } from "../helpers/test-config.js";

class FakeProvider implements RealtimeProviderSession {
  readonly connect = vi.fn(async () => undefined);
  readonly startConversation = vi.fn();
  readonly requestResponse = vi.fn(() => true);
  readonly requestBackchannel = vi.fn(() => true);
  readonly activateClosing = vi.fn();
  readonly resumeConversation = vi.fn();
  readonly appendInputAudio = vi.fn();
  readonly cancelResponse = vi.fn();
  readonly close = vi.fn();

  onEvent(): () => void {
    return () => undefined;
  }
}

function createRequestedSession(sessions: CallSessionRegistry) {
  const session = sessions.createInbound();
  session.stateMachine.transition("validate_webhook");
  session.stateMachine.transition("request_stream");
  return session;
}

describe("Twilio Media Stream WebSocket handshake", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it("accepts a signature for the exact public WSS URL without trusting Host", async () => {
    const config = createTestConfig();
    const sessions = new CallSessionRegistry();
    const session = createRequestedSession(sessions);
    const provider = new FakeProvider();
    const providerFactory = vi.fn(() => provider);
    const signature = twilio.getExpectedTwilioSignature(
      config.twilioAuthToken,
      createTwilioMediaStreamUrl(config.publicBaseUrl),
      {},
    );
    app = await buildVoiceGateway(config, { sessions, providerFactory });
    await app.ready();

    const socket = await app.injectWS(TWILIO_MEDIA_STREAM_PATH, {
      headers: {
        host: "untrusted-proxy.example.test",
        "x-twilio-signature": signature,
      },
    });
    socket.send(
      JSON.stringify({
        event: "start",
        streamSid: "MZtest",
        start: { customParameters: { callSessionId: session.id } },
      }),
    );
    await vi.waitFor(() => expect(provider.connect).toHaveBeenCalledOnce());

    expect(providerFactory).toHaveBeenCalledOnce();
    socket.terminate();
  });

  it("rejects a missing signature before claiming the session", async () => {
    const config = createTestConfig();
    const sessions = new CallSessionRegistry();
    const session = createRequestedSession(sessions);
    const providerFactory = vi.fn(() => new FakeProvider());
    app = await buildVoiceGateway(config, { sessions, providerFactory });
    await app.ready();

    await expect(app.injectWS(TWILIO_MEDIA_STREAM_PATH)).rejects.toThrow(/401/);

    expect(providerFactory).not.toHaveBeenCalled();
    expect(sessions.claim(session.id)).toBe(session);
  });

  it("rejects an invalid signature without logging restricted data", async () => {
    const config = createTestConfig();
    const sessions = new CallSessionRegistry();
    const session = createRequestedSession(sessions);
    const providerFactory = vi.fn(() => new FakeProvider());
    const logger: SafeLogger = {
      info: vi.fn(),
      error: vi.fn(),
    };
    const restrictedSignature = "restricted-signature-value";
    app = await buildVoiceGateway(config, { sessions, providerFactory, logger });
    await app.ready();

    await expect(
      app.injectWS(TWILIO_MEDIA_STREAM_PATH, {
        headers: { "x-twilio-signature": restrictedSignature },
      }),
    ).rejects.toThrow(/401/);

    const serializedLogs = JSON.stringify(vi.mocked(logger.error).mock.calls);
    expect(serializedLogs).not.toContain(restrictedSignature);
    expect(serializedLogs).not.toContain(config.publicBaseUrl);
    expect(serializedLogs).not.toContain("?");
    expect(providerFactory).not.toHaveBeenCalled();
    expect(sessions.claim(session.id)).toBe(session);
  });

  it("rejects a signature generated for a different public URL", async () => {
    const config = createTestConfig();
    const sessions = new CallSessionRegistry();
    const session = createRequestedSession(sessions);
    const providerFactory = vi.fn(() => new FakeProvider());
    const mismatchedSignature = twilio.getExpectedTwilioSignature(
      config.twilioAuthToken,
      "wss://different.example.test/v1/twilio/media-stream",
      {},
    );
    app = await buildVoiceGateway(config, { sessions, providerFactory });
    await app.ready();

    await expect(
      app.injectWS(TWILIO_MEDIA_STREAM_PATH, {
        headers: { "x-twilio-signature": mismatchedSignature },
      }),
    ).rejects.toThrow(/401/);

    expect(providerFactory).not.toHaveBeenCalled();
    expect(sessions.claim(session.id)).toBe(session);
  });
});

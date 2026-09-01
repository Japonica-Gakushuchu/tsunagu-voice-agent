import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEVICE_AUTH_PROTOCOL_PREFIX,
  DEVICE_MEDIA_STREAM_PATH,
  DEVICE_WEBSOCKET_PROTOCOL,
} from "../../apps/voice-gateway/src/device/device-messages.js";
import type { SafeLogger } from "../../apps/voice-gateway/src/observability/safe-logger.js";
import type {
  ManualTurnRealtimeProviderSession,
} from "../../apps/voice-gateway/src/providers/realtime-provider.js";
import { buildVoiceGateway } from "../../apps/voice-gateway/src/server.js";
import { createTestConfig } from "../helpers/test-config.js";

class FakeDeviceProvider implements ManualTurnRealtimeProviderSession {
  readonly connect = vi.fn(async () => undefined);
  readonly startConversation = vi.fn();
  readonly requestResponse = vi.fn(() => true);
  readonly requestBackchannel = vi.fn(() => true);
  readonly activateClosing = vi.fn();
  readonly resumeConversation = vi.fn();
  readonly appendInputAudio = vi.fn(() => true);
  readonly commitInputAudio = vi.fn(() => true);
  readonly requestManualResponse = vi.fn(() => true);
  readonly cancelResponse = vi.fn();
  readonly close = vi.fn();
  onEvent(): () => void { return () => undefined; }
}

describe("Device Media Stream WebSocket handshake", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  it("accepts the CoreS3 bearer token", async () => {
    const config = createTestConfig();
    const provider = new FakeDeviceProvider();
    app = await buildVoiceGateway(config, {
      deviceProviderFactory: () => provider,
    });
    await app.ready();

    const socket = await app.injectWS(DEVICE_MEDIA_STREAM_PATH, {
      headers: { authorization: `Bearer ${config.deviceAuthToken}` },
    });
    await vi.waitFor(() => expect(provider.connect).toHaveBeenCalledOnce());
    socket.terminate();
  });

  it("accepts browser authentication through WebSocket subprotocols", async () => {
    const config = createTestConfig();
    const provider = new FakeDeviceProvider();
    const encoded = Buffer.from(config.deviceAuthToken ?? "").toString("base64url");
    app = await buildVoiceGateway(config, {
      deviceProviderFactory: () => provider,
    });
    await app.ready();

    const socket = await app.injectWS(DEVICE_MEDIA_STREAM_PATH, {
      headers: {
        "sec-websocket-protocol":
          `${DEVICE_WEBSOCKET_PROTOCOL}, ${DEVICE_AUTH_PROTOCOL_PREFIX}${encoded}`,
      },
    });
    await vi.waitFor(() => expect(provider.connect).toHaveBeenCalledOnce());
    socket.terminate();
  });

  it("rejects invalid credentials without logging the supplied token", async () => {
    const config = createTestConfig();
    const providerFactory = vi.fn(() => new FakeDeviceProvider());
    const logger: SafeLogger = { info: vi.fn(), error: vi.fn() };
    const restrictedToken = "restricted-device-token-never-log";
    app = await buildVoiceGateway(config, {
      deviceProviderFactory: providerFactory,
      logger,
    });
    await app.ready();

    await expect(app.injectWS(DEVICE_MEDIA_STREAM_PATH, {
      headers: { authorization: `Bearer ${restrictedToken}` },
    })).rejects.toThrow(/401/);

    expect(providerFactory).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls))
      .not.toContain(restrictedToken);
  });
});

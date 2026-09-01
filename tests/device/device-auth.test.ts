import { describe, expect, it } from "vitest";

import { validateDeviceAuthorization } from "../../apps/voice-gateway/src/device/device-auth.js";
import {
  DEVICE_AUTH_PROTOCOL_PREFIX,
  DEVICE_WEBSOCKET_PROTOCOL,
} from "../../apps/voice-gateway/src/device/device-messages.js";

const token = "test-device-token-at-least-32-chars";

describe("validateDeviceAuthorization", () => {
  it("accepts a CoreS3 bearer token", () => {
    expect(validateDeviceAuthorization({
      expectedToken: token,
      authorization: `Bearer ${token}`,
      websocketProtocol: undefined,
    })).toBe(true);
  });

  it("accepts a browser-compatible WebSocket subprotocol token", () => {
    const encoded = Buffer.from(token).toString("base64url");
    expect(validateDeviceAuthorization({
      expectedToken: token,
      authorization: undefined,
      websocketProtocol:
        `${DEVICE_WEBSOCKET_PROTOCOL}, ${DEVICE_AUTH_PROTOCOL_PREFIX}${encoded}`,
    })).toBe(true);
  });

  it("fails closed when the token is missing or invalid", () => {
    expect(validateDeviceAuthorization({
      expectedToken: token,
      authorization: undefined,
      websocketProtocol: DEVICE_WEBSOCKET_PROTOCOL,
    })).toBe(false);
    expect(validateDeviceAuthorization({
      expectedToken: undefined,
      authorization: `Bearer ${token}`,
      websocketProtocol: undefined,
    })).toBe(false);
  });
});

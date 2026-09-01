import { timingSafeEqual } from "node:crypto";

import {
  DEVICE_AUTH_PROTOCOL_PREFIX,
  DEVICE_WEBSOCKET_PROTOCOL,
} from "./device-messages.js";

function equalSecret(expected: string, supplied: string | undefined): boolean {
  if (supplied === undefined) return false;
  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(supplied);
  return expectedBuffer.length === suppliedBuffer.length
    && timingSafeEqual(expectedBuffer, suppliedBuffer);
}

function readBearerToken(authorization: string | undefined): string | undefined {
  return authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : undefined;
}

function readBrowserProtocolToken(protocolHeader: string | undefined): string | undefined {
  if (protocolHeader === undefined) return undefined;
  const protocols = protocolHeader.split(",").map((value) => value.trim());
  if (!protocols.includes(DEVICE_WEBSOCKET_PROTOCOL)) return undefined;
  const authProtocol = protocols.find((value) =>
    value.startsWith(DEVICE_AUTH_PROTOCOL_PREFIX)
  );
  if (authProtocol === undefined) return undefined;
  try {
    return Buffer.from(
      authProtocol.slice(DEVICE_AUTH_PROTOCOL_PREFIX.length),
      "base64url",
    ).toString("utf8");
  } catch {
    return undefined;
  }
}

export function validateDeviceAuthorization(options: {
  expectedToken: string | undefined;
  authorization: string | undefined;
  websocketProtocol: string | undefined;
}): boolean {
  if (options.expectedToken === undefined) return false;
  return equalSecret(
    options.expectedToken,
    readBearerToken(options.authorization),
  ) || equalSecret(
    options.expectedToken,
    readBrowserProtocolToken(options.websocketProtocol),
  );
}

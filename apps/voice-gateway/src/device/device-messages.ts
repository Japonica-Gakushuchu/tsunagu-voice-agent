import { z } from "zod";

export const DEVICE_MEDIA_STREAM_PATH = "/v1/device/media-stream";
export const DEVICE_WEBSOCKET_PROTOCOL = "tsunagu-device-v1";
export const DEVICE_AUTH_PROTOCOL_PREFIX = "auth.";

const deviceMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("audio_start") }).strict(),
  z.object({ type: z.literal("audio_end") }).strict(),
  z.object({ type: z.literal("disconnect") }).strict(),
]);

export type DeviceMessage = z.infer<typeof deviceMessageSchema>;

export function parseDeviceMessage(raw: string): DeviceMessage | undefined {
  if (raw.length > 1_024) return undefined;
  try {
    const result = deviceMessageSchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export function createDeviceEvent(type: string, details: object = {}): string {
  return JSON.stringify({ type, ...details });
}

import { z } from "zod";

const connectedMessageSchema = z
  .object({ event: z.literal("connected") })
  .passthrough();

const startMessageSchema = z
  .object({
    event: z.literal("start"),
    streamSid: z.string().min(1),
    start: z
      .object({
        customParameters: z.record(z.string(), z.string()),
      })
      .passthrough(),
  })
  .passthrough();

const mediaMessageSchema = z
  .object({
    event: z.literal("media"),
    streamSid: z.string().min(1),
    sequenceNumber: z.string().regex(/^\d+$/).optional(),
    media: z
      .object({
        chunk: z.string().regex(/^\d+$/).optional(),
        payload: z.string().min(1),
      })
      .passthrough(),
  })
  .passthrough();

const markMessageSchema = z
  .object({
    event: z.literal("mark"),
    streamSid: z.string().min(1),
    mark: z.object({ name: z.string().min(1) }).passthrough(),
  })
  .passthrough();

const stopMessageSchema = z
  .object({ event: z.literal("stop"), streamSid: z.string().min(1) })
  .passthrough();

export const twilioMediaStreamMessageSchema = z.discriminatedUnion("event", [
  connectedMessageSchema,
  startMessageSchema,
  mediaMessageSchema,
  markMessageSchema,
  stopMessageSchema,
]);

export type TwilioMediaStreamMessage = z.infer<
  typeof twilioMediaStreamMessageSchema
>;

export function parseTwilioMediaStreamMessage(
  rawMessage: string,
): TwilioMediaStreamMessage | undefined {
  if (rawMessage.length > 1_000_000) {
    return undefined;
  }

  try {
    const result = twilioMediaStreamMessageSchema.safeParse(JSON.parse(rawMessage));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export function createTwilioMediaMessage(
  streamSid: string,
  payload: string,
): string {
  return JSON.stringify({ event: "media", streamSid, media: { payload } });
}

export function createTwilioMarkMessage(streamSid: string, name: string): string {
  return JSON.stringify({ event: "mark", streamSid, mark: { name } });
}

export function createTwilioClearMessage(streamSid: string): string {
  return JSON.stringify({ event: "clear", streamSid });
}

import { describe, expect, it } from "vitest";

import {
  createTwilioClearMessage,
  createTwilioMarkMessage,
  createTwilioMediaMessage,
  parseTwilioMediaStreamMessage,
} from "../../apps/voice-gateway/src/twilio/media-messages.js";

describe("Twilio Media Stream message contract", () => {
  it("accepts media and stop messages without retaining audio", () => {
    const media = parseTwilioMediaStreamMessage(
      JSON.stringify({
        event: "media",
        streamSid: "MZtest",
        media: { payload: "base64-audio" },
      }),
    );
    const stop = parseTwilioMediaStreamMessage(
      JSON.stringify({ event: "stop", streamSid: "MZtest" }),
    );

    expect(media?.event).toBe("media");
    expect(stop?.event).toBe("stop");
  });

  it("retains safe media sequence metadata for duplicate detection", () => {
    expect(
      parseTwilioMediaStreamMessage(
        JSON.stringify({
          event: "media",
          streamSid: "MZtest",
          sequenceNumber: "42",
          media: { chunk: "40", payload: "base64-audio" },
        }),
      ),
    ).toMatchObject({
      event: "media",
      sequenceNumber: "42",
      media: { chunk: "40", payload: "base64-audio" },
    });
  });

  it("builds media, mark, and clear messages in Twilio's documented shape", () => {
    expect(JSON.parse(createTwilioMediaMessage("MZtest", "audio"))).toEqual({
      event: "media",
      streamSid: "MZtest",
      media: { payload: "audio" },
    });
    expect(JSON.parse(createTwilioMarkMessage("MZtest", "response-1"))).toEqual({
      event: "mark",
      streamSid: "MZtest",
      mark: { name: "response-1" },
    });
    expect(JSON.parse(createTwilioClearMessage("MZtest"))).toEqual({
      event: "clear",
      streamSid: "MZtest",
    });
  });

  it("rejects malformed and oversized messages", () => {
    expect(parseTwilioMediaStreamMessage("not-json")).toBeUndefined();
    expect(parseTwilioMediaStreamMessage("x".repeat(1_000_001))).toBeUndefined();
  });
});

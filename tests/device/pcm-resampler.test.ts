import { describe, expect, it } from "vitest";

import { resamplePcm16Mono16kTo24k } from "../../apps/voice-gateway/src/device/pcm-resampler.js";

describe("resamplePcm16Mono16kTo24k", () => {
  it("converts sample count by exactly 3/2 and preserves endpoints", () => {
    const input = Buffer.alloc(8);
    input.writeInt16LE(0, 0);
    input.writeInt16LE(1_000, 2);
    input.writeInt16LE(2_000, 4);
    input.writeInt16LE(3_000, 6);

    const output = resamplePcm16Mono16kTo24k(input);

    expect(output.length).toBe(12);
    expect(output.readInt16LE(0)).toBe(0);
    expect(output.readInt16LE(10)).toBe(3_000);
  });

  it("rejects partial PCM16 samples", () => {
    expect(() => resamplePcm16Mono16kTo24k(Buffer.alloc(3))).toThrow();
  });
});

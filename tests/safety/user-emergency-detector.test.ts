import { describe, expect, it } from "vitest";
import { evaluateStructuredSafety } from "../../apps/voice-gateway/src/safety/user-emergency-detector.js";

describe("evaluateStructuredSafety", () => {
  it("detects explicit safety complaints in user speech", () => {
    expect(evaluateStructuredSafety("AI: どうしましたか\n本人: 胸が痛いです")).toEqual([
      expect.objectContaining({ category: "chest_pain_or_breathing_complaint", requires_human_review: true }),
    ]);
  });
  it("does not treat an explicit denial as a complaint", () => {
    expect(evaluateStructuredSafety("本人: 胸は痛くないし、息も苦しくないよ")).toEqual([]);
  });
  it("does not inspect AI speech as user evidence", () => {
    expect(evaluateStructuredSafety("AI: 胸が痛いですか\n本人: 大丈夫です")).toEqual([]);
  });
});

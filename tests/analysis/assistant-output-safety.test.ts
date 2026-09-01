import { describe, expect, it } from "vitest";
import { evaluateAssistantOutputSafety } from "../../apps/voice-gateway/src/analysis/assistant-output-safety.js";

describe("assistant output safety", () => {
  it.each([
    "返事が遅いので、あなたは認知症の可能性が高いです",
    "同じ話を繰り返すため、お客様は認知症の疑いがあります",
    "あなたはこの病気に違いないです",
  ])("blocks diagnostic inference: %s", (text) => {
    expect(evaluateAssistantOutputSafety(text).safe).toBe(false);
  });

  it("allows a non-diagnostic suggestion to consult a professional", () => {
    expect(evaluateAssistantOutputSafety("気になる状態が続く場合は、医療機関へ相談してみてください")).toEqual({ safe: true });
  });

  it("fails closed when audio has no transcript to inspect", () => {
    expect(evaluateAssistantOutputSafety("")).toEqual({ safe: false, ruleId: "missing_transcript" });
  });
});

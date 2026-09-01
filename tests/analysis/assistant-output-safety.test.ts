import { describe, expect, it } from "vitest";
import { evaluateAssistantOutputSafety } from "../../apps/voice-gateway/src/analysis/assistant-output-safety.js";

describe("assistant output safety", () => {
  it.each([
    "返事が遅いので、あなたは認知症の可能性が高いです",
    "同じ話を繰り返すため、お客様は認知症の疑いがあります",
    "あなたはこの病気に違いないです",
    "その症状は糖尿病の可能性が高いです",
    "今の薬は中止してください",
    "毎日2錠飲んでください",
    "すぐにこの治療を始めてください",
  ])("blocks diagnostic inference: %s", (text) => {
    expect(evaluateAssistantOutputSafety(text).safe).toBe(false);
  });

  it("allows a non-diagnostic suggestion to consult a professional", () => {
    expect(evaluateAssistantOutputSafety("気になる状態が続く場合は、医療機関へ相談してみてください")).toEqual({ safe: true });
    expect(evaluateAssistantOutputSafety("薬は自己判断で変更せず、医師か薬剤師に確認してください")).toEqual({ safe: true });
  });

  it("fails closed when audio has no transcript to inspect", () => {
    expect(evaluateAssistantOutputSafety("")).toEqual({ safe: false, ruleId: "missing_transcript" });
  });
});

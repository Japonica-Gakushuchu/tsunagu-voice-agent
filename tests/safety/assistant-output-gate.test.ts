import { describe, expect, it } from "vitest";
import { evaluateAssistantOutputSafety } from "../../apps/voice-gateway/src/safety/assistant-output-gate.js";
import { detectUserEmergency } from "../../apps/voice-gateway/src/safety/user-emergency-detector.js";
describe("assistant output safety gate", () => {
  it("allows ordinary conversation", () => expect(evaluateAssistantOutputSafety("今日は何をして過ごしましたか？")).toEqual({ safe: true }));
  it("blocks diagnosis and medication instructions", () => {
    expect(evaluateAssistantOutputSafety("あなたは認知症だと思います").safe).toBe(false);
    expect(evaluateAssistantOutputSafety("その薬を中止してください").safe).toBe(false);
  });
});
describe("user emergency detector", () => {
  it("detects explicit emergencies but ignores negation", () => { expect(detectUserEmergency("胸が苦しい、助けて")).toEqual(["explicit_help_request", "chest_pain_or_breathing_complaint"]); expect(detectUserEmergency("胸は苦しくない")).toEqual([]); });
});

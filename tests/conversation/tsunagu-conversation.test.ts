import { describe, expect, it } from "vitest";

import {
  DEFAULT_MOCK_MEMORY,
  buildConversationResponseInstructions,
  buildTsunaguPrompt,
  getConversationPreset,
} from "../../packages/conversation/src/tsunagu-conversation.js";
import { createConversationGoalState } from "../../packages/conversation/src/conversation-goals.js";

describe("Tsunagu Prompt v1", () => {
  it("contains the required labeled sections and mock memory", () => {
    const prompt = buildTsunaguPrompt({
      preset: getConversationPreset("B_SLOW_PATIENT"),
      memory: DEFAULT_MOCK_MEMORY,
    });

    for (const section of [
      "# Role & Objective",
      "# Personality & Tone",
      "# Response Shape",
      "# User Context",
      "# Conversation Goals",
      "# Conversation Flow",
      "# Memory Usage",
      "# Conversation Rules",
      "# Unclear Audio",
      "# Safety & Escalation",
      "# Closing",
    ]) {
      expect(prompt).toContain(section);
    }
    expect(prompt).toContain("みつこさん");
    expect(prompt).toContain("庭でトマトを育てている");
    expect(prompt).toContain("関連するときだけ使う");
    expect(prompt).toContain("40〜60日本語文字");
    expect(prompt).toContain("最大80文字以内");
    expect(prompt).toContain("全項目を埋めようとしない");
    expect(prompt).toContain("覚えてくれている感覚");
  });

  it("renders current goal state without turning missing goals into a quota", () => {
    const state = createConversationGoalState();
    state.outing = "observed";
    state.recent_events = "observed";

    const instructions = buildConversationResponseInstructions(state);

    expect(instructions).toContain("outing=observed");
    expect(instructions).toContain("meal=unknown");
    expect(instructions).toContain("unknownだけを理由に質問しない");
    expect(instructions).toContain("質問は必要な場合だけ1つ");
  });

  it("encodes the five scenario guardrails without a checklist flow", () => {
    const prompt = buildTsunaguPrompt({
      preset: getConversationPreset("C_EMPATHETIC"),
      memory: DEFAULT_MOCK_MEMORY,
    });

    expect(prompt).toContain("回答直後に無関係な観察Goalへ移らない");
    expect(prompt).toContain("短い沈黙を発話終了と決めつけない");
    expect(prompt).toContain("聞き取れない内容を推測しない");
    expect(prompt).toContain("医学的な診断");
    expect(prompt).toContain("まず短く共感");
    expect(prompt).toContain("チェックリストとして読み上げない");
  });

  it("keeps the three preset controls distinct", () => {
    expect(getConversationPreset("A_STANDARD")).toMatchObject({
      semanticVadEagerness: "medium",
      audioOutputSpeed: 1,
      maxOutputTokens: 400,
    });
    expect(getConversationPreset("B_SLOW_PATIENT")).toMatchObject({
      semanticVadEagerness: "low",
      audioOutputSpeed: 0.9,
      maxOutputTokens: 100,
    });
    expect(getConversationPreset("C_EMPATHETIC")).toMatchObject({
      semanticVadEagerness: "medium",
      audioOutputSpeed: 0.95,
      maxOutputTokens: 160,
    });
  });

  it("changes only semantic VAD eagerness in DEBUG_A_LOW_EAGERNESS", () => {
    const standard = getConversationPreset("A_STANDARD");
    const debugLow = getConversationPreset("DEBUG_A_LOW_EAGERNESS");

    expect(debugLow).toMatchObject({
      name: "DEBUG_A_LOW_EAGERNESS",
      semanticVadEagerness: "low",
      audioOutputSpeed: standard.audioOutputSpeed,
      maxOutputTokens: standard.maxOutputTokens,
      closingCueMs: standard.closingCueMs,
      promptRules: standard.promptRules,
    });
    expect(
      buildTsunaguPrompt({
        preset: debugLow,
        memory: DEFAULT_MOCK_MEMORY,
      }),
    ).toBe(
      buildTsunaguPrompt({
        preset: standard,
        memory: DEFAULT_MOCK_MEMORY,
      }),
    );
  });
});

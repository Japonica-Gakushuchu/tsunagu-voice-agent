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
    expect(prompt).toContain("関連するMemoryを最大1つ");
    expect(prompt).toContain("明るく落ち着いた、親しみのある声色");
    expect(prompt).toContain("営業電話や医療スタッフ");
    expect(prompt).toContain("対等な大人として話す");
  });

  it("renders only observed goals so missing goals do not become a question list", () => {
    const state = createConversationGoalState();
    state.outing = "observed";
    state.recent_events = "observed";

    const instructions = buildConversationResponseInstructions(state);

    expect(instructions).toContain("observed: outing, recent_events");
    expect(instructions).not.toContain("meal=unknown");
    expect(instructions).not.toContain("sleep=unknown");
    expect(instructions).toContain("質問のチェックリストではない");
    expect(instructions).toContain("質問は0〜1個");
    expect(instructions).toContain("つながりがなければ話題を変えない");
  });

  it("renders none instead of listing every missing goal", () => {
    const instructions = buildConversationResponseInstructions(
      createConversationGoalState(),
    );

    expect(instructions).toContain("observed: none");
    expect(instructions).not.toContain("unknown");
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
    expect(prompt).toContain("Trigger: 現在の話題とMemoryが明確に関連するときだけ使う");
    expect(prompt).toContain("Goalを埋める目的では使わない");
    expect(prompt).not.toContain("答えを必ず深掘りする");
  });

  it("keeps closing optional while the user is engaged", () => {
    const prompt = buildTsunaguPrompt({
      preset: getConversationPreset("A_STANDARD"),
      memory: DEFAULT_MOCK_MEMORY,
      closingRequested: true,
    });
    const continuingInstructions = buildConversationResponseInstructions(
      createConversationGoalState(),
      "continue",
    );
    const finalInstructions = buildConversationResponseInstructions(
      createConversationGoalState(),
      "final_closing",
    );

    expect(prompt).toContain("時間だけでは終了しない");
    expect(prompt).toContain("Userがまだ話したそうならSTATE 3へ戻って");
    expect(continuingInstructions).toContain("時間だけを理由に終了へ移らない");
    expect(finalInstructions).toContain("40文字以内・質問なし");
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

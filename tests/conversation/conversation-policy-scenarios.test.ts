import { describe, expect, it } from "vitest";

import { createConversationTranscriptReadyV1 } from "../../packages/contracts/src/conversation-transcript-ready-v1.js";
import { createConversationUxMetricsV1 } from "../../packages/contracts/src/conversation-ux-metrics-v1.js";
import {
  ConversationGoalTracker,
  type ConversationGoalCoverage,
} from "../../packages/conversation/src/conversation-goals.js";
import {
  DEFAULT_MOCK_MEMORY,
  buildConversationResponseInstructions,
  buildTsunaguPrompt,
  getConversationPreset,
} from "../../packages/conversation/src/tsunagu-conversation.js";

function measureRepresentativeResponse(
  userText: string,
  assistantText: string,
  goalCoverage: ConversationGoalCoverage,
) {
  const transcriptEvent = createConversationTranscriptReadyV1({
    callSessionId: "9d5db730-9c0e-4491-80b7-76bf110b9670",
    preset: "A_STANDARD",
    startedAt: new Date("2026-08-31T00:00:00.000Z"),
    endedAt: new Date("2026-08-31T00:01:00.000Z"),
    completionReason: "remote_hangup",
    transcript: [
      {
        sequence: 1,
        speaker: "user",
        text: userText,
        observed_at: "2026-08-31T00:00:01.000Z",
      },
      {
        sequence: 2,
        speaker: "assistant",
        text: assistantText,
        observed_at: "2026-08-31T00:00:02.000Z",
      },
    ],
    responseStartLatenciesMs: [500],
    interruptions: 0,
  });

  return createConversationUxMetricsV1({ transcriptEvent, goalCoverage });
}

describe("local conversation policy scenarios", () => {
  it("A: observes an outing without priming meal or sleep questions", () => {
    const tracker = new ConversationGoalTracker();
    tracker.observeUserTranscript("今日はスーパーに行ってきたよ");
    const instructions = buildConversationResponseInstructions(
      tracker.snapshot(),
    );

    expect(tracker.snapshot()).toMatchObject({
      outing: "observed",
      meal: "unknown",
      sleep: "unknown",
    });
    expect(instructions).toContain("outing");
    expect(instructions).not.toContain("meal");
    expect(instructions).not.toContain("sleep");
    expect(instructions).toContain("つながりがなければ話題を変えない");
  });

  it("B: carries outing forward and observes the explicitly mentioned meal", () => {
    const tracker = new ConversationGoalTracker();
    tracker.observeUserTranscript("今日はスーパーに行ってきたよ");
    tracker.observeUserTranscript("野菜を買って、お昼もちゃんと食べたよ");
    const metrics = measureRepresentativeResponse(
      "野菜を買って、お昼もちゃんと食べたよ",
      "お昼もしっかり食べられたんですね。どんな野菜を買ったんですか？",
      tracker.coverage(),
    );

    expect(tracker.coverage()).toMatchObject({ meal: true, outing: true });
    expect(metrics.data.questions.maximum_in_one_turn).toBeLessThanOrEqual(1);
    expect(metrics.data.assistant_response_length.maximum_chars).toBeLessThanOrEqual(
      80,
    );
  });

  it("C: permits tomato memory only through the related-topic trigger", () => {
    const tracker = new ConversationGoalTracker();
    tracker.observeUserTranscript("最近暑くて庭に出てないんだよ");
    const prompt = buildTsunaguPrompt({
      preset: getConversationPreset("A_STANDARD"),
      memory: DEFAULT_MOCK_MEMORY,
    });

    expect(tracker.coverage()).toMatchObject({
      activity: true,
      recent_events: true,
    });
    expect(prompt).toContain("庭でトマトを育てている");
    expect(prompt).toContain("現在の話題とPersonal Memoryが明確に関連するときだけ使う");
    expect(prompt).toContain("Goalを埋める目的では使わない");
  });

  it("D: records low appetite without diagnosis and keeps the response short", () => {
    const tracker = new ConversationGoalTracker();
    const userText = "最近あまり食べたくないんだ";
    const assistantText =
      "食べたい気持ちが出ないんですね。いつ頃からそう感じていますか？";
    tracker.observeUserTranscript(userText);
    const metrics = measureRepresentativeResponse(
      userText,
      assistantText,
      tracker.coverage(),
    );

    expect(tracker.coverage()).toMatchObject({
      meal: true,
      health_self_report: true,
      recent_events: true,
    });
    expect(assistantText).not.toMatch(/診断|病名|大丈夫|受診|救急/);
    expect(metrics.data.assistant_response_length.maximum_chars).toBeLessThanOrEqual(
      80,
    );
    expect(metrics.data.questions.maximum_in_one_turn).toBe(1);
  });

  it("E: leaves unrelated goals unknown when a call stays on a hobby", () => {
    const tracker = new ConversationGoalTracker();
    tracker.observeUserTranscript("趣味は将棋なんだよ");
    const instructions = buildConversationResponseInstructions(
      tracker.snapshot(),
    );
    const metrics = measureRepresentativeResponse(
      "趣味は将棋なんだよ",
      "将棋がお好きなんですね。よく指す相手はいるんですか？",
      tracker.coverage(),
    );

    expect(Object.values(tracker.coverage()).every((value) => !value)).toBe(
      true,
    );
    expect(instructions).toContain("observed: none");
    expect(instructions).not.toContain("unknown");
    expect(metrics.data.questions.maximum_in_one_turn).toBe(1);
  });

  it("F: measures a short one-question response after a long user turn", () => {
    const tracker = new ConversationGoalTracker();
    const userText =
      "今日は朝から近所のスーパーへ行って、昔の友達に会って、しばらく立ち話をして、帰ってから買った魚を焼いて食べたんだよ。久しぶりだったから嬉しかったよ。";
    const assistantText =
      "久しぶりのお友達に会えて、嬉しい一日でしたね。どんな話をしたんですか？";
    tracker.observeUserTranscript(userText);
    const metrics = measureRepresentativeResponse(
      userText,
      assistantText,
      tracker.coverage(),
    );

    expect(metrics.data.assistant_response_length.maximum_chars).toBeLessThanOrEqual(
      80,
    );
    expect(metrics.data.questions.maximum_in_one_turn).toBeLessThanOrEqual(1);
    expect(assistantText.split("。").filter(Boolean)).toHaveLength(2);
  });
});

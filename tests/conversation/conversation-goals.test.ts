import { describe, expect, it } from "vitest";

import {
  ConversationGoalTracker,
  createConversationGoalState,
} from "../../packages/conversation/src/conversation-goals.js";

describe("ConversationGoalTracker", () => {
  it("starts every life-context goal as unknown", () => {
    expect(new ConversationGoalTracker().snapshot()).toEqual(
      createConversationGoalState(),
    );
  });

  it("marks only explicitly mentioned categories as observed", () => {
    const tracker = new ConversationGoalTracker();

    tracker.observeUserTranscript("今日はスーパーへ買い物に行ったよ");
    tracker.observeUserTranscript("野菜を買って、お昼もちゃんと食べたよ");
    tracker.observeUserTranscript("昔の友達に会えて嬉しかったわ");

    expect(tracker.snapshot()).toEqual({
      meal: "observed",
      sleep: "unknown",
      outing: "observed",
      mood: "observed",
      activity: "observed",
      health_self_report: "unknown",
      recent_events: "observed",
    });
  });

  it("does not infer an unmentioned goal", () => {
    const tracker = new ConversationGoalTracker();

    tracker.observeUserTranscript("テレビを見ていたよ");

    expect(tracker.coverage()).toEqual({
      meal: false,
      sleep: false,
      outing: false,
      mood: false,
      activity: false,
      health_self_report: false,
      recent_events: false,
    });
  });

  it("does not attribute a third party's meal or condition to the caller", () => {
    const tracker = new ConversationGoalTracker();

    tracker.observeUserTranscript("友達が昼ご飯を食べて元気だったよ");

    expect(tracker.snapshot()).toMatchObject({
      meal: "unknown",
      mood: "unknown",
      health_self_report: "unknown",
    });
  });

  it("does not treat merely mentioning a destination as an outing", () => {
    const tracker = new ConversationGoalTracker();

    tracker.observeUserTranscript("テレビでスーパーを見たよ");

    expect(tracker.snapshot().outing).toBe("unknown");
  });

  it("treats a caller's low appetite wording as explicit meal and health context", () => {
    const tracker = new ConversationGoalTracker();

    tracker.observeUserTranscript("最近あまり食べたくないんだ");

    expect(tracker.snapshot()).toMatchObject({
      meal: "observed",
      health_self_report: "observed",
      recent_events: "observed",
    });
  });

  it("keeps observed goals observed across later turns", () => {
    const tracker = new ConversationGoalTracker();

    tracker.observeUserTranscript("今日はスーパーに行ってきたよ");
    tracker.observeUserTranscript("野菜を買って、お昼もちゃんと食べたよ");

    expect(tracker.snapshot()).toMatchObject({
      meal: "observed",
      outing: "observed",
      recent_events: "observed",
      sleep: "unknown",
    });
  });
});

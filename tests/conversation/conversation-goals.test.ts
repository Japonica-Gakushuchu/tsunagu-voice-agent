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
});

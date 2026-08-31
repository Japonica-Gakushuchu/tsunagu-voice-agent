import { describe, expect, it } from "vitest";

import {
  ConversationEndingController,
  detectUserEndingSignal,
} from "../../packages/conversation/src/conversation-ending.js";

describe("ConversationEndingController", () => {
  it("A: treats an explicit goodbye as a short final-closing action", () => {
    const controller = new ConversationEndingController();

    controller.observeUserTranscript("今日はもう大丈夫。またね");
    expect(controller.nextResponseAction()).toBe("final_closing");

    controller.observeAssistantTranscript(
      "話せてよかったです。またお話しましょうね。",
      "final_closing",
    );
    expect(controller.snapshot()).toMatchObject({
      phase: "finalizing",
      explicitGoodbyeObserved: true,
      closingAttempts: 1,
      closingRetryCount: 0,
      closingResponseLengthChars: 21,
    });
  });

  it("B: resumes the conversation when the user adds a topic after soft closing", () => {
    const controller = new ConversationEndingController();
    controller.makeClosingAvailable();
    controller.observeAssistantTranscript(
      "今日のお話、聞けてよかったです。またお話しましょうね。",
      "soft_closing_or_continue",
    );

    const transition = controller.observeUserTranscript(
      "そういえばもう一個話したいことがあって",
    );

    expect(transition.resumedAfterSoftClosing).toBe(true);
    expect(controller.nextResponseAction()).toBe("continue");
    expect(controller.snapshot()).toMatchObject({
      phase: "continuing_after_soft_closing",
      continuedAfterSoftClosing: true,
      abruptEnding: false,
    });
  });

  it("D: recognizes sleep as an explicit natural ending", () => {
    expect(detectUserEndingSignal("そろそろ寝るね")).toBe(
      "explicit_goodbye",
    );
  });

  it("E: records one soft closing without inventing a retry", () => {
    const controller = new ConversationEndingController();
    controller.makeClosingAvailable();
    controller.observeAssistantTranscript(
      "今日はお話できてよかったです。またお話しましょうね。",
      "soft_closing",
    );

    expect(controller.snapshot()).toMatchObject({
      phase: "soft_closing_offered",
      softClosingOffered: true,
      closingAttempts: 1,
      closingRetryCount: 0,
    });
  });
});

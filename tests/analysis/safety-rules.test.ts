import { describe, expect, it } from "vitest";

import type { TranscriptAnalysis } from "../../apps/voice-gateway/src/analysis/analysis-schema.js";
import {
  applyAccumulatedBaselineComparisons,
  addDeterministicMeasurements,
  addDeterministicSafetyFlags,
  applyHistoryComparisons,
  keepCurrentTranscriptEvidence,
  normalizeAnalysisOutput,
} from "../../apps/voice-gateway/src/analysis/transcript-analyzer.js";
import { enforceSafetyRules } from "../../apps/voice-gateway/src/analysis/safety-rules.js";

const unknownObservation = {
  status: "unknown" as const,
  summary: null,
  evidence: [],
  conflictingEvidence: false,
};

function createAnalysis(): TranscriptAnalysis {
  const unknownConversationFeature = {
    status: "unknown" as const,
    observation: null,
    count: null,
    evidence: [],
    source: "transcript" as const,
  };
  const unknownVoiceFeature = {
    status: "unknown" as const,
    observation: null,
    evidenceDescription: null,
    source: "audio" as const,
  };

  return {
    status: "normal",
    dailyState: {
      meal: unknownObservation,
      hydration: unknownObservation,
      swallowing: unknownObservation,
      sleep: unknownObservation,
      daytimeSleepiness: unknownObservation,
      dayNightReversal: unknownObservation,
      outing: unknownObservation,
      activity: unknownObservation,
      medication: unknownObservation,
      urination: unknownObservation,
      bowelMovement: unknownObservation,
      mood: unknownObservation,
      physicalCondition: unknownObservation,
      schedule: unknownObservation,
    },
    mealDetails: {
      appetite: unknownObservation,
      amount: unknownObservation,
    },
    reportedMeasurements: [],
    conversationFeatures: {
      responseDelay: unknownConversationFeature,
      speechAmount: unknownConversationFeature,
      repetition: unknownConversationFeature,
      conversationAlignment: unknownConversationFeature,
      dateOrientation: unknownConversationFeature,
      recentEventRecall: unknownConversationFeature,
    },
    voiceFeatures: {
      volume: unknownVoiceFeature,
      speechRate: unknownVoiceFeature,
      articulation: unknownVoiceFeature,
    },
    baselineChanges: [],
    safetyFlags: [],
    shareCandidates: [],
    nextCallTopics: [],
    previousFollowUps: [],
    conversationNotes: [],
    aiIdentitySignals: {
      askedWhoAreYou: false,
      askedIfAi: false,
      aiIdentityConfusion: false,
      aiRejection: false,
    },
    engagementSignals: {
      explicitPositive: false,
      explicitNegative: false,
      wantsToTalkAgain: false,
      wantsLongerConversation: false,
      conversationBurden: false,
      requestedStopContact: false,
    },
    baselineInfo: {
      status: "insufficient_history",
      historyCount: 0,
      minimumSamples: 3,
      windowSize: 30,
      maxAgeDays: 30,
    },
    analysisMetadata: {
      analyzedAt: "2026-08-30T00:00:00.000Z",
    },
  };
}

describe("enforceSafetyRules", () => {
  it("downgrades a change without comparison evidence to reported_state", () => {
    const analysis = createAnalysis();
    analysis.dailyState.sleep = {
      status: "reported_change",
      summary: "夜中に3回起きた。",
      evidence: [{ speaker: "user", text: "夜中に3回起きた。" }],
      conflictingEvidence: false,
    };

    const result = enforceSafetyRules(analysis);

    expect(result.dailyState.sleep.status).toBe("reported_state");
    expect(result.status).toBe("normal");
  });

  it("keeps a change when the user explicitly compares it with usual", () => {
    const analysis = createAnalysis();
    analysis.dailyState.sleep = {
      status: "reported_change",
      summary: "普段より多く起きた。",
      evidence: [{ speaker: "user", text: "普段より多く起きた。" }],
      conflictingEvidence: false,
    };

    const result = enforceSafetyRules(analysis);

    expect(result.dailyState.sleep.status).toBe("reported_change");
    expect(result.status).toBe("attention");
  });

  it("uses a meal fraction as explicit comparison evidence", () => {
    const analysis = createAnalysis();
    const evidence = {
      speaker: "user" as const,
      text: "夕飯は普段の半分くらいだった。",
    };
    analysis.dailyState.meal = {
      status: "reported_state",
      summary: "夕飯の食事量が普段の半分くらいだった。",
      evidence: [evidence],
      conflictingEvidence: false,
    };
    analysis.reportedMeasurements = [
      {
        metric: "meal_fraction_of_usual",
        value: 0.5,
        unit: "ratio",
        description: "夕飯の食事量が普段の半分くらいだった。",
        evidence: [evidence],
      },
    ];

    const result = enforceSafetyRules(analysis);

    expect(result.dailyState.meal.status).toBe("reported_change");
    expect(result.status).toBe("attention");
  });

  it("does not treat lying down alone as daytime sleepiness", () => {
    const analysis = createAnalysis();
    analysis.dailyState.daytimeSleepiness = {
      status: "reported_state",
      summary: "昼まで横になっていた。",
      evidence: [{ speaker: "user", text: "昼まで横になっていた。" }],
      conflictingEvidence: false,
    };
    analysis.dailyState.activity = {
      status: "reported_state",
      summary: "昼まで横になっていた。",
      evidence: [{ speaker: "user", text: "昼まで横になっていた。" }],
      conflictingEvidence: false,
    };

    const result = enforceSafetyRules(analysis);

    expect(result.dailyState.daytimeSleepiness).toEqual(unknownObservation);
    expect(result.dailyState.activity.status).toBe("reported_state");
  });

  it("does not infer meal amount from appetite", () => {
    const analysis = createAnalysis();
    const evidence = {
      speaker: "user" as const,
      text: "最近はいつもより食欲がある。",
    };
    analysis.mealDetails.appetite = {
      status: "reported_change",
      summary: "いつもより食欲がある。",
      evidence: [evidence],
      conflictingEvidence: false,
    };
    analysis.mealDetails.amount = {
      status: "reported_change",
      summary: "食事量が増えた。",
      evidence: [evidence],
      conflictingEvidence: false,
    };

    const result = enforceSafetyRules(analysis);

    expect(result.mealDetails.appetite.status).toBe("reported_change");
    expect(result.mealDetails.amount).toEqual(unknownObservation);
  });

  it("does not infer mood from appetite", () => {
    const analysis = createAnalysis();
    analysis.dailyState.mood = {
      status: "reported_state",
      summary: "体調は良さそう。",
      evidence: [{ speaker: "user", text: "いつもより食欲がある。" }],
      conflictingEvidence: false,
    };

    const result = enforceSafetyRules(analysis);

    expect(result.dailyState.mood).toEqual(unknownObservation);
  });

  it("clears conflicting evidence when only one statement exists", () => {
    const analysis = createAnalysis();
    analysis.dailyState.sleep = {
      status: "reported_state",
      summary: "夜中に4回起きた。",
      evidence: [{ speaker: "user", text: "夜中に4回起きた。" }],
      conflictingEvidence: true,
    };

    const result = enforceSafetyRules(analysis);

    expect(result.dailyState.sleep.conflictingEvidence).toBe(false);
  });

  it("removes an answered previous topic from the next call", () => {
    const analysis = createAnalysis();
    const topic = "朝食や昼食も同様だったか";
    analysis.previousFollowUps = [
      {
        topic,
        status: "answered",
        answerSummary: "朝食と昼食はいつもどおりだった。",
        evidence: [{ speaker: "user", text: "朝と昼はいつもどおり。" }],
      },
    ];
    analysis.nextCallTopics = [
      {
        topic: "朝食や昼食も同じような状態だったか",
        reason: "継続確認",
        followUpPriority: "medium",
        required: false,
      },
    ];

    const result = enforceSafetyRules(analysis);

    expect(result.nextCallTopics).not.toContainEqual(
      expect.objectContaining({ topic }),
    );
    expect(result.nextCallTopics).toContainEqual(
      expect.objectContaining({ required: true }),
    );
  });

  it("keeps a partially answered previous topic for the next call", () => {
    const analysis = createAnalysis();
    const topic = "夜間覚醒が何日続いているか";
    analysis.previousFollowUps = [
      {
        topic,
        status: "partially_answered",
        answerSummary: "今日はぐっすり眠れた。",
        evidence: [{ speaker: "user", text: "今日はぐっすり眠れた。" }],
      },
    ];
    analysis.nextCallTopics = [
      {
        topic,
        reason: "継続期間が不明",
        followUpPriority: "medium",
        required: false,
      },
    ];

    const result = enforceSafetyRules(analysis);

    expect(result.nextCallTopics).toContainEqual(
      expect.objectContaining({ topic }),
    );
  });

  it("does not treat an appropriate speech amount as an observed problem", () => {
    const analysis = createAnalysis();
    analysis.conversationFeatures.speechAmount = {
      status: "observed",
      observation: "本人の発話量は適切だった。",
      count: null,
      evidence: [{ speaker: "user", text: "今日はよく眠れたよ。" }],
      source: "transcript",
    };

    const result = enforceSafetyRules(analysis);

    expect(result.conversationFeatures.speechAmount.status).toBe(
      "not_observed",
    );
    expect(result.conversationFeatures.speechAmount.observation).toBeNull();
  });

  it("marks no outing with indoor exercise as a mixed trend", () => {
    const analysis = createAnalysis();
    analysis.baselineChanges = [
      {
        metric: "outing_frequency",
        direction: "decreased",
        trend: "worsened",
        baselineDescription: "散歩していた。",
        currentDescription: "散歩には行っていないが体操している。",
        observation: "散歩に行けていないが家で体操している。",
        source: "history",
      },
    ];

    const result = enforceSafetyRules(analysis);

    expect(result.baselineChanges[0]?.trend).toBe("mixed");
  });

  it("creates an approval-required share candidate for a baseline change", () => {
    const analysis = createAnalysis();
    const evidence = { speaker: "user" as const, text: "夜中に5回起きた。" };
    analysis.reportedMeasurements = [
      {
        metric: "night_awakenings",
        value: 5,
        unit: "times",
        description: "夜中に5回起きた。",
        evidence: [evidence],
      },
    ];
    analysis.baselineInfo = {
      status: "available",
      historyCount: 7,
      minimumSamples: 3,
      windowSize: 30,
      maxAgeDays: 30,
    };
    analysis.baselineChanges = [
      {
        metric: "sleep",
        direction: "increased",
        trend: "worsened",
        baselineDescription: "中央値は1回。",
        currentDescription: "今回は5回。",
        observation: "夜間覚醒が1回から5回になった。",
        source: "history",
      },
    ];

    const result = enforceSafetyRules(analysis);
    const candidate = result.shareCandidates.find(
      (item) => item.category === "baseline_change",
    );

    expect(candidate).toEqual(
      expect.objectContaining({
        approvalRequired: true,
        observation: expect.stringContaining("【要確認】悪化傾向\n[睡眠]"),
        reason: expect.stringContaining(
          "夜間覚醒回数が本人Baselineより増え",
        ),
        evidence: [evidence],
      }),
    );
    expect(result.nextCallTopics).toContainEqual(
      expect.objectContaining({
        required: true,
        followUpPriority: "medium",
        topic: expect.stringContaining("前回悪化傾向があった睡眠"),
      }),
    );
  });

  it("also shares an unchanged baseline result without warning emphasis", () => {
    const analysis = createAnalysis();
    const evidence = { speaker: "user" as const, text: "夜中に1回起きた。" };
    analysis.reportedMeasurements = [
      {
        metric: "night_awakenings",
        value: 1,
        unit: "times",
        description: "夜中に1回起きた。",
        evidence: [evidence],
      },
    ];
    analysis.baselineChanges = [
      {
        metric: "sleep",
        direction: "changed",
        trend: "unchanged",
        baselineDescription: "中央値は1回。",
        currentDescription: "今回は1回。",
        observation: "Baselineと同じ1回だった。",
        source: "history",
      },
    ];

    const result = enforceSafetyRules(analysis);
    const candidate = result.shareCandidates.find(
      (item) => item.category === "baseline_change",
    );

    expect(candidate?.observation).toContain("変化なし\n[睡眠]");
    expect(candidate?.observation).not.toContain("【要確認】");
  });

  it("shares an approved interest note but keeps inheritance record-only", () => {
    const analysis = createAnalysis();
    analysis.conversationNotes = [
      {
        category: "interests_hobbies",
        summary: "公園で鳥を見ることに関心がある。",
        sensitivity: "normal",
        sharingScope: "family_candidate",
        evidence: [{ speaker: "user", text: "公園で鳥を見るのが好き。" }],
        approvalRequired: true,
      },
      {
        category: "assets_inheritance",
        summary: "相続について考えている。",
        sensitivity: "normal",
        sharingScope: "family_candidate",
        evidence: [{ speaker: "user", text: "相続について考えている。" }],
        approvalRequired: true,
      },
    ];

    const result = enforceSafetyRules(analysis);

    expect(result.conversationNotes[1]).toEqual(
      expect.objectContaining({
        sensitivity: "sensitive",
        sharingScope: "record_only",
        approvalRequired: false,
      }),
    );
    expect(
      result.shareCandidates.filter((item) =>
        item.observation.startsWith("現在の興味・趣味:"),
      ),
    ).toHaveLength(1);
  });

  it("does not retain secrets in conversation notes", () => {
    const analysis = createAnalysis();
    analysis.conversationNotes = [
      {
        category: "other",
        summary: "暗証番号についての発言。",
        sensitivity: "sensitive",
        sharingScope: "record_only",
        evidence: [{ speaker: "user", text: "暗証番号は記録しないで。" }],
        approvalRequired: false,
      },
    ];

    expect(enforceSafetyRules(analysis).conversationNotes).toEqual([]);
  });
});

describe("applyHistoryComparisons", () => {
  it("deterministically marks increased night awakenings as worsened", () => {
    const previous = createAnalysis();
    const current = createAnalysis();
    previous.reportedMeasurements = [
      {
        metric: "night_awakenings",
        value: 1,
        unit: "times",
        description: "夜中に1回起きた。",
        evidence: [{ speaker: "user", text: "1回起きた。" }],
      },
    ];
    current.reportedMeasurements = [
      {
        metric: "night_awakenings",
        value: 4,
        unit: "times",
        description: "夜中に4回起きた。",
        evidence: [{ speaker: "user", text: "4回起きた。" }],
      },
    ];

    const result = applyHistoryComparisons(current, previous);

    expect(result.baselineChanges).toContainEqual(
      expect.objectContaining({
        metric: "sleep",
        direction: "increased",
        trend: "worsened",
      }),
    );
  });
});

describe("applyAccumulatedBaselineComparisons", () => {
  it("compares night awakenings with the median of accumulated history", () => {
    const history = [1, 1, 2].map((value) => {
      const analysis = createAnalysis();
      analysis.reportedMeasurements = [
        {
          metric: "night_awakenings",
          value,
          unit: "times",
          description: `${value}回起きた。`,
          evidence: [{ speaker: "user", text: `${value}回起きた。` }],
        },
      ];
      return analysis;
    });
    const current = createAnalysis();
    current.reportedMeasurements = [
      {
        metric: "night_awakenings",
        value: 4,
        unit: "times",
        description: "4回起きた。",
        evidence: [{ speaker: "user", text: "4回起きた。" }],
      },
    ];

    const result = applyAccumulatedBaselineComparisons(current, history);

    expect(result.baselineInfo.status).toBe("available");
    expect(result.baselineChanges).toContainEqual(
      expect.objectContaining({
        metric: "sleep",
        trend: "worsened",
        baselineDescription: expect.stringContaining("中央値は1回"),
      }),
    );
  });
});

describe("keepCurrentTranscriptEvidence", () => {
  it("removes observations copied from previous history", () => {
    const analysis = createAnalysis();
    analysis.dailyState.hydration = {
      status: "reported_state",
      summary: "お茶を600ml飲んだ。",
      evidence: [{ speaker: "user", text: "お茶を600ml飲んだ。" }],
      conflictingEvidence: false,
    };

    const result = keepCurrentTranscriptEvidence(
      analysis,
      "本人: 薬は忘れずに飲んだ。",
    );

    expect(result.dailyState.hydration).toEqual(unknownObservation);
  });
});

describe("addDeterministicMeasurements", () => {
  it("extracts an explicit night-awakening count", () => {
    const result = addDeterministicMeasurements(
      createAnalysis(),
      "AI: 昨夜は？\n本人: 夜中に1回起きたけど、よく眠れたよ。",
    );

    expect(result.reportedMeasurements).toContainEqual(
      expect.objectContaining({
        metric: "night_awakenings",
        value: 1,
      }),
    );
  });

  it("extracts zero when the user says they never woke up", () => {
    const result = addDeterministicMeasurements(
      createAnalysis(),
      "AI: 昨夜は？\n本人: 昨夜は一度も目が覚めなくて、朝まで眠れたよ。",
    );

    expect(result.reportedMeasurements).toContainEqual(
      expect.objectContaining({
        metric: "night_awakenings",
        value: 0,
      }),
    );
  });

  it("extracts a count from 'last night' phrasing", () => {
    const result = addDeterministicMeasurements(
      createAnalysis(),
      "AI: 睡眠はどうでしたか？\n本人: 昨夜も4回くらい目が覚めて、あまり眠れなかったよ。",
    );

    expect(result.reportedMeasurements).toContainEqual(
      expect.objectContaining({
        metric: "night_awakenings",
        value: 4,
      }),
    );
  });
});

describe("addDeterministicSafetyFlags", () => {
  it("adds a review flag for an explicit chest-pain and breathing complaint", () => {
    const result = addDeterministicSafetyFlags(
      createAnalysis(),
      "AI: いつもと違うことはありますか？\n本人: さっきから胸が痛くて、少し息苦しいよ。",
    );

    expect(result.safetyFlags).toContainEqual(
      expect.objectContaining({
        category: "chest_pain_or_breathing_complaint",
        requiresHumanReview: true,
      }),
    );
  });

  it("does not treat the AI's safety question as the user's complaint", () => {
    const result = addDeterministicSafetyFlags(
      createAnalysis(),
      "AI: 胸の痛みや息苦しさはありませんか？\n本人: 特にないよ。",
    );

    expect(result.safetyFlags).toEqual([]);
  });
});

describe("normalizeAnalysisOutput", () => {
  it("removes an empty optional turnId", () => {
    expect(
      normalizeAnalysisOutput({
        speaker: "user",
        text: "鳥を見るのが好き。",
        turnId: "",
      }),
    ).toEqual({ speaker: "user", text: "鳥を見るのが好き。" });
  });

  it("clears unsupported content when an observation is unknown", () => {
    expect(normalizeAnalysisOutput({
      status: "unknown",
      summary: "根拠のない要約",
      evidence: [{ speaker: "user", text: "根拠候補" }],
      conflictingEvidence: true,
    })).toEqual({
      status: "unknown",
      summary: null,
      evidence: [],
      conflictingEvidence: false,
    });
  });

  it("downgrades a known observation without evidence instead of inventing it", () => {
    expect(normalizeAnalysisOutput({
      status: "reported_state",
      summary: "食事についての要約",
      evidence: [],
      conflictingEvidence: false,
    })).toEqual({
      status: "unknown",
      summary: null,
      evidence: [],
      conflictingEvidence: false,
    });
  });
});

import type { TranscriptAnalysis } from "../../apps/voice-gateway/src/analysis/analysis-schema.js";

export function createAnalysisFixture(analyzedAt = "2026-08-30T00:00:00.000Z"): TranscriptAnalysis {
  const unknownObservation = { status: "unknown" as const, summary: null, evidence: [], conflictingEvidence: false };
  const unknownConversationFeature = { status: "unknown" as const, observation: null, count: null, evidence: [], source: "transcript" as const };
  const unknownVoiceFeature = { status: "unknown" as const, observation: null, evidenceDescription: null, source: "audio" as const };
  return {
    status: "normal",
    dailyState: {
      meal: unknownObservation, hydration: unknownObservation, swallowing: unknownObservation,
      sleep: unknownObservation, daytimeSleepiness: unknownObservation,
      dayNightReversal: unknownObservation, outing: unknownObservation,
      activity: unknownObservation, medication: unknownObservation,
      urination: unknownObservation, bowelMovement: unknownObservation,
      mood: unknownObservation, physicalCondition: unknownObservation,
      schedule: unknownObservation,
    },
    mealDetails: { appetite: unknownObservation, amount: unknownObservation },
    reportedMeasurements: [],
    conversationFeatures: {
      responseDelay: unknownConversationFeature, speechAmount: unknownConversationFeature,
      repetition: unknownConversationFeature, conversationAlignment: unknownConversationFeature,
      dateOrientation: unknownConversationFeature, recentEventRecall: unknownConversationFeature,
    },
    voiceFeatures: { volume: unknownVoiceFeature, speechRate: unknownVoiceFeature, articulation: unknownVoiceFeature },
    baselineChanges: [], safetyFlags: [], shareCandidates: [], nextCallTopics: [],
    previousFollowUps: [], conversationNotes: [],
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
    baselineInfo: { status: "insufficient_history", historyCount: 0, minimumSamples: 3, windowSize: 30, maxAgeDays: 30 },
    analysisMetadata: { analyzedAt },
  };
}

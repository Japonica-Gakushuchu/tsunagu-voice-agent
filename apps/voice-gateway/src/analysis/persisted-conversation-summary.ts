import type { TranscriptAnalysis } from "./analysis-schema.js";

const STATUS_LABELS = {
  normal: "普段通り",
  attention: "注意して確認",
  review_required: "人による確認が必要",
} as const;

const DAILY_STATE_LABELS = {
  meal: "食事",
  sleep: "睡眠",
  outing: "外出",
  mood: "気分",
  activity: "活動",
  physicalCondition: "体調",
} as const;

export function buildPersistedConversationSummary(analysis: TranscriptAnalysis): string {
  const details = Object.entries(DAILY_STATE_LABELS).flatMap(([key, label]) => {
    const state = analysis.dailyState[key as keyof typeof analysis.dailyState];
    return state.summary ? [`${label}: ${state.summary.replace(/\s+/gu, " ").trim()}`] : [];
  });
  const topics = analysis.nextCallTopics.slice(0, 3).map((topic) =>
    `次回: ${topic.topic.replace(/\s+/gu, " ").trim()}`,
  );
  return [
    `判定: ${STATUS_LABELS[analysis.status]}`,
    ...details,
    ...topics,
  ].join("\n").slice(0, 2_000);
}

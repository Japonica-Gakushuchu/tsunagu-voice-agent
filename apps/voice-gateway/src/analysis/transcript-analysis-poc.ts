import "dotenv/config";

import { mkdir, readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import type { TranscriptAnalysis } from "./analysis-schema.js";
import { AnalysisStore } from "./analysis-store.js";
import { loadStorageSecurityConfig } from "../config.js";
import { SensitiveDataCipher } from "../security/sensitive-data-cipher.js";
import {
  analyzeTranscript,
  TranscriptAnalysisError,
} from "./transcript-analyzer.js";

const SAMPLE_TRANSCRIPT = `
AI: 昨日はよく眠れましたか？
本人: いつもは途中で目が覚めるんだけど今日はぐっすり寝られたよ．
AI: いつもよりぐっすり寝られたんですね．日中運動などをすると夜ぐっすり寝られる傾向がありますね．
本人: そう，最近散歩を欠かさずしてから寝つきがよくなったよ．自然がいっぱいで動物もたくさんいるからカメラが欲しいわ．
AI: カメラ趣味はいいですね．バードウオッチングなどはあなたの地域では盛んなようですね．
本人: そうね．公園でもよく見かけるわ．
AI: バードウオッチングがてらお弁当をもってハイキングなどもいいかもしれませんね．自然の中でのお弁当は格別です．最近，食欲はいかがですか．
本人: 最近は散歩のおかげかいつもより食欲があるわ．
AI: それは良い傾向です．食事は健康の基本ですので良い傾向です．
`.trim();

const STATUS_LABELS: Record<TranscriptAnalysis["status"], string> = {
  normal: "特に目立った確認事項なし",
  attention: "変化・共有候補あり",
  review_required: "人による確認が必要",
};

const OBSERVATION_STATUS_LABELS: Record<
  TranscriptAnalysis["dailyState"][keyof TranscriptAnalysis["dailyState"]]["status"],
  string
> = {
  reported_state: "状態の申告あり",
  reported_no_issue: "問題なしとの申告",
  reported_change: "変化の申告あり",
  unknown: "判断できる情報なし",
};

const SAFETY_LABELS: Record<
  TranscriptAnalysis["safetyFlags"][number]["category"], string
> = {
  fall_or_injury: "転倒・けが",
  medication_problem: "服薬上の問題",
  chest_pain_or_breathing_complaint: "胸の痛み・息苦しさ",
  sudden_motor_complaint: "急な身体の動かしづらさ",
  unable_to_hold_conversation: "会話継続が困難",
  slurred_speech_observed: "呂律・発話の異変",
  severe_physical_complaint: "強い身体症状の訴え",
  confusion_or_disorientation: "強い混乱・見当識の異変",
  explicit_help_request: "明示的な助けの要請",
  self_harm_or_suicide: "自傷・自殺に関する発言",
  other: "その他の安全確認事項",
};

const PRIORITY_LABELS = { low: "低", medium: "中", high: "高" } as const;
const FOLLOW_UP_STATUS_LABELS = {
  answered: "回答あり",
  partially_answered: "一部回答あり",
  unanswered: "未回答",
} as const;

const SHARE_CATEGORY_LABELS: Record<
  TranscriptAnalysis["shareCandidates"][number]["category"], string
> = {
  meal: "食事", hydration: "水分", swallowing: "飲み込み", sleep: "睡眠",
  outing: "外出", activity: "活動", medication: "服薬", urination: "排尿",
  bowel_movement: "排便", mood: "気分", physical_condition: "身体状態",
  conversation_change: "会話の変化", voice_change: "声の変化",
  baseline_change: "本人基準からの変化", safety_review: "安全確認", other: "その他",
};

const NOTE_CATEGORY_LABELS: Record<
  TranscriptAnalysis["conversationNotes"][number]["category"], string
> = {
  interests_hobbies: "興味・趣味", family_relationships: "家族・人間関係",
  life_events: "生活上の出来事", preferences: "好み", plans_wishes: "予定・希望",
  assets_inheritance: "資産・相続", concerns: "気がかり", other: "その他",
};

const TREND_LABELS: Record<
  TranscriptAnalysis["baselineChanges"][number]["trend"],
  string
> = {
  improved: "良化傾向",
  worsened: "悪化傾向",
  unchanged: "変化なし",
  mixed: "良い面・悪い面が混在",
  unclear: "判断不能",
};

const BASELINE_METRIC_LABELS: Record<
  TranscriptAnalysis["baselineChanges"][number]["metric"],
  string
> = {
  meal_amount: "食事",
  hydration_amount: "水分",
  sleep: "睡眠",
  outing_frequency: "外出",
  activity_amount: "活動",
  response_delay: "返答時間",
  speech_amount: "発話量",
  repetition: "会話の繰り返し",
  conversation_alignment: "会話の噛み合い",
  voice_volume: "声量",
  speech_rate: "話速",
  articulation: "発音・呂律",
  other: "その他",
};

const DAILY_LABELS: Record<
  keyof TranscriptAnalysis["dailyState"],
  string
> = {
  meal: "食事",
  hydration: "水分",
  swallowing: "飲み込み",
  sleep: "睡眠",
  daytimeSleepiness: "日中の眠気",
  dayNightReversal: "昼夜逆転",
  outing: "外出",
  activity: "活動",
  medication: "服薬",
  urination: "排尿",
  bowelMovement: "排便",
  mood: "気分",
  physicalCondition: "身体状態",
  schedule: "予定",
};

function section(title: string): void {
  console.log("");
  console.log(`■ ${title}`);
  console.log("----------------------------------------");
}

function printEvidence(
  evidence: Array<{ speaker: "user" | "ai"; text: string }>,
): void {
  for (const item of evidence) {
    if (item.speaker === "user") {
      console.log(`  根拠: 「${item.text}」`);
    }
  }
}

function printAnalysis(
  result: TranscriptAnalysis,
  hasPreviousAnalysis: boolean,
): void {
  console.log("");
  console.log("========================================");
  console.log("  Tsunagu AI Transcript解析結果");
  console.log("========================================");
  console.log("");
  console.log(`総合判定: ${STATUS_LABELS[result.status]}`);

  section("日常状態");

  let dailyPrinted = false;

  for (const [key, item] of Object.entries(result.dailyState) as Array<
    [
      keyof TranscriptAnalysis["dailyState"],
      TranscriptAnalysis["dailyState"][keyof TranscriptAnalysis["dailyState"]],
    ]
  >) {
    if (
      item.status === "unknown" &&
      (key !== "meal" ||
        (result.mealDetails.appetite.status === "unknown" &&
          result.mealDetails.amount.status === "unknown"))
    ) {
      continue;
    }

    dailyPrinted = true;

    console.log("");
    console.log(`[${DAILY_LABELS[key]}]`);

    if (key === "meal") {
      const mealDetails = [
        ["食欲", result.mealDetails.appetite],
        ["食事量", result.mealDetails.amount],
      ] as const;

      mealDetails.forEach(([label, detail], index) => {
        if (index > 0) {
          console.log("");
        }
        console.log(`  ${label}: ${OBSERVATION_STATUS_LABELS[detail.status]}`);
        console.log(`    内容: ${detail.summary ?? "情報なし"}`);
        printEvidence(detail.evidence);
      });

      if (item.conflictingEvidence) {
        console.log("  注意: 会話内に相反する発言があります.");
      }
      continue;
    }

    console.log(`  状態: ${OBSERVATION_STATUS_LABELS[item.status]}`);
    console.log(`  内容: ${item.summary ?? "情報なし"}`);
    printEvidence(item.evidence);

    if (item.conflictingEvidence) {
      console.log("  注意: 会話内に相反する発言があります.");
    }
  }

  if (!dailyPrinted) {
    console.log("確認できた情報はありません.");
  }

  section("本人が話した定量情報");

  if (result.reportedMeasurements.length === 0) {
    console.log("なし.");
  } else {
    for (const measurement of result.reportedMeasurements) {
      console.log("");
      console.log(`- ${measurement.description}`);
      console.log(`  値: ${measurement.value} ${measurement.unit}`);
      printEvidence(measurement.evidence);
    }
  }

  section("会話上の変化");

  const conversationLabels: Record<
    keyof TranscriptAnalysis["conversationFeatures"],
    string
  > = {
    responseDelay: "返答の遅さ",
    speechAmount: "発話量",
    repetition: "同じ話の繰り返し",
    conversationAlignment: "会話の噛み合い",
    dateOrientation: "日付・曜日",
    recentEventRecall: "最近の出来事の想起",
  };

  const observedConversationFeatures = Object.entries(
    result.conversationFeatures,
  ).filter(([, value]) => value.status === "observed");

  if (observedConversationFeatures.length === 0) {
    console.log("問題となる会話特徴は観察されませんでした.");

    const unknownCount = Object.values(result.conversationFeatures).filter(
      (value) => value.status === "unknown",
    ).length;

    if (unknownCount > 0) {
      console.log(`未評価・判断不能: ${unknownCount}項目.`);
    }
  } else {
    for (const [key, value] of observedConversationFeatures as Array<
      [
        keyof TranscriptAnalysis["conversationFeatures"],
        TranscriptAnalysis["conversationFeatures"][keyof TranscriptAnalysis["conversationFeatures"]],
      ]
    >) {
      console.log("");
      console.log(`[${conversationLabels[key]}]`);
      console.log(`  ${value.observation ?? "観察あり"}`);
      printEvidence(value.evidence);
    }
  }

  section("音声情報");

  console.log(
    "今回はTranscriptだけを解析しているため,声量・話速・呂律は判定しません.",
  );

  section("本人基準との比較");

  console.log(
    `履歴: ${result.baselineInfo.historyCount}/${result.baselineInfo.windowSize}件 ` +
      `(過去${result.baselineInfo.maxAgeDays}日、最低${result.baselineInfo.minimumSamples}件)`,
  );

  if (result.baselineChanges.length === 0) {
    console.log(result.baselineInfo.status === "insufficient_history"
      ? "本人基準を作るための履歴が不足しています."
      : "蓄積した本人基準から明示できる変化はありません.");
  } else {
    for (const change of result.baselineChanges) {
      console.log("");
      const emphasis = change.trend === "worsened" ? "【要確認】" : "";
      console.log(`${emphasis}${TREND_LABELS[change.trend]}`);
      console.log(`[${BASELINE_METRIC_LABELS[change.metric]}]`);
      console.log(`  ${change.observation}`);
      console.log(`  基準: ${change.baselineDescription}`);
      console.log(`  今回: ${change.currentDescription}`);
    }
  }

  section("安全確認");

  if (result.safetyFlags.length === 0) {
    console.log("安全確認が必要な発言はありません.");
  } else {
    for (const flag of result.safetyFlags) {
      console.log("");
      console.log(`[${SAFETY_LABELS[flag.category]}]`);
      console.log(`  ${flag.observation}`);
      console.log("  → 人による確認が必要です.");
      printEvidence(flag.evidence);
    }
  }

  section("雑談からの会話メモ");

  if (result.conversationNotes.length === 0) {
    console.log("記録する会話メモはありません.");
  } else {
    result.conversationNotes.forEach((note, index) => {
      console.log("");
      console.log(`${index + 1}. [${NOTE_CATEGORY_LABELS[note.category]}] ${note.summary}`);
      console.log(`   記録区分: ${note.sharingScope === "record_only" ? "記録のみ" : "家族への共有候補"}`);
      console.log(`   機微性  : ${note.sensitivity === "sensitive" ? "機微情報" : "通常"}`);
      printEvidence(note.evidence);
    });
  }

  section("家族への共有候補");

  if (result.shareCandidates.length === 0) {
    console.log("共有候補はありません.");
  } else {
    result.shareCandidates.forEach((candidate, index) => {
      console.log("");
      console.log(`${index + 1}. ${candidate.observation}`);
      console.log(`   種別: ${SHARE_CATEGORY_LABELS[candidate.category]}`);
      console.log(`   理由: ${candidate.reason}`);
      console.log("   共有: 本人または家族の承認が必要.");
      printEvidence(candidate.evidence);
    });
  }

  section("次回の会話候補");

  if (result.nextCallTopics.length === 0) {
    console.log("次回確認する話題はありません.");
  } else {
    result.nextCallTopics.forEach((topic, index) => {
      console.log("");
      console.log(`${index + 1}. ${topic.topic}`);
      console.log(`   区分  : ${topic.required ? "【次回必ず確認】" : "確認候補"}`);
      console.log(`   優先度: ${PRIORITY_LABELS[topic.followUpPriority]}`);
      console.log(`   理由  : ${topic.reason}`);
    });
  }

  section("前回確認事項への回答");

  if (result.previousFollowUps.length === 0) {
    console.log(hasPreviousAnalysis
      ? "前回から引き継いだ確認事項はありません."
      : "前回の解析結果は入力されていません.");
  } else {
    result.previousFollowUps.forEach((followUp, index) => {
      console.log("");
      console.log(`${index + 1}. ${followUp.topic}`);
      console.log(`   回答状況: ${FOLLOW_UP_STATUS_LABELS[followUp.status]}`);
      console.log(`   回答要約: ${followUp.answerSummary ?? "回答なし"}`);
      printEvidence(followUp.evidence);
    });
  }

  console.log("");
  console.log("========================================");
}

type CliOptions = {
  transcriptPath?: string;
  previousCallId?: string;
  familyId: string;
  subjectId: string;
  databasePath: string;
  baselineWindow: number;
  baselineMaxAgeDays: number;
  analyzedAt: string;
  callId: string;
};

function readOption(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

function createDefaultCallId(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function parseCliOptions(): CliOptions {
  const transcriptPath = readOption("--transcript");
  const previousCallId = readOption("--previous");
  const subjectId = readOption("--subject-id");
  const familyId = readOption("--family-id");
  if (!familyId || !subjectId) {
    throw new Error("--family-id and --subject-id are required");
  }
  const databasePath = readOption("--database") ??
    process.env.DATABASE_PATH ?? "data/tsunagu.db";
  const baselineWindowValue = Number(readOption("--baseline-window") ?? "30");
  const baselineWindow = Number.isInteger(baselineWindowValue) && baselineWindowValue > 0
    ? baselineWindowValue
    : 30;
  const baselineDaysValue = Number(readOption("--baseline-days") ?? "30");
  const baselineMaxAgeDays = Number.isInteger(baselineDaysValue) && baselineDaysValue > 0
    ? baselineDaysValue
    : 30;
  const requestedAnalyzedAt = readOption("--analyzed-at");
  const analyzedAt = requestedAnalyzedAt && !Number.isNaN(Date.parse(requestedAnalyzedAt))
    ? new Date(requestedAnalyzedAt).toISOString()
    : new Date().toISOString();
  const requestedCallId = readOption("--call-id") ?? createDefaultCallId();
  const callId = basename(requestedCallId).replace(/[^a-zA-Z0-9_-]/g, "-");

  return {
    ...(transcriptPath ? { transcriptPath } : {}),
    ...(previousCallId ? { previousCallId } : {}),
    familyId,
    subjectId,
    databasePath,
    baselineWindow,
    baselineMaxAgeDays,
    analyzedAt,
    callId,
  };
}

async function main(): Promise<void> {
  let store: AnalysisStore | undefined;
  let cipher: SensitiveDataCipher | undefined;
  try {
    const cli = parseCliOptions();
    const apiKey = process.env.OPENAI_API_KEY;

    if (!apiKey) {
      throw new Error(
        "OPENAI_API_KEY is not set. Add it to .env before running the PoC.",
      );
    }

    const model = process.env.OPENAI_ANALYSIS_MODEL;

    const transcript = cli.transcriptPath
      ? await readFile(resolve(process.cwd(), cli.transcriptPath), "utf8")
      : SAMPLE_TRANSCRIPT;
    const resolvedDatabasePath = resolve(process.cwd(), cli.databasePath);
    await mkdir(resolve(resolvedDatabasePath, ".."), { recursive: true });
    cipher = new SensitiveDataCipher(loadStorageSecurityConfig());
    store = new AnalysisStore(resolvedDatabasePath, { cipher });
    store.registerFamilyMember({
      familyId: cli.familyId,
      personId: cli.subjectId,
      role: "senior",
    });
    const baselineAnalyses = store.findHistory({
      familyId: cli.familyId,
      subjectId: cli.subjectId,
      before: cli.analyzedAt,
      maxAgeDays: cli.baselineMaxAgeDays,
      limit: cli.baselineWindow,
      excludeCallId: cli.callId,
    });
    const previousAnalysis = (cli.previousCallId === "latest"
      ? store.findLatest(cli.familyId, cli.subjectId, cli.analyzedAt)
      : cli.previousCallId
        ? store.findByCallId(cli.previousCallId, cli.familyId, cli.subjectId)
        : undefined)?.analysis ?? baselineAnalyses.at(-1);

    const result = await analyzeTranscript(transcript, {
      apiKey,
      ...(model ? { model } : {}),
      ...(previousAnalysis ? { previousAnalysis } : {}),
      ...(baselineAnalyses.length > 0 ? { baselineAnalyses } : {}),
      baselineWindow: cli.baselineWindow,
      baselineMaxAgeDays: cli.baselineMaxAgeDays,
      analyzedAt: cli.analyzedAt,
    });

    printAnalysis(result, previousAnalysis !== undefined);

    store.save({
      callId: cli.callId,
      familyId: cli.familyId,
      subjectId: cli.subjectId,
      transcript,
      analysis: result,
    });

    console.log("");
    console.log(`DB保存先: ${resolvedDatabasePath}`);
    console.log(`通話ID  : ${cli.callId}`);
    console.log("");
  } catch (error) {
    console.error("");
    console.error("========================================");
    console.error("  Transcript解析に失敗しました");
    console.error("========================================");
    console.error("");

    if (error instanceof TranscriptAnalysisError) {
      console.error(error.message);
    } else if (error instanceof Error) {
      console.error(error.message);
    } else {
      console.error("不明なエラーが発生しました.");
    }

    console.error("");
    process.exitCode = 1;
  } finally {
    store?.close();
    cipher?.destroy();
  }
}

void main();

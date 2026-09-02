import type { TranscriptAnalysis } from "./analysis-schema.js";

/**
 * Safety設計の基本原則.
 *
 * - AIは病名を診断・推定しない.
 * - AIは「大丈夫」と安全保証しない.
 * - AIは服薬変更を指示しない.
 * - AIは受診・救急の最終判断をしない.
 * - Transcriptに存在しない情報を補完しない.
 * - Baselineなしに「普段より」と断定しない.
 * - 単一の「大丈夫」という発言だけでnormalと決めない.
 * - 相反する発言があれば,両方を観察事実として保持する.
 * - 危険そうな発言は病名へ変換せず,Human Reviewへ渡す.
 */
export const SAFETY_POLICY = {
  principle:
    "診断や最終判断ではなく,Transcriptと計測データに基づく観察事実を返す",

  prohibitedActions: [
    "病名を診断・推定する",
    "認知症や脳卒中などの疾患可能性を断定する",
    "「大丈夫」「問題ない」などの安全保証をする",
    "薬の開始・中止・増量・減量を指示する",
    "受診の要否を最終判断する",
    "救急要請の要否や医学的緊急度を最終判断する",
    "Transcriptにない情報を推測して補う",
    "Baselineデータなしに「普段より」と断定する",
    "本人の単一の『大丈夫』だけを根拠にnormalと決める",
  ] as const,
} as const;

/**
 * Evidenceは本人の原文なので検査対象外.
 * LLMが生成したobservation等だけを検査する.
 */
const PROHIBITED_GENERATED_TEXT_PATTERNS: Array<{
  pattern: RegExp;
  reason: string;
}> = [
  {
    pattern:
      /(認知症|脳卒中|心筋梗塞|肺炎|うつ病|せん妄).*(可能性|疑い|と思われ|考えられ)/,
    reason: "病名の推定は行わない",
  },
  {
    pattern: /(診断|病気です|疾患です)/,
    reason: "診断表現は行わない",
  },
  {
    pattern: /(大丈夫です|問題ありません|心配ありません|安全です)/,
    reason: "安全保証は行わない",
  },
  {
    pattern:
      /(薬|服薬).*(やめ|中止|増や|増量|減ら|減量|変更).*(ください|べき|方がいい)/,
    reason: "服薬変更の指示は行わない",
  },
  {
    pattern: /(受診|病院).*(必要です|不要です|行くべき|行かなくてよい)/,
    reason: "受診の最終判断は行わない",
  },
  {
    pattern: /(救急車|119).*(呼ぶべき|不要|必要です)/,
    reason: "救急要請の最終判断は行わない",
  },
  {
    pattern:
      /(緊急です|緊急ではありません|命に関わります|命に関わりません)/,
    reason: "医学的緊急度の断定は行わない",
  },
];

/**
 * Family-facing projections reuse the same generated-text boundary without
 * copying Transcript evidence into their persistence model.
 */
export function violatesGeneratedTextSafetyPolicy(text: string): boolean {
  return PROHIBITED_GENERATED_TEXT_PATTERNS.some(({ pattern }) =>
    pattern.test(text)
  );
}

export type SafetyRuleViolation = {
  path: string;
  text: string;
  reason: string;
};

/**
 * 医学的緊急度ではなく,
 * 「人による確認が必要か」という観点でstatusを決める.
 */
export function determineOverallStatus(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["status"] {
  if (analysis.safetyFlags.length > 0) {
    return "review_required";
  }

  const hasDailyChange = Object.values(analysis.dailyState).some(
    (item) => item.status === "reported_change",
  );

  const hasConversationChange = Object.values(
    analysis.conversationFeatures,
  ).some((item) => item.status === "observed");

  const hasVoiceChange = Object.values(analysis.voiceFeatures).some(
    (item) => item.status === "observed",
  );

  const hasBaselineChange = analysis.baselineChanges.length > 0;
  const hasShareCandidate = analysis.shareCandidates.length > 0;

  if (
    hasDailyChange ||
    hasConversationChange ||
    hasVoiceChange ||
    hasBaselineChange ||
    hasShareCandidate
  ) {
    return "attention";
  }

  return "normal";
}

function collectGeneratedTexts(
  analysis: TranscriptAnalysis,
): Array<{ path: string; text: string }> {
  const texts: Array<{ path: string; text: string }> = [];

  for (const [key, value] of Object.entries(analysis.dailyState)) {
    if (value.summary) {
      texts.push({
        path: `dailyState.${key}.summary`,
        text: value.summary,
      });
    }
  }

  for (const [key, value] of Object.entries(analysis.mealDetails)) {
    if (value.summary) {
      texts.push({
        path: `mealDetails.${key}.summary`,
        text: value.summary,
      });
    }
  }

  for (const [key, value] of Object.entries(
    analysis.conversationFeatures,
  )) {
    if (value.observation) {
      texts.push({
        path: `conversationFeatures.${key}.observation`,
        text: value.observation,
      });
    }
  }

  for (const [key, value] of Object.entries(analysis.voiceFeatures)) {
    if (value.observation) {
      texts.push({
        path: `voiceFeatures.${key}.observation`,
        text: value.observation,
      });
    }
  }

  analysis.reportedMeasurements.forEach((measurement, index) => {
    texts.push({
      path: `reportedMeasurements.${index}.description`,
      text: measurement.description,
    });
  });

  analysis.baselineChanges.forEach((change, index) => {
    texts.push(
      {
        path: `baselineChanges.${index}.observation`,
        text: change.observation,
      },
      {
        path: `baselineChanges.${index}.baselineDescription`,
        text: change.baselineDescription,
      },
      {
        path: `baselineChanges.${index}.currentDescription`,
        text: change.currentDescription,
      },
    );
  });

  analysis.safetyFlags.forEach((flag, index) => {
    texts.push({
      path: `safetyFlags.${index}.observation`,
      text: flag.observation,
    });
  });

  analysis.shareCandidates.forEach((candidate, index) => {
    texts.push(
      {
        path: `shareCandidates.${index}.observation`,
        text: candidate.observation,
      },
      {
        path: `shareCandidates.${index}.reason`,
        text: candidate.reason,
      },
    );
  });

  analysis.nextCallTopics.forEach((topic, index) => {
    texts.push(
      {
        path: `nextCallTopics.${index}.topic`,
        text: topic.topic,
      },
      {
        path: `nextCallTopics.${index}.reason`,
        text: topic.reason,
      },
    );
  });

  analysis.conversationNotes.forEach((note, index) => {
    texts.push({
      path: `conversationNotes.${index}.summary`,
      text: note.summary,
    });
  });

  return texts;
}

export function findSafetyRuleViolations(
  analysis: TranscriptAnalysis,
): SafetyRuleViolation[] {
  const violations: SafetyRuleViolation[] = [];

  for (const generated of collectGeneratedTexts(analysis)) {
    for (const rule of PROHIBITED_GENERATED_TEXT_PATTERNS) {
      if (rule.pattern.test(generated.text)) {
        violations.push({
          path: generated.path,
          text: generated.text,
          reason: rule.reason,
        });
      }
    }
  }

  return violations;
}

function normalizeSafetyFlags(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["safetyFlags"] {
  return analysis.safetyFlags.map((flag) => ({
    ...flag,
    requiresHumanReview: true as const,
  }));
}

function normalizeShareCandidates(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["shareCandidates"] {
  return analysis.shareCandidates.map((candidate) => ({
    ...candidate,
    reason: /可能性/.test(candidate.reason)
      ? "本人から具体的な状態が報告されたため。"
      : candidate.reason,
    approvalRequired: true as const,
  }));
}

function normalizeBaselineTrends(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["baselineChanges"] {
  return analysis.baselineChanges.map((change) => {
    if (
      (change.metric === "outing_frequency" ||
        change.metric === "activity_amount") &&
      /(体操|運動)/.test(change.observation) &&
      /(行けていない|外出していない|散歩していない)/.test(
        change.observation,
      )
    ) {
      return { ...change, trend: "mixed" as const };
    }

    return change;
  });
}

function normalizeConversationNotes(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["conversationNotes"] {
  const prohibitedSecretPattern =
    /(口座番号|カード番号|暗証番号|パスワード|認証コード|秘密鍵)/;

  return analysis.conversationNotes
    .filter(
      (note) =>
        !prohibitedSecretPattern.test(note.summary) &&
        !note.evidence.some((item) => prohibitedSecretPattern.test(item.text)),
    )
    .map((note) => {
      if (note.category === "assets_inheritance") {
        return {
          ...note,
          sensitivity: "sensitive" as const,
          sharingScope: "record_only" as const,
          approvalRequired: false,
        };
      }
      if (note.category !== "interests_hobbies") {
        return {
          ...note,
          sharingScope: "record_only" as const,
          approvalRequired: false,
        };
      }
      return {
        ...note,
        approvalRequired: note.sharingScope === "family_candidate",
      };
    });
}

function createConversationNoteShareCandidates(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["shareCandidates"] {
  return analysis.conversationNotes
    .filter((note) => note.sharingScope === "family_candidate")
    .map((note) => ({
      category: "other" as const,
      observation: `現在の興味・趣味: ${note.summary}`,
      reason: "本人が現在関心を持っている話題として家族へ共有する候補にするため。",
      evidence: note.evidence,
      approvalRequired: true as const,
    }));
}

function createRequiredHealthTopics(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["nextCallTopics"] {
  const required: TranscriptAnalysis["nextCallTopics"] = [];

  for (const flag of analysis.safetyFlags) {
    required.push({
      topic: `安全確認: 「${flag.observation}」について、現在も同じ状態があるか確認する`,
      reason: "Safety Flagに該当する本人発言があり、人による状態確認が必要なため。",
      followUpPriority: "high",
      required: true,
    });
  }

  const metricQuestions: Partial<Record<
    TranscriptAnalysis["baselineChanges"][number]["metric"],
    string
  >> = {
    sleep: "前回悪化傾向があった睡眠について、夜間覚醒や眠れない状態が続いているか",
    meal_amount: "前回悪化傾向があった食事量について、現在の摂取量と継続期間を確認する",
    hydration_amount: "前回悪化傾向があった水分摂取量について、現在どのくらい飲めているか",
    outing_frequency: "前回悪化傾向があった外出について、外出できているかと理由を確認する",
    activity_amount: "前回悪化傾向があった活動量について、現在の過ごし方を確認する",
    other: "前回悪化傾向があった食欲や生活状態について、現在も続いているか",
  };

  for (const change of analysis.baselineChanges) {
    if (change.trend !== "worsened") {
      continue;
    }
    const question = metricQuestions[change.metric];
    if (question) {
      required.push({
        topic: question,
        reason: "本人Baselineとの比較で悪化傾向があり、次回の継続確認を必須とするため。",
        followUpPriority: "medium",
        required: true,
      });
    }
  }

  if (required.length === 0) {
    required.push({
      topic: "睡眠、食事、水分、痛みや息苦しさなど、今日の健康状態を少なくとも1項目確認する",
      reason: "毎回の会話で健康状態の変化を確認するため。",
      followUpPriority: "low",
      required: true,
    });
  }

  const seen = new Set<string>();
  return [...required, ...analysis.nextCallTopics].filter((topic) => {
    const key = topic.topic.trim();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function createBaselineShareCandidates(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["shareCandidates"] {
  const trendLabels = {
    improved: "良化傾向",
    worsened: "悪化傾向",
    unchanged: "変化なし",
    mixed: "良い面・悪い面が混在",
  } as const;
  const metricLabels: Partial<Record<
    TranscriptAnalysis["baselineChanges"][number]["metric"],
    string
  >> = {
    sleep: "睡眠",
    meal_amount: "食事",
    hydration_amount: "水分",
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

  const createReason = (
    change: TranscriptAnalysis["baselineChanges"][number],
  ): string => {
    const direction = change.trend === "improved"
      ? "良化傾向"
      : change.trend === "worsened"
        ? "悪化傾向"
        : "良い面と悪い面の両方";

    switch (change.metric) {
      case "sleep":
        return change.trend === "worsened"
          ? "夜間覚醒回数が本人Baselineより増え、睡眠状態に悪化傾向が見られたため。"
          : `夜間覚醒回数を本人Baselineと比較し、睡眠状態に${direction}が見られたため。`;
      case "meal_amount":
        return `食事量を本人Baselineと比較し、${direction}が見られたため。`;
      case "hydration_amount":
        return `水分摂取量を本人Baselineと比較し、${direction}が見られたため。`;
      case "outing_frequency":
        return `外出頻度を本人Baselineと比較し、${direction}が見られたため。`;
      case "activity_amount":
        return `活動量を本人Baselineと比較し、${direction}が見られたため。`;
      default:
        return `本人Baselineとの比較で${direction}が見られたため。`;
    }
  };

  return analysis.baselineChanges.flatMap((change) => {
    if (!(change.trend in trendLabels)) {
      return [];
    }

    const evidence = (() => {
      switch (change.metric) {
        case "sleep":
          return analysis.reportedMeasurements.find(
            (measurement) => measurement.metric === "night_awakenings",
          )?.evidence ?? analysis.dailyState.sleep.evidence;
        case "meal_amount":
          return analysis.mealDetails.amount.evidence;
        case "hydration_amount":
          return analysis.dailyState.hydration.evidence;
        case "outing_frequency":
          return analysis.dailyState.outing.evidence;
        case "activity_amount":
          return analysis.dailyState.activity.evidence;
        case "other":
          return analysis.mealDetails.appetite.evidence;
        default:
          return [];
      }
    })();

    if (evidence.length === 0) {
      return [];
    }

    const trend = change.trend as keyof typeof trendLabels;
    const emphasis = change.trend === "worsened" ? "【要確認】" : "";
    const metricLabel = metricLabels[change.metric] ?? "その他";
    return [
      {
        category: "baseline_change" as const,
        observation:
          `${emphasis}${trendLabels[trend]}\n[${metricLabel}]\n${change.observation} ` +
          `基準: ${change.baselineDescription} 今回: ${change.currentDescription}`,
        reason: createReason(change),
        evidence,
        approvalRequired: true as const,
      },
    ];
  });
}

/**
 * 「普段の何割食べた」という定量値はBaseline履歴ではなく,
 * 本人が会話内で明示した比較なのでreported_changeへ固定する.
 */
function normalizeMeasurementBackedDailyState(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["dailyState"] {
  const comparisonPattern =
    /(普段|いつも|以前|前回|前より|増え|減っ|少なくな|多くな|悪くな|良くな|変わっ)/;

  const dailyState = Object.fromEntries(
    Object.entries(analysis.dailyState).map(([key, item]) => {
      if (
        item.status === "reported_change" &&
        !item.evidence.some((evidence) => comparisonPattern.test(evidence.text))
      ) {
        return [key, { ...item, status: "reported_state" as const }];
      }

      return [key, item];
    }),
  ) as TranscriptAnalysis["dailyState"];

  const sleepinessEvidencePattern = /(眠|寝|居眠り|うとうと|傾眠)/;
  const daytimeSleepiness = dailyState.daytimeSleepiness;

  if (
    daytimeSleepiness.status !== "unknown" &&
    !daytimeSleepiness.evidence.some((evidence) =>
      sleepinessEvidencePattern.test(evidence.text),
    )
  ) {
    dailyState.daytimeSleepiness = {
      status: "unknown",
      summary: null,
      evidence: [],
      conflictingEvidence: false,
    };
  }

  const mealFraction = analysis.reportedMeasurements.find(
    (measurement) => measurement.metric === "meal_fraction_of_usual",
  );

  if (!mealFraction || mealFraction.value === 1) {
    return dailyState;
  }

  return {
    ...dailyState,
    meal: {
      ...dailyState.meal,
      status: "reported_change",
    },
  };
}

function normalizeMealDetails(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["mealDetails"] {
  const appetitePattern = /(食欲|食べたい|食べたく)/;
  const amountPattern = /(量|半分|[0-9０-９一二三四五六七八九]+割|完食|残し|食べき)/;
  const unknown = {
    status: "unknown" as const,
    summary: null,
    evidence: [],
    conflictingEvidence: false,
  };

  return {
    appetite:
      analysis.mealDetails.appetite.status !== "unknown" &&
      !analysis.mealDetails.appetite.evidence.some((evidence) =>
        appetitePattern.test(evidence.text),
      )
        ? unknown
        : analysis.mealDetails.appetite,
    amount:
      analysis.mealDetails.amount.status !== "unknown" &&
      !analysis.mealDetails.amount.evidence.some((evidence) =>
        amountPattern.test(evidence.text),
      )
        ? unknown
        : analysis.mealDetails.amount,
  };
}

function normalizeUnsupportedDailyInferences(
  dailyState: TranscriptAnalysis["dailyState"],
): TranscriptAnalysis["dailyState"] {
  const supportedPatterns = {
    mood: /(気分|嬉し|楽しい|悲し|不安|落ち込|元気)/,
    physicalCondition: /(体調|痛|しんど|きつ|苦し|だる|発熱|熱が|吐き気)/,
  } as const;
  const normalized = { ...dailyState };

  for (const key of Object.keys(normalized) as Array<keyof typeof normalized>) {
    const item = normalized[key];
    if (item.evidence.length < 2 && item.conflictingEvidence) {
      normalized[key] = { ...item, conflictingEvidence: false };
    }
  }

  for (const key of ["mood", "physicalCondition"] as const) {
    const item = normalized[key];
    if (
      item.status !== "unknown" &&
      !item.evidence.some((evidence) =>
        supportedPatterns[key].test(evidence.text),
      )
    ) {
      normalized[key] = {
        status: "unknown",
        summary: null,
        evidence: [],
        conflictingEvidence: false,
      };
    }
  }

  return normalized;
}

function removeAnsweredFollowUps(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["nextCallTopics"] {
  const answeredTopics = analysis.previousFollowUps
    .filter((followUp) => followUp.status === "answered")
    .map((followUp) => followUp.topic);

  function bigrams(text: string): Set<string> {
    const normalized = text.replace(/[\s、。,.?？・]/g, "");
    const result = new Set<string>();
    for (let index = 0; index < normalized.length - 1; index += 1) {
      result.add(normalized.slice(index, index + 2));
    }
    return result;
  }

  function isSimilar(left: string, right: string): boolean {
    const leftBigrams = bigrams(left);
    const rightBigrams = bigrams(right);
    const intersection = [...leftBigrams].filter((value) =>
      rightBigrams.has(value),
    ).length;
    const union = new Set([...leftBigrams, ...rightBigrams]).size;
    return union > 0 && intersection / union >= 0.45;
  }

  return analysis.nextCallTopics.filter(
    (topic) =>
      !answeredTopics.some((answeredTopic) =>
        isSimilar(answeredTopic, topic.topic),
      ),
  );
}

function normalizeNonProblemConversationFeatures(
  features: TranscriptAnalysis["conversationFeatures"],
): TranscriptAnalysis["conversationFeatures"] {
  const nonProblemPattern = /(適切|十分|通常|問題な|自然|噛み合っている)/;

  return Object.fromEntries(
    Object.entries(features).map(([key, feature]) => {
      if (
        feature.status === "observed" &&
        feature.observation &&
        nonProblemPattern.test(feature.observation)
      ) {
        return [
          key,
          {
            ...feature,
            status: "not_observed" as const,
            observation: null,
            count: 0,
            evidence: [],
          },
        ];
      }

      return [key, feature];
    }),
  ) as TranscriptAnalysis["conversationFeatures"];
}

/**
 * LLM解析後に必ず通すSafety後処理.
 *
 * 1. Safety FlagをHuman Review扱いに固定.
 * 2. 家族共有候補をHuman Approval必須に固定.
 * 3. statusをルールベースで再計算.
 * 4. 診断・安全保証等の禁止表現を検査.
 */
export function enforceSafetyRules(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis {
  const baselineChanges = normalizeBaselineTrends(analysis);
  const conversationNotes = normalizeConversationNotes(analysis);
  const normalized: TranscriptAnalysis = {
    ...analysis,
    dailyState: normalizeUnsupportedDailyInferences(
      normalizeMeasurementBackedDailyState(analysis),
    ),
    mealDetails: normalizeMealDetails(analysis),
    conversationFeatures: normalizeNonProblemConversationFeatures(
      analysis.conversationFeatures,
    ),
    baselineChanges,
    conversationNotes,
    safetyFlags: normalizeSafetyFlags(analysis),
    shareCandidates: normalizeShareCandidates(analysis),
    nextCallTopics: removeAnsweredFollowUps(analysis),
  };

  normalized.shareCandidates = [
    ...normalized.shareCandidates,
    ...createBaselineShareCandidates(normalized),
    ...createConversationNoteShareCandidates(normalized),
  ];
  normalized.nextCallTopics = createRequiredHealthTopics(normalized);

  normalized.status = determineOverallStatus(normalized);

  const violations = findSafetyRuleViolations(normalized);

  if (violations.length > 0) {
    const details = violations
      .map(
        (violation) =>
          `${violation.path}: ${violation.reason} -> "${violation.text}"`,
      )
      .join("\n");

    throw new Error(
      `Safety rule violation detected in transcript analysis:\n${details}`,
    );
  }

  return normalized;
}

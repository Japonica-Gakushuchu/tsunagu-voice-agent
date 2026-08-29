import type { TranscriptAnalysis } from "./analysis-schema.js";

/**
 * Safety設計の基本原則.
 *
 * - AIは診断しない.
 * - AIは「大丈夫」と安全保証しない.
 * - AIは服薬変更を指示しない.
 * - AIは受診・救急の最終判断をしない.
 * - Transcriptに存在しない事実を補完しない.
 * - Baselineなしに「普段より」と断定しない.
 * - 危険性を医学的に断定せず,人による確認対象として扱う.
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
  ] as const,
} as const;

/**
 * LLMが生成した「観察文」に含めてはいけない表現.
 *
 * Evidenceそのものには本人の発言として病名等が含まれる可能性があるため,
 * このチェックはLLMが生成したsummary / observation / reason等だけにかける.
 */
const PROHIBITED_GENERATED_TEXT_PATTERNS: Array<{
  pattern: RegExp;
  reason: string;
}> = [
  {
    pattern: /(認知症|脳卒中|心筋梗塞|肺炎|うつ病).*(可能性|疑い|と思われ|考えられ)/,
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
    pattern: /(薬|服薬).*(やめ|中止|増や|増量|減ら|減量|変更).*(ください|べき|方がいい)/,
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
    pattern: /(緊急です|緊急ではありません|命に関わります|命に関わりません)/,
    reason: "医学的緊急度の断定は行わない",
  },
];

export type SafetyRuleViolation = {
  path: string;
  text: string;
  reason: string;
};

/**
 * 医学的な緊急度ではなく,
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

  const hasBaselineChange = analysis.baselineChanges.length > 0;
  const hasFamilyObservation =
    analysis.familyShareableObservations.length > 0;

  if (hasDailyChange || hasBaselineChange || hasFamilyObservation) {
    return "attention";
  }

  return "normal";
}

/**
 * LLMが生成した文章だけを抽出する.
 * Transcript原文であるevidence.textは意図的に含めない.
 */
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

  analysis.familyShareableObservations.forEach(
    (observation, index) => {
      texts.push({
        path: `familyShareableObservations.${index}.observation`,
        text: observation.observation,
      });
    },
  );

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

  return texts;
}

/**
 * LLMの生成文に禁止表現が含まれていないか確認する.
 */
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

/**
 * Safety Flagはすべて「人による確認対象」であることを保証する.
 *
 * 現SchemaではrequiresHumanReviewがliteral(true)なので通常は不要だが,
 * Safety方針をコード上でも明示するため残している.
 */
function normalizeSafetyFlags(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis["safetyFlags"] {
  return analysis.safetyFlags.map((flag) => ({
    ...flag,
    requiresHumanReview: true as const,
  }));
}

/**
 * LLM解析後に必ず通すSafety後処理.
 *
 * 1. Safety Flagをhuman review扱いに固定.
 * 2. statusをルールベースで再計算.
 * 3. 診断・安全保証等の禁止表現を検査.
 *
 * 禁止表現が見つかった場合は例外を投げる.
 * 呼び出し側では,その結果を家族画面へ出さずログに残し,
 * 必要なら再生成または人間確認へ回す想定.
 */
export function enforceSafetyRules(
  analysis: TranscriptAnalysis,
): TranscriptAnalysis {
  const normalized: TranscriptAnalysis = {
    ...analysis,
    safetyFlags: normalizeSafetyFlags(analysis),
  };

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

import { z } from "zod";

export const conversationGoalNames = [
  "meal",
  "sleep",
  "outing",
  "mood",
  "activity",
  "health_self_report",
  "recent_events",
] as const;

export type ConversationGoalName = (typeof conversationGoalNames)[number];

export const conversationGoalStatusSchema = z.enum(["unknown", "observed"]);

export const conversationGoalStateSchema = z
  .object({
    meal: conversationGoalStatusSchema,
    sleep: conversationGoalStatusSchema,
    outing: conversationGoalStatusSchema,
    mood: conversationGoalStatusSchema,
    activity: conversationGoalStatusSchema,
    health_self_report: conversationGoalStatusSchema,
    recent_events: conversationGoalStatusSchema,
  })
  .strict();

export type ConversationGoalState = z.infer<
  typeof conversationGoalStateSchema
>;

export const conversationGoalCoverageSchema = z
  .object({
    meal: z.boolean(),
    sleep: z.boolean(),
    outing: z.boolean(),
    mood: z.boolean(),
    activity: z.boolean(),
    health_self_report: z.boolean(),
    recent_events: z.boolean(),
  })
  .strict();

export type ConversationGoalCoverage = z.infer<
  typeof conversationGoalCoverageSchema
>;

const EXPLICIT_MENTION_PATTERNS: Readonly<
  Record<ConversationGoalName, RegExp>
> = {
  meal:
    /(?:朝|昼|夕|晩)?(?:ご飯|ごはん|食事|朝食|昼食|夕食|晩ご飯)|食べ|飲食|お腹|食欲/,
  sleep: /睡眠|眠(?:い|れ|る|った)|寝(?:た|て|る|不足)|起き(?:た|て|る)|目覚/,
  outing:
    /外出|出かけ|買い物|(?:スーパー|公園|駅|お店|店|病院)(?:へ|に).{0,6}(?:行|出かけ)|電車|バス|散歩へ/,
  mood:
    /気分|気持ち|嬉し|楽し|悲し|寂し|不安|心配|落ち込|腹が立|機嫌/,
  activity:
    /活動|運動|体操|散歩|歩(?:いた|いて|く)|掃除|洗濯|料理|庭|手入れ|片付|買い物/,
  health_self_report:
    /体調|具合|調子|元気|痛|だる|疲れ|熱|咳|息苦|めまい|食欲|吐き気|食べたくない|食べられない/,
  recent_events:
    /今日|きょう|昨日|きのう|今朝|昨夜|さっき|先ほど|この前|最近|先週|先日/,
};

const THIRD_PARTY_SUBJECT_PATTERN =
  /(?:孫|息子|娘|友達|知人|家族|夫|妻|主人|母|父|先生|店員)(?:が|は)/;
const FIRST_PERSON_SUBJECT_PATTERN =
  /(?:私|わたし|僕|ぼく|俺|おれ|自分)(?:が|は|も)?/;

function explicitlyMentionsGoal(
  text: string,
  goal: ConversationGoalName,
): boolean {
  const sentences = text.split(/[。！？!?\n]+/).filter(Boolean);
  return sentences.some((sentence) => {
    if (
      goal !== "recent_events" &&
      THIRD_PARTY_SUBJECT_PATTERN.test(sentence) &&
      !FIRST_PERSON_SUBJECT_PATTERN.test(sentence)
    ) {
      return false;
    }
    return EXPLICIT_MENTION_PATTERNS[goal].test(sentence);
  });
}

export function createConversationGoalState(): ConversationGoalState {
  return {
    meal: "unknown",
    sleep: "unknown",
    outing: "unknown",
    mood: "unknown",
    activity: "unknown",
    health_self_report: "unknown",
    recent_events: "unknown",
  };
}

export function toConversationGoalCoverage(
  state: ConversationGoalState,
): ConversationGoalCoverage {
  return {
    meal: state.meal === "observed",
    sleep: state.sleep === "observed",
    outing: state.outing === "observed",
    mood: state.mood === "observed",
    activity: state.activity === "observed",
    health_self_report: state.health_self_report === "observed",
    recent_events: state.recent_events === "observed",
  };
}

/**
 * Tracks only whether the caller explicitly mentioned a life-context category.
 * It does not infer facts, severity, diagnoses, or family-facing conclusions.
 */
export class ConversationGoalTracker {
  readonly #state = createConversationGoalState();

  observeUserTranscript(text: string): readonly ConversationGoalName[] {
    const observed: ConversationGoalName[] = [];
    for (const goal of conversationGoalNames) {
      if (
        this.#state[goal] === "unknown" &&
        explicitlyMentionsGoal(text, goal)
      ) {
        this.#state[goal] = "observed";
        observed.push(goal);
      }
    }
    return observed;
  }

  snapshot(): ConversationGoalState {
    return { ...this.#state };
  }

  coverage(): ConversationGoalCoverage {
    return toConversationGoalCoverage(this.#state);
  }
}

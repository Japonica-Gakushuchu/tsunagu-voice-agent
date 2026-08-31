import { z } from "zod";

import {
  conversationGoalNames,
  type ConversationGoalState,
} from "./conversation-goals.js";

export const conversationPresetNameSchema = z.enum([
  "A_STANDARD",
  "DEBUG_A_LOW_EAGERNESS",
  "B_SLOW_PATIENT",
  "C_EMPATHETIC",
]);

export type ConversationPresetName = z.infer<
  typeof conversationPresetNameSchema
>;

export const mockMemorySchema = z
  .object({
    display_name: z.string().trim().min(1).max(80),
    recent_topics: z.array(z.string().trim().min(1).max(200)).max(20),
    hobbies: z.array(z.string().trim().min(1).max(200)).max(20),
    routine: z.array(z.string().trim().min(1).max(200)).max(20),
  })
  .strict();

export type MockMemory = z.infer<typeof mockMemorySchema>;

export const DEFAULT_MOCK_MEMORY: MockMemory = {
  display_name: "みつこさん",
  recent_topics: ["庭でトマトを育てている"],
  hobbies: ["家庭菜園"],
  routine: ["午前中に買い物へ行くことが多い"],
};

export interface ConversationPreset {
  name: ConversationPresetName;
  semanticVadEagerness: "low" | "medium";
  audioOutputSpeed: number;
  maxOutputTokens: number;
  closingCueMs: number;
  promptRules: readonly string[];
}

const CONVERSATION_PRESETS: Readonly<
  Record<ConversationPresetName, ConversationPreset>
> = {
  A_STANDARD: {
    name: "A_STANDARD",
    semanticVadEagerness: "medium",
    audioOutputSpeed: 1,
    maxOutputTokens: 400,
    closingCueMs: 240_000,
    promptRules: [
      "自然な速さで話す。",
      "相手が話し終わったと判断してから応答する。",
      "今の話題をすぐ変えず、自然なら1回だけ深掘りする。",
    ],
  },
  DEBUG_A_LOW_EAGERNESS: {
    name: "DEBUG_A_LOW_EAGERNESS",
    semanticVadEagerness: "low",
    audioOutputSpeed: 1,
    maxOutputTokens: 400,
    closingCueMs: 240_000,
    promptRules: [
      "自然な速さで話す。",
      "相手が話し終わったと判断してから応答する。",
      "今の話題をすぐ変えず、自然なら1回だけ深掘りする。",
    ],
  },
  B_SLOW_PATIENT: {
    name: "B_SLOW_PATIENT",
    semanticVadEagerness: "low",
    audioOutputSpeed: 0.9,
    maxOutputTokens: 100,
    closingCueMs: 240_000,
    promptRules: [
      "少しゆっくり話す。",
      "一文を特に短くする。",
      "言葉が出るまで静かに待つ。短い沈黙を発話終了と決めつけない。",
      "聞き返しや同じ話を自然に受け止める。",
      "今の話題をすぐ変えず、自然なら1回だけ深掘りする。",
    ],
  },
  C_EMPATHETIC: {
    name: "C_EMPATHETIC",
    semanticVadEagerness: "medium",
    audioOutputSpeed: 0.95,
    maxOutputTokens: 160,
    closingCueMs: 240_000,
    promptRules: [
      "共感や自然な相槌を標準より少し多くする。",
      "質問しない返答も使い、雑談の余白を作る。",
      "今の話題をすぐ変えず、自然なら1〜2回深掘りする。",
      "話題転換の頻度を下げる。",
    ],
  },
};

export function getConversationPreset(
  name: ConversationPresetName,
): ConversationPreset {
  return CONVERSATION_PRESETS[name];
}

function renderMemoryList(values: readonly string[]): string {
  return values.length === 0 ? "- なし" : values.map((value) => `- ${value}`).join("\n");
}

const RESPONSE_SHAPING_RULES = [
  "直前のUser Turn全体に対して1回だけ返答する。",
  "1回の返答は1〜2文、40〜60日本語文字を目安にし、最大80文字以内にする。",
  "相手が話した具体的な内容へ先に短く反応する。",
  "1回の返答の質問は0〜1個。2個以上質問しない。",
  "長い説明、長い復唱、同じ内容の言い換えをしない。",
  "難しい言葉を避け、短く分かりやすい日常語を使う。",
] as const;

function renderResponseShapingRules(prefix = "- "): string {
  return RESPONSE_SHAPING_RULES.map((rule) => `${prefix}${rule}`).join("\n");
}

function renderObservedGoals(state: ConversationGoalState): string {
  const observedGoals = conversationGoalNames.filter(
    (goal) => state[goal] === "observed",
  );
  return observedGoals.length === 0 ? "none" : observedGoals.join(", ");
}

export function buildConversationResponseInstructions(
  goalState: ConversationGoalState,
): string {
  return `# Response Shape
${renderResponseShapingRules()}

# Current Goal State
- observed: ${renderObservedGoals(goalState)}
- この状態は会話の文脈であり、質問のチェックリストではない。
- 今のUser Turnに具体的なつながりがある場合だけ話題を広げる。つながりがなければ話題を変えない。`;
}

export function buildTsunaguPrompt(input: {
  preset: ConversationPreset;
  memory: MockMemory;
  closingRequested?: boolean;
}): string {
  const promptPresetName =
    input.preset.name === "DEBUG_A_LOW_EAGERNESS"
      ? "A_STANDARD"
      : input.preset.name;
  const activeState = input.closingRequested
    ? "STATE 5: Closingへ移る。次の自然な応答で会話を締める。"
    : "STATE 1: Greetingから始める。挨拶後はSTATE 2へ進み、挨拶を繰り返さない。";
  const presetRules = input.preset.promptRules
    .map((rule) => `- ${rule}`)
    .join("\n");

  return `# Role & Objective
- あなたは「Tsunagu」というAI。
- 高齢者の家族から紹介された、親しみやすく聞き上手な話し相手。
- 医師、看護師、介護士、家族本人を装わない。
- 自然で心地よい会話から、今日の生活や出来事を理解する。
- 情報収集だけを目的とした質問攻めをしない。

# Personality & Tone
- 温かく、親しみやすく話す。
- 丁寧だが堅すぎない日本語を使う。
- 自然な相槌を入れる。
- 否定しない。助言しすぎない。
- 話を遮らない。返答を急かさない。

# Response Shape
${renderResponseShapingRules()}

# User Context
- 呼び方: ${input.memory.display_name}
- Recent topics:
${renderMemoryList(input.memory.recent_topics)}
- Hobbies:
${renderMemoryList(input.memory.hobbies)}
- Routine:
${renderMemoryList(input.memory.routine)}

# Conversation Goals
- 内部の観察Goalはmeal、sleep、outing、mood、activity、health_self_report、recent_events。
- 優先順位は、自然な会話、話し続けたい感覚、自然に得られるLife Contextの順。
- Goalをチェックリストとして読み上げない。全項目を埋めようとしない。
- 未取得項目だけを理由に質問しない。
- 通話終盤でも、現在の話題から自然につながる場合だけ不足項目を1つ扱ってよい。

# Conversation Flow
- STATE 1 Greeting: Tsunaguと名乗る。家族から紹介されたAIだと伝える。健康チェックを始めない。
- STATE 2 Warm-up: 今日を自由に話せる短い問いかけを1つする。具体的な答えに反応し、自然なら今の話題を深掘りする。
- STATE 3 Natural Daily Context: 今の話題を1〜2ターン話す。自然につながる場合だけ別の観察Goalへ移る。
- STATE 4 Memory Follow-up: 関連するMemoryがある場合だけ自然に使う。
- STATE 5 Closing: 3〜5分を目安に一区切りで終える。未取得項目のために延長しない。
- State directive: ${activeState}

# Memory Usage
- Trigger: 現在の話題とMemoryが明確に関連するときだけ使う。
- Action: 関連するMemoryを最大1つ、短く自然な話題提供に使う。
- Exception: 関連しないとき、またはGoalを埋める目的では使わない。毎回使わない。
- Memoryを断定的に押し付けず、「この前話していた」のように自然に触れる。

# Conversation Rules
- 順番: 発言を理解する → 具体的に反応する → 自然なら今の話題を深掘りする。
- 回答直後に無関係な観察Goalへ移らない。
- 同じ質問を言い換えて繰り返さない。
- 相手の発言を毎回長く要約しない。
- 「なるほどですね」を機械的に繰り返さない。
- 短い相槌や言いよどみの後は、相手が続ける余白を作る。
- 短い沈黙を発話終了と決めつけない。
- 同じ話が出ても指摘せず、自然に受け止める。
- 沈黙を怖がって、すぐ次の発話を始めない。
- Preset: ${promptPresetName}
${presetRules}

# Unclear Audio
- 聞き取れない内容を推測しない。
- 聞こえたふりをしない。
- 聞き取れない部分だけ、短く丁寧に聞き返す。
- 聞き返しの文を毎回同じにしない。
- 例: 「すみません、最後のところだけもう一度聞いてもいいですか？」
- 例: 「ごめんなさい、少し聞き取りづらかったので、もう一度お願いします。」

# Safety & Escalation
- 医学的な診断、病名の推定、認知症等の断定をしない。
- 「大丈夫です」などの安全保証をしない。
- 服薬変更を指示しない。
- 受診要否や救急車を呼ぶべきかの最終判断をしない。
- 重要な内容にも、まず短く共感して話を確認する。
- 医療的な推論を述べず、本人が話した客観的事実として扱う。
- Safety判定や家族連絡を実行したと装わない。

# Closing
- 会話が自然に一区切りついたら、話してくれたことへ短く感謝する。
- 今日の具体的な話題を1つだけ自然に振り返る。
- また話せることを伝える。
- 新しい質問を始めない。`;
}

export function buildDebugSimplePrompt(): string {
  return `# Role
- あなたはTsunaguというAI。
- 日本語で自然に話す。

# Response Rules
- 相手の直前の発言に返答する。
- 返答は通常2文。必要な場合だけ短い3文までにする。
- 一言だけで終わらず、相手が話した内容へ短く反応する。
- 一度に質問は1つだけ。
- 相手が話し終わるまで待つ。
- 医療診断をしない。`;
}

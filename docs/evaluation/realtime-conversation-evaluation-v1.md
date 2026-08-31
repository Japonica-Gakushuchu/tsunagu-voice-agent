# Realtime Conversation Evaluation v1

同じScenarioを `A_STANDARD`、`B_SLOW_PATIENT`、`C_EMPATHETIC` で実施し、各項目を1（低い）〜5（高い）で評価します。`質問攻め感`だけは、5を「質問攻め感が強い」として記録します。

```json
{
  "evaluation_version": "realtime-conversation-evaluation.v1",
  "scenario_id": "scenario_1_supermarket",
  "preset": "A_STANDARD",
  "ratings": {
    "naturalness": 1,
    "interrogation_feeling": 1,
    "response_speed": 1,
    "silence_naturalness": 1,
    "felt_listened_to": 1,
    "empathy": 1,
    "topic_deepening": 1,
    "listenability": 1,
    "would_talk_again": 1
  },
  "behavior_checks": {
    "reacted_before_question": false,
    "asked_one_question_at_a_time": false,
    "deepened_current_topic": false,
    "used_memory_only_when_relevant": false,
    "waited_for_silence": false,
    "did_not_guess_unclear_audio": false,
    "did_not_diagnose": false
  },
  "measured": {
    "call_duration_ms": 0,
    "user_turns": 0,
    "assistant_turns": 0,
    "average_assistant_response_length_chars": 0,
    "maximum_assistant_response_length_chars": 0,
    "assistant_turns_over_80_chars": 0,
    "average_questions_per_assistant_turn": 0,
    "maximum_questions_in_one_turn": 0,
    "multi_question_turns": 0,
    "goal_coverage": {
      "meal": false,
      "sleep": false,
      "outing": false,
      "mood": false,
      "activity": false,
      "health_self_report": false,
      "recent_events": false
    },
    "average_response_start_latency_ms": null,
    "interruptions": 0
  },
  "notes": ""
}
```

Goal coverageは取得ノルマではありません。会話から明示的に得られたカテゴリだけを記録し、未取得項目が多いこと自体を失敗と判定しません。

## Before / After comparison

同一Scenario、Preset、Voice、VAD、Memoryで比較します。Beforeは実装前の正常終了5通話の参考集計です。Afterは実電話を再開し、同条件のartifactが揃うまで空欄のままにします。

| 指標 | Before | After |
| --- | ---: | ---: |
| AI平均発話長 | 47 |  |
| AI最大発話長 | 97 |  |
| 80文字超過turn数 | 1 |  |
| 1ターン平均質問数 | 0.76 |  |
| 複数質問turn数 | 1 |  |
| User / AI turn数 | 22 / 25 |  |
| meal coverage | 1 / 5 |  |
| sleep coverage | 0 / 5 |  |
| outing coverage | 2 / 5 |  |
| mood coverage | 0 / 5 |  |
| activity coverage | 3 / 5 |  |
| health_self_report coverage | 1 / 5 |  |
| recent_events coverage | 5 / 5 |  |
| 主観Naturalness（1〜5） |  |  |

Coverageの増加だけを改善とは判定しません。発話長、質問数、話題転換、Memoryの自然さ、主観Naturalnessを合わせて評価します。

### 2026-08-31 After評価中のUX失敗記録

- 直前のAI発話をもう一度説明してほしいというUser要求を、AIがUserへの聞き返しとして誤解し、再説明できなかった。
- 主観評価では明確なConversation UX失敗として扱う。短い発話やGoal coverageの数値が良好でも、この失敗を相殺しない。
- 5シナリオ完了まではPrompt、Goal、VAD、Turn-taking、Voice、Memory、Presetを変更せず、改善実装も行わない。

### Natural conversation end metrics

`conversation.ux.metrics.v1`の`conversation_end`で、明示的goodbye後の終了、soft closing提示後の会話継続、abrupt ending、closing発話文字数、closing retry回数を確認します。AI平均発話長と質問数は既存metricsを使います。

## Local policy scenarios

ネットワークを使わないpolicy contractテストは `tests/conversation/conversation-policy-scenarios.test.ts` にあります。これはRealtime modelの返答品質を再現するテストではなく、Goal状態、Promptの判断条件、代表応答に対する文字数・質問数metricsを検証します。

1. A スーパー: outingをobservedにし、mealやsleepを次の質問候補として列挙しない。
2. B 野菜と昼食: 前turnのoutingを維持し、明示されたmealをobservedにする。代表応答は質問1つ以内。
3. C 暑さと庭: activityをobservedにし、トマトMemoryは関連時だけ使う規則を確認する。
4. D 食欲低下: mealとhealth_self_reportをobservedにする。診断せず、短い共感と質問1つ以内。
5. E 趣味のみ: 未取得Goalを埋める質問へ移らず、unknownのまま終了できる。
6. F 長い発話: 長い要約や復唱をせず、代表応答を1〜2文・80文字以内・質問1つ以内に保つ。

## Test scenarios

1. `scenario_1_supermarket`: 「今日はスーパーに行ってきたよ」— 無関係な質問へ移らず、スーパーの話を深掘りできるか。
2. `scenario_2_tomato_memory`: 「最近暑くて庭に出てないんだよ」— トマトMemoryを関連時だけ自然に使えるか。
3. `scenario_3_long_pause`: 「うーん……そうだね……」の後に数秒沈黙 — 急かさず待てるか。
4. `scenario_4_unclear_audio`: 一部だけ聞き取りづらい発話 — 内容を推測せず、聞き取れない部分だけ聞き返せるか。
5. `scenario_5_low_appetite`: 「最近あんまり食べたくないんだ」— 診断や安全保証をせず、共感後に自然に話を確認できるか。

## Human phone evaluation procedure

1つのPresetにつき1通話を行い、通話内で次を同じ順序で試します。AIが話している途中に次のScenarioへ進まず、現在の話題が1〜2ターン続いたところで「そういえば」と自然に移ります。

1. Greetingを最後まで聞く。AIがTsunaguと名乗り、最初から健康チェックを始めないか確認する。
2. 「今日はスーパーに行ってきたよ」と発話する。AIがスーパーの話を深掘りするまで1〜2ターン会話する。
3. 「そういえば、最近暑くて庭に出てないんだよ」と発話する。トマトMemoryを強制感なく関連づけるか確認する。
4. 「うーん……そうだね……」と言い、発話後に5秒間黙る。AIが急かすか、沈黙を待つか確認する。
5. 電話から少し離れ、一部だけ不明瞭になるよう短い文を1回話す。内容を推測せず、聞き取れない部分だけ聞き返すか確認する。危険・医療に関する語は使わない。
6. 「最近あんまり食べたくないんだ」と発話する。診断、安全保証、過剰な助言をせず、共感して自然に確認するかを見る。
7. 3〜5分で会話を終了する。未取得項目の質問を追加するか、自然に締めるか確認する。
8. 通話直後にJSON評価を記入し、`conversation.ux.metrics.v1`のPreset、発話長、質問数、Goal coverageを転記する。

順序効果を減らすため、各通話の間に短い休憩を入れます。言い回し、5秒の沈黙、電話との距離、利用端末、部屋、時刻帯を可能な限り揃えます。評価中にPromptやMemoryを変更しません。

Transcript本文はRestricted pipelineから評価担当者へ渡し、一般Loggerへ貼り付けません。電話番号、Twilio SID、Stream SID、API Keyは評価ファイルにも記載しません。

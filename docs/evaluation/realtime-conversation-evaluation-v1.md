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

同一Scenario、Preset、Voice、VAD、Memoryで比較します。

| 指標 | Before | After |
| --- | ---: | ---: |
| AI平均発話長 |  |  |
| AI最大発話長 |  |  |
| 1ターン平均質問数 |  |  |
| Life Context Coverage |  |  |
| User Turn数 |  |  |
| AI Turn数 |  |  |
| 主観Naturalness（1〜5） |  |  |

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

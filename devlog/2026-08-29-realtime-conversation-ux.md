# 2026-08-29 Realtime Conversation UX

## Implemented

- OpenAI公式Realtime Prompting Guideに沿ったTsunagu Prompt v1
- `A_STANDARD`、`B_SLOW_PATIENT`、`C_EMPATHETIC`の環境変数切り替え
- Preset別Semantic VAD eagerness、audio output speed、max output tokens
- `reasoning.effort = low`、`gpt-transcribe`日本語入力文字起こし
- Realtime modelによる明示的Greeting開始
- 通話開始4分後のClosing state更新、330秒の絶対上限
- User / Assistant Transcriptを分離した `conversation.transcript.ready.v1`
- 一般Loggerには本文を出さない会話UX metrics
- Mock Memory注入と5 Scenario評価テンプレート

## Safety and privacy

- `realtime.calls.accept`はSIP着信専用のため、Twilio Media Streams構成へ導入しなかった
- Transcriptを`call.completed.v1`へ追加しなかった
- Transcript contractに電話番号、Twilio SID、Stream SID、API Keyを追加しなかった
- 医療診断、服薬変更、安全保証、救急要否の最終判断をPromptで禁止した

## Pending

- 許可済み番号でのA/B/C実電話比較
- 5 Scenarioの人手評価
- WebSocket再生位置に基づくOpenAI conversation item truncation
- Restricted Transcriptの永続化と岡野さん側consumer接続
- Realtime会話UX確認後のTsunagu Outbound Call

## A/B/C evaluation readiness

- OpenAIの`session.updated`受信後にPreset名だけを安全にログ出力
- Restricted TranscriptとMetricsをgit対象外のローカルJSON artifactへ保存
- Mock Memoryを固定してA/B/Cを切り替えるREADME手順を追加
- 5 Scenarioを同じ順序・文言・5秒沈黙で行う人間向けprocedureを追加
- 13 test files / 46 tests、typecheck、lintを通過
- Family Memory DB、Baseline、医療解析には進んでいない

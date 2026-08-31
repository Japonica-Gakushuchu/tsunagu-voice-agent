# Transcript analysis handoff

## Responsibility boundary

Voice GatewayはTwilio/OpenAI Realtime通話、Transcript収集、会話評価metrics、`conversation.transcript.ready.v1`生成までを担当します。電話番号、Twilio SID、Stream SID、API KeyはTranscript contractへ含めません。

岡野さん側のRestricted pipelineは、Transcript解析、Safety Rule評価、将来のBaseline比較、Structured Output生成を担当します。Realtime会話AIは病名診断、認知症等の断定、服薬変更、受診や救急要否の最終判断を行いません。

## Input contract

入力は[`conversation-transcript-ready-v1.ts`](../packages/contracts/src/conversation-transcript-ready-v1.ts)で定義したstrict schemaです。

- `event_id`, `event_type`, `occurred_at`
- `data.call_session_id`, `preset`, `started_at`, `ended_at`, `duration_ms`
- `data.completion_reason`
- `data.transcript[]`: `sequence`, `speaker`, `text`, `observed_at`
- `data.metrics`: user/assistant turns、平均AI返答長、response開始latency、interruptions

Conversation UX評価用の`conversation.ux.metrics.v1`は別のRestricted sidecarです。Transcript本文を含まず、AI発話長、質問数、明示的に話されたLife Contextカテゴリのcoverageだけを持ちます。岡野さん側のTranscript解析input contractは変更しません。

解析根拠はTranscript本文のコピーだけでなく、必ず`sequence`で参照できるようにします。

## Requested PoC output

解析側の最初のPoCでは、次を含むversioned JSONを想定します。正式な項目名とenumは解析担当側で確定します。

- Source event / call sessionへの参照
- 観察項目ごとの`observed | not_mentioned | unclear`
- 客観的な短いsummary
- 根拠となるTranscript sequence
- Safety level、適用rule、human review要否
- 複数通話の比較前には断定しないBaseline candidate
- Schema versionと解析完了時刻

Safety出力は診断名ではなく、「本人が何を話したか」という客観的事実を記録します。重大度が不明な場合は推測せずhuman reviewへ送ります。

## Export the latest completed call

```bash
npm run handoff:analysis
```

このコマンドは次をfail-closedで実施します。

1. 評価artifactを`conversation.transcript.ready.v1`で検証
2. `completion_reason=remote_hangup`の最新通話を選択
3. 電話番号、Twilio/OpenAI key、SIDらしい値を検査
4. `artifacts/okano/`へmode `0600`で出力

Transcript本文は一般Loggerへ出しません。出力ファイルはRestricted artifactとしてアクセス制限された経路で共有します。

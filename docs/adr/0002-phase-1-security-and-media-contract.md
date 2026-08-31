# ADR-0002: Phase 1のSecurity GateとMedia契約

**Status:** Accepted for PoC

**Date:** 2026-08-27

**Deciders:** Japonica-Gakushuchu / Tsunagu team

## Context

Phase 1は公衆電話網、Twilio、Voice Gateway、OpenAIという複数の信頼境界を跨ぐ。最小PoCでも、署名されていないWebhook、許可していない番号、偽のMedia Stream、Provider切断、ログへのRestricted data混入をfail closedで扱う必要がある。

Twilio Bidirectional Media StreamsはPCMU 8kHzのBase64 audioを扱う。現行OpenAI Realtime WebSocketも`audio/pcmu`を入出力に設定できるため、最初の検証ではtranscodeを追加しない。

## Decision

1. Phase 1はallowlist済み番号からTwilio番号への着信から始める。アウトバウンド発信と自動再発信は実装しない。
2. Voice webhookはTwilio公式Node SDKで`X-Twilio-Signature`を検証し、検証後にallowlistを評価する。
3. Media StreamのWebSocket upgradeは、Twilio公式Node SDKで`X-Twilio-Signature`を検証してから受け付ける。検証URLはproxyのHost headerから復元せず、`PUBLIC_BASE_URL`と固定Media pathから生成した、`<Stream>`へ指定するものと同一の完全な`wss://` URLとする。
4. 署名済みWebhookごとにopaqueなUUID sessionを作り、`<Stream><Parameter>`で渡す。署名済みMedia Stream開始時に一度だけclaimし、未知・再利用sessionを拒否する。
5. AIであることと非医療・非緊急サービスであることを、Realtime接続前の固定Twilio `<Say>`で明示する。
6. Twilio PCMUとOpenAI `audio/pcmu`をBase64のまま中継し、生音声と全文を保存・ログ出力しない。
7. OpenAI固有の接続・session・eventは`RealtimeProviderSession` Adapterへ閉じ込める。
8. barge-inではOpenAIへ`response.cancel`、Twilioへ`clear`を送り、各output chunkの後に`mark`を送る。
9. Realtime接続待ちはVoice webhookがsessionを作成した時点からの絶対deadlineとする。active conversationでは同じ時刻をsoft limitとし、発話中・応答中は最大120秒のgraceを設ける。hard limitではMedia WebSocketとProviderを閉じ、完了処理を一度だけ行う。
10. Provider接続失敗・切断・hard limitではMedia WebSocketを閉じる。通常終了はsoft closing、User反応、終了または会話継続の2段階で扱う。Twilioは`<Connect>`後の短い固定終了案内を実行し、再接続・再発信しない。
11. `call.completed.v1`は電話番号、Twilio SID、生音声、transcriptを含めず、Phase 1ではin-process callbackまでとする。

## Consequences

- 署名不正やallowlist外の着信はOpenAI sessionを作らない。
- 音声変換遅延を避け、電話品質とRealtime成立性を先に測定できる。
- 通話冒頭のAI告知がmodelのprompt遵守へ依存しない。
- Media WebSocketはupgrade requestのTwilio署名とone-time session claimの二層で検証される。署名失敗時はclaim、Bridge生成、Provider接続、音声処理を開始しない。
- Realtime接続が成立しない場合は開始時刻からの絶対deadlineで収束し、遅れて接続が成功してもsessionを再開しない。active conversationはsoft limit後も発話を切らず、最大120秒のgrace内で自然終了を試みる。
- `clear`後の正確な会話文脈同期には、Twilio `mark`とOpenAI item truncateの再生位置追跡が必要であり、実通話測定後に追加する。

## Primary References

- [Twilio request validation](https://www.twilio.com/docs/usage/security)
- [Twilio Media Streams](https://www.twilio.com/docs/voice/media-streams)
- [Twilio WebSocket messages](https://www.twilio.com/docs/voice/media-streams/websocket-messages)
- [OpenAI Realtime WebSocket](https://developers.openai.com/api/docs/guides/realtime-websocket)
- [OpenAI Realtime conversations](https://developers.openai.com/api/docs/guides/realtime-conversations)

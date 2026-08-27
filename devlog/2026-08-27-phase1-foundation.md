# 2026-08-27 — Phase 1 Voice Gateway foundation

## 今日の目標

Phase 1を実通話前の小さく検証可能な単位まで実装し、Security failureを正常系より先に固定する。

## 実装したこと

- Node.js / TypeScript / Fastifyの最小Voice Gateway
- `call.completed.v1` schemaと通話状態Machine
- Twilio公式SDKによるWebhook署名検証
- 不正署名、allowlist外、正常署名のテスト
- `<Connect><Stream>`とone-time session claim
- media / mark / clear / stop message契約
- OpenAI Realtime Provider Adapter
- PCMU Base64の直接bridge、barge-in時のcancel / clear
- Provider / WebSocket切断と最大通話時間の安全終了
- Restricted dataを含めないmetadata logger

## 決めたこと

- 最初はallowlist済み端末からの着信だけ。発信と自動再発信は作らない
- AI告知はRealtime接続前の固定TwiMLで保証する
- Provider接続失敗時はWebSocketを閉じ、固定終了案内へ戻す
- eventの外部transportは決めず、Phase 1ではcallbackまで

## 検証結果

- TypeScript typecheck: pass
- Unit / integration tests: 20 pass（文書更新前時点）
- 実通話: 未実施

## 未決定

- `call.completed.v1`の外部transportとsubject mapping
- mark / truncateによる正確な再生位置同期
- deployment edgeでのMedia Stream追加認証
- 日本語実通話でのmodel、voice、VAD設定

## 次回の最初の一手

ユーザーの明示許可後、Twilio ConsoleとOpenAI API keyを設定し、allowlist済み番号から1回の着信テストを行う。AI告知、双方向音声、barge-in、切断、ログ非漏えいをチェックリストで確認する。

## 実通話前Security review追記

### 発見した問題

- Media StreamのWebSocket upgradeで`X-Twilio-Signature`を検証しておらず、one-time session claimだけに依存していた。
- 最大通話時間のtimerをRealtime接続成功後に開始していたため、接続がpendingのままの場合に絶対上限を保証できなかった。
- ADR-0002の「Media WebSocket自体にはTwilio署名がない」という記載がTwilio公式仕様と矛盾していた。

### 修正したこと

- `PUBLIC_BASE_URL`と固定Media pathから`<Stream>`と同一の完全な`wss://` URLを生成し、upgrade前にTwilio公式SDKで署名検証するようにした。
- 署名header欠落、不正署名、公開URL不一致を401で拒否し、Bridge、session claim、Provider接続を開始しないテストを追加した。
- 最大通話時間をVoice webhookで作成したsessionの開始時刻からの絶対deadlineへ変更した。
- Provider接続がpendingでもdeadlineでsocket、Provider、registry、listener、bufferを一度だけ終了し、遅延した接続成功を無視するfake timerテストを追加した。
- 実通話、外部サービス設定、発信、commit、pushは行っていない。

### 検証結果

- lint: pass
- typecheck: pass
- Unit / integration tests: 8 files / 26 tests pass
- build: pass
- `npm audit`: 0 vulnerabilities
- `git diff --check`: pass
- 新規ファイルの末尾空白: なし
- `.env`: 不在、`.gitignore`対象

### 次回の最初の一手

全品質検証が成功した状態を維持したまま、ユーザーの明示操作でTwilio Voice Webhookとローカルトンネルを設定し、allowlist済み番号から最初の手動PSTN着信テストを1回だけ行う。

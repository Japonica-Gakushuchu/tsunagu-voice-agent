# 会話分析DBと家族アプリAPI

会話から家族アプリまでのデータフローは次のとおりです。

```text
conversation + transcript
  -> transcript analysis JSON
  -> daily_state / baseline / memory
  -> family_notifications (Outbox)
  -> Family API
  -> 家族側アプリ
```

## DB構成

| テーブル | 役割 | 家族APIへ公開 |
| --- | --- | --- |
| `families` | 家族単位の共有境界となるopaque ID | APIパスで使用 |
| `persons` / `family_members` | 高齢者・子供それぞれのopaque IDと役割 | 認可に使用 |
| `conversation_owners` | 会話と家族・高齢者本人の対応 | 公開しない |
| `conversations` | 通話ID、対象者のopaque ID、状態、解析日時 | IDのみ通知に含む |
| `transcripts` | 会話全文 | 公開しない |
| `structured_analyses` | `post_call_analysis.v1`の内部解析結果 | 公開しない |
| `conversation_analyses` | 移行期間中の従来解析JSON | 公開しない |
| `daily_states` | 当日の状態 | 通知候補へ変換した内容のみ |
| `baselines` | 履歴件数と変化シグナル | 通知候補へ変換した内容のみ |
| `memories` | 会話メモ、感度、共有範囲、承認要否 | `family_candidate` の候補のみ |
| `family_notifications` | 家族アプリ連携用Outbox | 公開する |
| `family_projections` | Policy Gate通過後の`family_projection.v1` | 公開する |
| `family_topic_consents` | 項目別の共有同意・取消・Policy version | 公開しない |
| `safety_assessments` | 決定論的Safetyルールの内部評価 | 自動公開しない |

1回の解析保存はトランザクションで行います。同じ `call_id` の再解析は会話、Transcript、派生データを更新し、未配信Outboxを再生成します。配信済みイベントは監査のため残します。

## 設定と解析

共同開発者はDBファイルを受け取る代わりに、次のコマンドで同じスキーマと架空IDを再現できます。

```bash
npm run db:setup
npm run db:seed
```

seedは`family-demo / senior-demo / child-demo`だけを登録し、会話・解析結果・個人情報は含みません。

```env
DATABASE_PATH=data/tsunagu.db
FAMILY_JWT_SECRET=32文字以上のランダムな秘密値
FAMILY_JWT_ISSUER=tsunagu-family-auth
FAMILY_JWT_AUDIENCE=tsunagu-voice-family-api
```

```bash
npm run analyze -- \
  --transcript fixtures/transcript.txt \
  --call-id call-001 \
  --family-id family-001 \
  --subject-id person-opaque-001
```

`npm run analyze`は新しい`post_call_analysis.v1`を使用します。家族共有の承認は解析CLIではなくConsent DBで管理します。

```bash
npm run family:consent -- --family-id family-001 --subject-id senior-001 --topic meal --action grant
npm run family:consent -- --family-id family-001 --subject-id senior-001 --topic sleep --action grant
```

取消は`--action revoke`で行います。承認がない場合も解析結果はVoice DBへ保存されますが、Family側には`overall_status=insufficient_information`のProjectionだけが保存されます。Family OutboxにTranscript、evidence、confidence、従来の共有候補は保存しません。

新解析経路では、胸痛・呼吸の訴え、転倒・けが、明示的な助けの要請、自傷・自殺に関する明示発言を、LLMとは独立した`structured-safety.v1`ルールで確認します。結果は`Voice DB`内部の`safety_assessments`へ保存し、本人同意なしでFamily側へ自動公開しません。

`family_id`は家族間で共通、`subject_id`は独居高齢者本人の固有`person_id`です。両方とも必須です。1家族につき高齢者は1人、子供は複数人登録できます。Baseline履歴は`family_id + subject_id`の両方で絞り込みます。

## Family API

すべてのリクエストで次のヘッダーが必要です。

```http
Authorization: Bearer <署名済みJWT>
```

未配信イベントの取得:

```http
GET /v1/families/{familyId}/notifications?limit=50
```

取得成功後のACK:

```http
POST /v1/families/{familyId}/notifications/{eventId}/ack
```

JWTはHS256署名、issuer、audience、有効期限を検証します。`sub`を子供本人の`person_id`、`family_id`を所属家族、`role`を`child`として使用します。リクエストヘッダーでperson IDを上書きすることはできません。さらにDB上の家族所属も照合します。

ローカル確認用の15分トークンは次で発行できます。本番では認証サービスがJWTを発行します。

```bash
npm run family:test-token -- --family-id family-demo --person-id child-demo
```

ACKは成功時 `204 No Content` を返します。通知は少なくとも1回配信される前提なので、家族側は `eventId` で重複排除してください。APIは会話全文や `record_only` のMemoryを返しません。

SQLiteファイル、WAL、`.env` はGit管理対象外です。実運用では保存ボリュームの暗号化、APIのネットワーク制限、トークンのSecret Manager管理、バックアップ、Retention削除を追加してください。

## 監査ログと出力フィルタ

`audit_events`には、共有同意の付与・取消、Family projection生成、通知ACKを記録します。監査metadataはステータス、policy version、共有対象トピック名だけに制限し、transcript、observation、summary、evidence、confidence、JWT、secretは保存しません。

Family向けテキストはprojection生成直前にも検査します。口座・認証情報や断定的な診断表現を含むもの、および240文字を超えるものは共有対象から除外します。承認済みかつ安全な根拠が残らない場合は、`normal`ではなく`overall_status=insufficient_information`とします。

## 通話IDの対応付けと自動解析

電話番号そのものはDBへ保存しません。`PHONE_IDENTITY_HMAC_SECRET`を使ったHMAC-SHA256検索値を`inbound_identities`へ保存し、`family_id / subject_person_id`へ対応付けます。同じ検索値を別の高齢者へ再登録することはできません。

```env
PHONE_IDENTITY_HMAC_SECRET=32文字以上のランダムな秘密値
OPENAI_ANALYSIS_MODEL=gpt-5-mini
AUTO_ANALYZE_TRANSCRIPTS=true
```

高齢者と家族を先に登録した後、E.164形式の電話番号を登録します。コマンド出力や監査ログにも電話番号は表示しません。

```powershell
npm run identity:register-phone -- --family-id family-001 --subject-id senior-001 --phone +819012345678
```

自動解析を有効にすると、許可リストに含まれていてもDBへ登録されていない発信元は拒否されます。登録済み通話だけが`family_id / subject_id`付きの内部transcriptになり、通話終了後にStructured Output解析とDB保存を行います。公開用`call.completed.v1`にはtranscriptを含めません。

自動解析は`analysis_jobs`へ先に永続化してからWorkerが処理します。処理中のjobにはleaseを設定し、プロセス異常終了後は別Workerが回収できます。一時失敗は指数バックオフで最大5回再試行し、外部APIのエラー本文は保存しません。成功後はjob側の重複transcriptを消去し、Gatewayのgraceful shutdownでは実行中の解析完了を待ってからDBを閉じます。

## 会話中のAI出力Safety Gate

Realtimeモデルへの指示だけに依存せず、AIの1応答分の音声をGateway内に一時保留します。完成したAI transcriptを決定ルールで検査し、認知症を含む病名推定、医学的断定、薬の開始・中止・増減・用量指示、治療や処置の指示を含む場合は、音声をTwilioへ送らず応答を破棄します。検査対象transcriptが取得できない場合もfail-closedで破棄します。

この方式は安全性を優先するため、音声を無検査で直接転送する方式より応答開始が遅くなります。医療機関への相談や、薬を自己判断で変更せず医師・薬剤師へ確認する案内は許可します。ブロック時のログにはrule IDとcall session IDだけを残し、発言本文は保存しません。

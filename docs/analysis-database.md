# 会話分析DBと家族アプリAPI

会話から家族アプリまでのデータフローは次のとおりです。

```text
conversation + transcript + caller identity
  -> transcript analysis JSON
  -> daily_state / baseline / memory
  -> family_notifications (Outbox)
  -> Family API
  -> 家族側アプリ
```

本番デモでは同じ解析結果から、根拠発話を除いた構造化Observationもserver間APIへ送ります。Family app側はSupabaseでfamily単位に集計した `public_trends` だけを表示し、Transcriptやevidence本文はtrendへ保存しません。

```text
conversation.transcript.ready.v1
  -> Transcript Analysis Prompt + Safety Rules
  -> local SQLite audit/history
  -> structured Observation API + call-result API
  -> Supabase observation / conversation / daily_state
  -> GET /api/family/home
  -> Family app（5秒以内に自動再取得）
```

次の全項目を設定するとこの経路が有効になります。無効時は従来のGoal coverage由来Observationを使用します。

```env
TSUNAGU_POST_CALL_ANALYSIS_ENABLED=true
TSUNAGU_OBSERVATION_API_URL=https://family-app.example/api/internal/observations
TSUNAGU_OBSERVATION_INGEST_KEY=<server-to-server key>
TSUNAGU_FAMILY_ID=<family UUID>
TSUNAGU_PERSON_ID=<person UUID>
```

複数の電話番号を扱う場合は固定IDの代わりに、allowlist内の番号を人物へ
対応付けます。Twilio webhookのinbound `From` / outbound `To` からこの対応を
解決し、通話セッション、解析、家族アプリ送信まで同じ人物IDを保持します。

```env
TSUNAGU_PARTICIPANT_MAP_JSON={"+815000000001":{"family_id":"<family UUID>","person_id":"<person UUID>"}}
```

解析後は証拠発話やTranscriptを除いた `call.result.v1` を
`POST /api/internal/call-results` へ送り、家族側が `conversation` と
`daily_state` を1 transactionで冪等更新します。

## DB構成

| テーブル | 役割 | 家族APIへ公開 |
| --- | --- | --- |
| `families` | 家族単位の共有境界となるopaque ID | APIパスで使用 |
| `persons` / `family_members` | 高齢者・子供それぞれのopaque IDと役割 | 認可に使用 |
| `conversation_owners` | 会話と家族・高齢者本人の対応 | 公開しない |
| `conversations` | 通話ID、対象者のopaque ID、状態、解析日時 | IDのみ通知に含む |
| `transcripts` | 新規保存しない（旧データとの互換用テーブル） | 公開しない |
| `conversation_analyses.transcript` | 互換用の列名。分析後の短い要約のみを暗号化して保存 | 公開しない |
| `conversation_analyses` | 暗号化したスキーマ検証済み解析JSON | 公開しない |
| `daily_states` | 暗号化した当日の状態 | 通知候補へ変換した内容のみ |
| `baselines` | 暗号化した履歴件数と変化シグナル | 通知候補へ変換した内容のみ |
| `memories` | 暗号化した会話メモ・根拠、感度、共有範囲、承認要否 | `family_candidate` の候補のみ |
| `family_notifications` | payloadを暗号化した家族アプリ連携用Outbox | 公開する |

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
DATA_ENCRYPTION_KEY=<canonical base64 32-byte key>
FAMILY_API_TOKEN=32文字以上のランダムな秘密値
```

```bash
npm run analyze -- \
  --transcript fixtures/transcript.txt \
  --call-id call-001 \
  --family-id family-001 \
  --subject-id person-opaque-001
```

`family_id`は家族間で共通、`subject_id`は独居高齢者本人の固有`person_id`です。両方とも必須です。1家族につき高齢者は1人、子供は複数人登録できます。Baseline履歴は`family_id + subject_id`の両方で絞り込みます。

## Family API

すべてのリクエストで次のヘッダーが必要です。

```http
Authorization: Bearer <FAMILY_API_TOKEN>
```

未配信イベントの取得:

```http
GET /v1/families/{familyId}/notifications?limit=50
X-Person-Id: <子供本人のperson_id>
```

取得成功後のACK:

```http
POST /v1/families/{familyId}/notifications/{eventId}/ack
X-Person-Id: <子供本人のperson_id>
```

ACKは成功時 `204 No Content` を返します。通知は少なくとも1回配信される前提なので、家族側は `eventId` で重複排除してください。APIは会話全文や `record_only` のMemoryを返しません。

SQLiteの本文・解析・通知payloadはAES-256-GCMでapplication-level暗号化され、改ざん、行の入れ替え、誤ったkeyを読取時に拒否します。暗号化してもopaque IDや時刻などのmetadata、DB/WAL/backupへのアクセス制御は必要です。既存plaintext DBの移行と保存期限運用は[暗号化・保存期限Runbook](data-protection-runbook.md)に従ってください。SQLiteファイル、WAL、`.env` はGit管理対象外です。

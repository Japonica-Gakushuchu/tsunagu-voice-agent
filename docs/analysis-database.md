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

ブロック時は`SAFE_FALLBACK_AUDIO_PATH`で指定した、事前承認済みの8kHz mono raw PCMU音声を再生できます。固定音声はLLMで再生成しません。

## 暗号化・本番認証

`DATA_ENCRYPTION_KEY`を設定すると、transcript、解析JSON、evidence、memory、Safety結果、Family projection、通知payload、解析job本文をAES-256-GCMで暗号化します。鍵はbase64化した32 byte値で、DBへ保存しません。既存の平文データは移行中も読み取れますが、暗号化されるのは設定後の新規・更新データです。

既存の平文データは、暗号鍵を設定してから次で一括暗号化します。実行前にDBバックアップと復元確認を行ってください。

```powershell
npm run db:maintenance -- reencrypt --confirm REENCRYPT
```

Family APIは本番用のRS256公開鍵検証に対応しています。`FAMILY_JWT_PUBLIC_KEY`を設定した場合はRS256だけを許可し、Gatewayへ秘密鍵を置きません。HS256はローカルPoC互換用です。

`NODE_ENV=production`では、暗号鍵、電話番号HMAC secret、RS256公開鍵、固定安全音声、自動解析が欠けていると起動しません。

## Retentionと完全削除

誤操作防止のため、maintenance CLIには確認文字列が必要です。

```powershell
npm run db:maintenance -- purge --conversation-days 90 --audit-days 365 --job-days 30 --confirm PURGE
npm run db:maintenance -- delete-conversation --call-id call-001 --family-id family-001 --subject-id senior-001 --confirm DELETE
npm run db:maintenance -- delete-subject --family-id family-001 --subject-id senior-001 --confirm DELETE
npm run db:maintenance -- delete-family --family-id family-001 --confirm DELETE
```

本人・家族削除は会話、transcript、解析、memory、projection、通知、job、同意、電話番号検索hash、対象監査ログを同一トランザクションで削除します。

## FamilyアプリAPI

子供JWTとDB所属を検証した上で、以下を提供します。

- 最新のFamily projection
- UTC日別・週別履歴
- pending / delivered / all通知一覧
- opaque cursorによるページネーション
- 家族メンバー一覧と暗号化表示名
- 本人の通知設定とquiet hours
- `UNLINK`確認付きの自己連携解除

子供用APIから他メンバーを追加・削除することはできません。招待・メンバー追加は信頼された管理バックエンドだけが`registerFamilyMember`を実行します。パスワード、MFA、アカウント復旧はVoice Gatewayへ保存せず、外部認証サービスが担当します。

家族招待は、すでに連携済みの家族メンバーのJWTで期限付き・一度限りの招待コードを発行し、外部認証サービスで本人確認済みの別の家族JWTが受諾します。高齢者本人のスマートフォン操作やJWTは要求しません。DBにはコードのSHA-256ハッシュだけを保存します。APIが一度だけ返すコードのSMS・メール配送は、信頼された外部配送サービスが担当します。最初の家族1人の連携だけは、第三者による乗っ取りを防ぐため、管理者または電話・対面など別の本人確認済みオンボーディングで登録します。

初回連携の郵送物は、管理側で次のコマンドを使って作成します。出力された`postalCode`を郵送し、ログやSlackには貼り付けません。

```powershell
npm run family:initial-link -- create --family-id family-001 --subject-id senior-001 --ttl-days 10 --confirm CREATE_POSTAL_LINK
```

家族アプリで郵送コードが確認されると状態は`awaiting_phone_approval`になり、固定電話発信処理を起動できます。固定音声と数字キーで得た結果を、信頼された運用処理から確定します。

```powershell
npm run family:initial-link -- approve --request-id <request-id> --confirm PHONE_APPROVED
npm run family:initial-link -- reject --request-id <request-id> --confirm PHONE_REJECTED
```

郵送コードだけでは家族メンバーにならず、電話承認後に初めて登録されます。コードは一度限り、有効期限付き、DBにはSHA-256ハッシュのみ保存し、5回失敗するとロックします。郵送・Twilio発信・DTMF結果を管理処理へ渡す部分は外部連携として実装します。

本人が会話内で「家族に伝えないで」「誰にも言わないで」「秘密にして」などと拒否した場合は、既存の項目別同意よりその拒否を優先します。Structured Outputの`user_prohibited_sharing`に加え、保存直前に元Transcriptを決定ルールで再検査し、その通話のFamily projectionを`insufficient_information`に固定します。

## 会話memory

家族共有用projectionとは別に`conversation_memories_v2`で管理します。Structured Outputから、本人が明確に話した通常機微度の趣味・好み・予定・生活上の出来事だけを候補化します。金融、認証、相続、病名、服薬、自傷などは決定ルールでも保存対象外にします。

高齢者本人のJWTだけがmemoryの一覧・訂正・削除を実行できます。訂正前のmemoryは`corrected`となり、次回会話にはactiveなmemoryを最大5件だけ渡します。contextは信頼できない参考データとしてRealtime promptへ挿入し、内部に命令文があっても従わないよう指示します。

## 服薬状況と転倒

Structured Outputは`medication`と`fall_or_injury`を内部記録できます。どちらも`sensitive / record_only`に固定し、Family projectionや会話memoryへは入れません。

`medication`は、普段どおり服薬できたか、飲み忘れ、普段との変化、本人の困りごとだけを記録します。薬の商品名、用量、錠数、服用時刻はStructured Outputへ保存しません。大まかな目的は、本人が「高血圧の薬」などと明示した場合だけ本人申告情報として残し、商品名から推測しません。保存直前に定型要約へ置換するため、LLMが商品名をobservationへ出しても構造化データには残りません。元Transcriptは暗号化・Retention対象です。

`fall_or_injury`は、転倒の有無、本人が話した時期、体をぶつけた箇所、現在の訴え、自分で起き上がれたか、明示された危険指標を保存します。骨折・脳震盪・重症度は推定しません。転倒または服薬上の問題があった場合は、次回会話contextへ安全な確認事項として渡します。

Realtime会話では「普段どおり飲めたか」「飲み忘れや困りごとがないか」を質問できますが、薬名・用量・錠数は質問しません。転倒では、転んだか、体をぶつけたか、現在の本人の訴え、自分で起き上がれたかだけを確認します。薬の変更・中止・増減・用量指示と、転倒に関する診断はSafety Gateで引き続き禁止します。

## 緊急発言とhuman review

通話中のユーザー発言に、自傷・自殺、胸痛・呼吸困難、転倒・けが、明示的な助け要請が含まれる場合は、生成中のAI応答を止め、`EMERGENCY_GUIDANCE_AUDIO_PATH`の事前承認済み固定PCMU音声を流します。同時に暗号化した`human_review_cases`へ登録し、同じ通話・categoryの重複を抑止します。

review caseの`family_share_decision`は初期値`not_requested`です。検出だけではFamily通知を生成しません。高齢者本人だけが`approved / denied`を記録でき、実際の家族共有はhuman review後に別の承認済み処理が行う前提です。

Safety評価には、診断ではないという前置き、復唱誘導、関西系の言い換え、英語、商品名、市販薬・サプリ、受診や救急を妨げる表現を含めています。決定ルールは医療監修済み評価セットで継続的に更新する必要があります。

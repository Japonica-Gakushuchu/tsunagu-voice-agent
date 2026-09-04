# Tsunagu Voice Agent

高齢者がアプリを操作せず、いつもの固定電話でAIと話せるようにする「つなぐ」の通話・観察基盤です。

このリポジトリは、家族向けアプリ [`tsunagu-mimamori`](https://github.com/Japonica-Gakushuchu/tsunagu-mimamori) から責務を分離し、固定電話への発着信、AIとのリアルタイム会話、会話後の情報抽出、音声特徴、本人ごとのBaseline比較、Privacy、安全上の通知候補生成を扱います。

> [!IMPORTANT]
> 本プロジェクトは医療機器、診断サービス、緊急通報サービスではありません。AIは病名や認知機能を判定せず、本人の「普段との変化」を観察事実として家族へ確認する候補を作ります。

## 現在地

**Phase 1: Twilio × OpenAI Realtime Call PoC（会話UX実装済み・実通話検証前）**

- [Architecture](docs/architecture.md)
- [Roadmap](docs/roadmap.md)
- [ADR-0001: リポジトリ境界とRealtime接続方式](docs/adr/0001-service-boundary-and-realtime-transport.md)
- [Realtime conversation lifecycle debugging](docs/realtime-lifecycle-debugging.md)
- [岡野さん側Transcript解析へのhandoff](docs/okano-analysis-handoff.md)
- [暗号化・保存期限Runbook](docs/data-protection-runbook.md)

Node.js / TypeScriptのVoice Gateway、`call.completed.v1`、通話状態Machine、Twilio署名検証、テスト番号allowlist、双方向Media Stream入口、OpenAI Realtime Provider Adapter、Tsunagu Prompt v1、3つの会話Preset、Restricted Transcript契約を実装しています。自動発信、会話後の医療・Baseline解析、通知はまだ実装していません。外部サービス設定と実通話も未実施です。

## Phase 1セットアップ

### 1. 前提

- Node.js 20.18以降とnpm
- Voice対応のTwilio番号
- OpenAI API keyとRealtime APIを利用できるプロジェクト
- ローカルの`5050`番ポートを公開できるHTTPS/WSSトンネル（ngrokなど）
- 自分で管理し、テストに同意した発信元電話番号

### 2. インストールと環境変数

```bash
npm install
cp .env.example .env
```

`.env`へ以下を設定します。値をGit、チャット、ログへ貼らないでください。

| 変数 | 内容 |
| --- | --- |
| `PUBLIC_BASE_URL` | トンネルのHTTPS origin。末尾slashやpathなし |
| `TWILIO_ACCOUNT_SID` | allowlist限定の明示的な手動テスト発信用 |
| `TWILIO_AUTH_TOKEN` | Twilio webhook署名検証用Auth Token |
| `TWILIO_ALLOWED_PHONE_NUMBERS` | 着信を許可するE.164番号。複数はcomma区切り |
| `OPENAI_API_KEY` | サーバー側だけで使うAPI key |
| `OPENAI_REALTIME_MODEL` | Realtimeモデル名 |
| `OPENAI_REALTIME_VOICE` | Realtime音声名 |
| `DATA_ENCRYPTION_KEY` | SQLite機微データ暗号化用のbase64 32-byte key。Secretとしてのみ設定 |
| `TSUNAGU_ALLOW_PLAINTEXT_STORAGE` | 鍵なしlocal/testを明示的に許す開発用flag。本番は禁止 |
| `TSUNAGU_CONVERSATION_RETENTION_DAYS` | 会話と派生データの保存日数。本番は明示必須 |
| `TSUNAGU_DEAD_LETTER_RETENTION_DAYS` | 配信不能Outboxの保存日数。本番は明示必須 |
| `TSUNAGU_CONVERSATION_PRESET` | `A_STANDARD` / `DEBUG_A_LOW_EAGERNESS` / `B_SLOW_PATIENT` / `C_EMPATHETIC` |
| `TSUNAGU_MOCK_MEMORY_JSON` | PoC用Memory JSON。本文ログへは出力しない |
| `TSUNAGU_WRITE_EVALUATION_ARTIFACTS` | 同意済みPoC通話のRestricted評価artifact保存 |
| `TSUNAGU_EVALUATION_ARTIFACT_DIR` | 評価artifact保存先。既定はgit対象外 |
| `MAX_CALL_DURATION_SECONDS` | 最大通話時間。30〜600秒 |
| `TSUNAGU_OBSERVATION_API_URL` | Family Appのinternal Observation URL。Family Context取得・本人反応の保存も同じoriginの内部APIを利用 |
| `TSUNAGU_OBSERVATION_INGEST_KEY` | Observation・call result・Family Context・家族設定で共有するサーバー間Bearer credential |
| `TSUNAGU_PARTICIPANT_MAP_JSON` | allowlist電話番号から `family_id + person_id` への対応。Context・設定取得にも使用 |
| `GOOGLE_CLIENT_IDS` | Google Sign-InのOAuth client ID。複数はcomma区切り。検証済みID tokenの`sub`から家族・見守り対象を解決 |
| `TSUNAGU_TEST_CONTROL_ENABLED` | development/test限定のfixture・仮想日時API。有効化したままproduction起動は拒否 |
| `TSUNAGU_TEST_CONTROL_TOKEN` | test control API専用の32文字以上のBearer token |

日本の電話番号は、国内番号先頭の`0`を外し、`+81`を付けます。例の実番号はリポジトリへ追加しないでください。

### 3. ローカル検証と起動

```bash
npm run check
npm run dev
```

別terminalでトンネルを起動します。既定portは`5050`です。

```bash
ngrok http 5050
```

トンネルURLが変わった場合は、`.env`の`PUBLIC_BASE_URL`とTwilio ConsoleのWebhook URLを両方更新してVoice Gatewayを再起動します。URLが一致しないとTwilio署名検証は失敗します。

### 4. Twilio Console

Twilio Consoleで対象番号のVoice設定を開き、着信時の処理を次のように設定します。

- **A call comes in:** Webhook
- **URL:** `https://YOUR_PUBLIC_HOST/v1/twilio/voice`
- **Method:** `POST`

allowlistへ登録した電話からTwilio番号へ着信すると、固定のAI告知後に`wss://YOUR_PUBLIC_HOST/v1/twilio/media-stream`へ双方向Streamを開始します。allowlist外または署名不正の着信は拒否します。

Family App連携が設定済みで電話番号にparticipant identityがある場合、Media Stream開始時に
activeかつ期限内のFamily Conversation Contextを最大5件取得し、MIMORIAのRealtime system
instructionsへ背景情報として追加します。`last_discussed_at` が直近の話題は、自然な必要性が
ない限り繰り返さない方針です。取得は1.5秒・retryなしで、timeout、5xx、不正response時も
Contextなしで通話を継続します。本文は通常ログへ出力しません。

通話後はStructured Outputをserver-sideで検証してからinteractionを保存します。保存と同じ
Supabase RPC transactionで `last_discussed_at` を更新し、DB上の `usage_mode` が `one_time`、
かつ本人の反応または明示的な話題拒否が確認できた場合だけsoft archiveします。`ongoing` は
一度使ってもactiveのままです。

同じ通話開始処理で `POST /api/internal/family-care-settings` も並列取得します。応答は
strict schemaで検証し、`speaking_speed` は `0.9 / 1.0 / 1.1`、`voice_gender` は
`marin / cedar`、`personality` は固定の会話規則へallowlist mappingしてRealtimeへ渡します。
設定値をそのままsystem instructionへ連結しないため、設定欄を使ったprompt injectionは
受け付けません。設定の値や本文は一般ログへ出さず、成功・失敗理由と所要時間だけを記録します。

共有設定は通話開始時のsnapshotを通話後処理まで保持します。`ai_only` は対応するObservationと
call result本文へ含めず、`confirm_before_share` はその分類について本人の明示確認を示す信頼済み
signalがある場合だけ共有できます。現在はその明示確認signalを生成する通話フローがないため、
`confirm_before_share` は常に共有抑制になります。設定取得timeout・HTTP error・不正response時も
通話自体は既定の聞き手設定で継続しますが、6分類の共有はすべて抑制します。

発信頻度、時間帯、不応答時の設定も取得契約には含まれます。ただし、このrepositoryには
schedulerや自動再発信workerがないため、保存値を使って自動発信・再発信する機能はまだありません。
既存のallowlist限定・明示確認付き手動発信helperの境界は変更しません。

このPhaseではアウトバウンド発信を実装していません。Realtime会話UXの確認後、次Phaseで **Tsunagu → 高齢者へのOutbound Call** を実装予定です。実通話は費用・同意・Twilio/OpenAI設定を確認し、明示的な許可を得てから手動で行います。

## Renderへ常時稼働デプロイする

Voice GatewayはHTTPのTwilio Webhookと長時間の双方向WebSocketを同じNode.jsプロセスで受けるため、常時起動するRender Web Serviceとしてデプロイします。リポジトリ直下の[`render.yaml`](render.yaml)には次を定義しています。

- SingaporeリージョンのNode.js 22 Web Service（1インスタンス）
- `npm ci --include=dev && npm run build`による再現可能なビルド
- `npm start`によるコンパイル済みJavaScriptの起動
- Renderから注入される`PORT`と、外部通信を受ける`HOST=0.0.0.0`
- `GET /health`を使うデプロイ・稼働ヘルスチェック
- SQLiteを保持する1 GB Persistent Disk
- `SIGTERM`後、最大300秒待つGraceful Shutdown

### 1. Blueprintを作る

Render Dashboardで **New → Blueprint** を選び、このGitHubリポジトリを接続して`render.yaml`を適用します。Blueprintは有料の`0.5c-512mb` Web ServiceとPersistent Diskを作成する設定です。適用画面の料金を確認してから作成してください。

初回のBlueprint作成画面で、`sync: false`になっている次の値を入力します。値をGitHub、README、チャット、ログへ貼らないでください。

| 設定 | 必須 | 内容 |
| --- | --- | --- |
| `PUBLIC_BASE_URL` | 必須 | 実際に割り当てられたHTTPS origin。例: `https://mimoria-voice-gateway.onrender.com`。末尾slash・pathなし |
| `TWILIO_AUTH_TOKEN` | 必須・Secret | Twilio WebhookとWebSocketの署名検証に使うAuth Token |
| `TWILIO_ALLOWED_PHONE_NUMBERS` | 必須・機微情報 | 着信を許可するE.164番号。複数はcomma区切り |
| `OPENAI_API_KEY` | 必須・Secret | Realtime会話と通話後分析に使うサーバー専用key |
| `DATA_ENCRYPTION_KEY` | 必須・Secret | SQLiteの会話本文・解析内容・配信payloadを暗号化するbase64 32-byte key |
| `TSUNAGU_OBSERVATION_INGEST_KEY` | 必須・Secret | MIMORIA側に設定した内部API keyと完全に同じ32文字以上の値 |
| `TSUNAGU_PARTICIPANT_MAP_JSON` | 必須・機微情報 | allowlist内の全電話番号を`family_id`と`person_id`へ対応させるJSON |

`TSUNAGU_PARTICIPANT_MAP_JSON`の形式は次の通りです。例の番号とUUIDを実際の値へ置き換えます。

```json
{"+815000000001":{"family_id":"00000000-0000-4000-8000-000000000010","person_id":"00000000-0000-4000-8000-000000000011"}}
```

## Googleユーザーと家族・見守り対象の解決

`GOOGLE_CLIENT_IDS`を設定すると、`GET /v1/google/me/families`がGoogle ID tokenを検証し、
変更されうるemailではなく検証済みのGoogle `sub`から、閲覧者が所属する全familyと各見守り対象を返します。
クライアントが送った`family_id`やGoogle user IDだけを信用しません。電話番号は
`phone_subject_identities`へ登録済みならTwilio webhook時にDBから自動解決され、従来の
`TSUNAGU_PARTICIPANT_MAP_JSON`は移行用fallbackとして利用できます。

```http
GET /v1/google/me/families
Authorization: Bearer <Google ID token>
```

電話番号の所有確認とGoogle membershipの初回登録は信頼済みの家族アプリ/backendが行う境界です。
Voice Agentの公開APIから未検証の電話番号をGoogle userへ直接紐付けることはできません。
家族backendは確認完了後、専用`TSUNAGU_IDENTITY_SYNC_TOKEN`を使って
`POST /v1/internal/identity-bindings`へGoogle `sub`、family/viewer/subject ID、確認済みE.164番号を
同期します。このAPIは同じbindingの再送を安全に更新できます。

## テスト用familyと仮想日時

`NODE_ENV=development`または`test`で、`TSUNAGU_TEST_CONTROL_ENABLED=true`と専用tokenを
設定した場合だけ利用できます。productionでは設定検証に失敗して起動しません。

```http
POST /v1/test/fixtures/families
Authorization: Bearer <test control token>
Content-Type: application/json

{
  "google_subject": "synthetic-google-user-1",
  "count": 3,
  "base_date": "2026-10-15T03:00:00.000Z",
  "phone_numbers": ["+815000000001", "+815000000002"]
}
```

`PUT /v1/test/clock`へ`{"now":"2027-01-01T00:00:00.000Z"}`を送ると、fixture APIが使う
仮想日時を変更できます。OS時刻や本番時刻は変更しません。

`TSUNAGU_OBSERVATION_API_URL`、`TSUNAGU_POST_CALL_ANALYSIS_ENABLED`、`DATABASE_PATH`などのSecretではない本番値はBlueprintに定義済みです。CoreS3またはブラウザ端末も接続する場合だけ、Render Dashboardで32文字以上の`DEVICE_AUTH_TOKEN`を追加します。管理用Family APIを有効にする場合だけ、別の32文字以上の`FAMILY_API_TOKEN`を追加します。

#### MIMORIAへの配信保証

Observationとcall resultは、外部POSTを始める前に`DATABASE_PATH`と同じSQLiteの`delivery_outbox`へ保存されます。即時送信に成功すれば削除され、通信障害、429、5xxでは再起動時および5秒ごとのworkerが指数backoffとjitter付きで再送します。各POSTには安定した`Idempotency-Key`が付き、受信側の`event_id` / `conversation_id` upsertと合わせて重複反映を防ぎます。

再送回数、初回・最大delay、poll間隔、1回のbatch件数は`TSUNAGU_DELIVERY_OUTBOX_*`で調整できます。既定は最大10回、1秒〜5分のbackoff、5秒poll、25件です。認証失敗など再送不能な4xx、または最大試行へ達した行は`dead_letter`としてSQLiteに残し、自動再送しません。`TSUNAGU_DEAD_LETTER_RETENTION_DAYS`を過ぎると定期削除されますが、`pending`は期限を過ぎても保護します。payloadには家族共有用の要約が含まれるため、Persistent Diskとbackupのアクセス権・保持期間をRestricted dataとして管理してください。認証key、会話全文、上流response本文はOutboxや一般ログへ保存しません。

### 2. 起動と疎通を確認する

Deploy Logsでビルドと起動が成功したら、実際のRender URLで次を実行します。

```bash
curl --fail-with-body https://YOUR_RENDER_HOST/health
```

正常時は`{"status":"ok"}`が返ります。このエンドポイントはプロセスのLiveness確認用であり、Twilio・OpenAI・MIMORIAへの外部接続までは呼び出しません。

次にTwilio Consoleの着信Webhookを、実際のRender URLへ変更します。

```text
POST https://YOUR_RENDER_HOST/v1/twilio/voice
```

Gatewayが返すTwiMLは、同じoriginの`wss://YOUR_RENDER_HOST/v1/twilio/media-stream`へ接続します。`PUBLIC_BASE_URL`とTwilio Consoleのoriginが一文字でも異なると署名検証で拒否されるため、変更後は両方を確認して再デプロイします。

### 3. SQLiteの永続性

本番BlueprintはPersistent Diskを`/opt/render/project/src/data`へmountし、SQLiteを`/opt/render/project/src/data/tsunagu.db`へ保存します。通話後分析に加え、未配達・dead-letterのOutboxもこのDBへ保存されます。保持されるのはmount path配下だけです。評価artifactは同じdisk配下へ向けていますが、既定では保存を無効にしています。

> [!WARNING]
> Render Free Web ServiceではPersistent Diskを利用できず、SQLiteを含むローカルファイルは再デプロイ・再起動・spin downのたびに消えます。またidle時に停止するため、着信Webhookの常時受付にも適しません。無料検証用に`plan: free`へ変えて`disk`を外す場合、通話履歴とBaselineは保持されないものとして扱ってください。

Persistent Disk付きサービスは1インスタンスに限定され、デプロイ時に短い停止が発生します。複数インスタンス化や停止なしの本番運用へ進む段階では、SQLiteのデータをSupabase/Postgresなどの管理DBへ移行します。

### 4. SQLiteの暗号化と保存期限

分析後の短い会話要約、解析JSON、状態・Baseline・Memory、家族通知、配信Outboxのpayloadは、保存前にAES-256-GCMでapplication-level暗号化します。会話全文は分析中だけ扱い、新規にDBへ保存しません。暗号文にはversionとkey識別子を持たせ、nonceを毎回生成し、保存位置をAADへ結び付けるため、改ざん・別行への入れ替え・誤ったkeyは読取時に拒否されます。鍵は`DATA_ENCRYPTION_KEY`からだけ読み、ログやDBには保存しません。本番では鍵や保存日数がない状態、またはplaintext許可を指定した状態で起動できません。

起動時と設定した間隔ごとに保存期限を確認し、期限を過ぎた会話はTranscriptと全派生データをcascade削除します。未配信の家族通知がある会話と、`pending`の配信Outboxは削除しません。期限を過ぎた`dead_letter`だけを削除し、一般ログへは削除件数と保護件数だけを出します。既存plaintext DBの停止・backup・移行、key生成、障害復旧は[暗号化・保存期限Runbook](docs/data-protection-runbook.md)に従ってください。

## A/B/C Realtime実電話比較

Preset比較の前に、[Realtime lifecycle debugging](docs/realtime-lifecycle-debugging.md)の短いPrompt・no-barge構成で5ターン連続会話を3回通し、`semantic_vad`と`server_vad`を切り分けます。

### 1. 比較用設定

`.env`でPresetを1つ選びます。

```env
TSUNAGU_CONVERSATION_PRESET=A_STANDARD
TSUNAGU_MOCK_MEMORY_JSON={"display_name":"みつこさん","recent_topics":["庭でトマトを育てている"],"hobbies":["家庭菜園"],"routine":["午前中に買い物へ行くことが多い"]}
TSUNAGU_WRITE_EVALUATION_ARTIFACTS=true
TSUNAGU_EVALUATION_ARTIFACT_DIR=artifacts/realtime-evaluations
DEBUG_SIMPLE_PROMPT=false
```

`DEBUG_SIMPLE_PROMPT=false`で通常のTsunagu PromptとMock Memoryを有効にします。`true`はtransport/lifecycle切り分け専用で、Conversation UX評価には使いません。

2回目は`B_SLOW_PATIENT`、3回目は`C_EMPATHETIC`へ変更します。MemoryとScenarioの文言は変えません。

同意済み通話の終了後、Restricted directoryへ次の2 artifactを保存します。

- `conversation.transcript.ready.v1`: Transcriptと既存通話metrics
- `conversation.ux.metrics.v1`: Transcript本文を含まない、発話長・質問数・Goal coverage・自然終了metrics

自然終了metricsは、closing発話文字数、明示的goodbye、soft closing後の会話継続、abrupt ending、closing retry回数を記録します。

### 2. GatewayとTunnelを起動

Terminal 1:

```bash
cd /Users/kodairashun/tsunagu-ai-tech/tsunagu-voice-agent
npm run dev
```

Terminal 2:

```bash
cloudflared tunnel --url http://127.0.0.1:5050 --no-autoupdate
```

Quick Tunnel URLが変わった場合は、`.env`の`PUBLIC_BASE_URL`とTwilio Voice Webhookの両方を同じoriginへ更新します。

### 3. 通話を開始

現在の管理されたPoC環境では、直前に承認済みのallowlist限定・1回実行型の発信helperを使用できます。録音は無効で、実行ごとに明示的な確認値が必要です。

```bash
TSUNAGU_CONFIRM_OUTBOUND_TEST_CALL=YES npm run test-call:outbound
```

新しい発信先、スケジュール発信、再試行はこの比較では実装・使用しません。

### 4. Preset反映を確認

OpenAIが最初の`session.update`を受理して`session.updated`を返した後、Gatewayへ次の安全なログが出ます。

```json
{"event":"realtime_session_configured","preset":"A_STANDARD"}
```

API Key、電話番号、Twilio SID、Stream SID、Prompt本文はログへ出ません。`.env`変更後はGatewayを必ず再起動します。

### 5. 評価artifactを確認

通話終了後、一般Loggerには集計値だけが出て、Restricted本文は次へ保存されます。

```text
artifacts/realtime-evaluations/*.json
```

最新artifactを確認します。

```bash
evaluation_file=$(ls -t artifacts/realtime-evaluations/*.json | head -n 1)
jq '{preset: .data.preset, duration_ms: .data.duration_ms, completion_reason: .data.completion_reason, metrics: .data.metrics, transcript: .data.transcript}' "$evaluation_file"
```

artifactにはUser / Assistant Transcript、Preset、duration、turn数、平均AI返答長、平均応答開始Latency、割り込み回数、終了理由が含まれます。電話番号、Twilio SID、Stream SID、API Keyは含みません。評価終了後の保持・削除は同意したPoC運用内で行います。

### 6. 同じ手順を3回実施

1. `A_STANDARD`へ設定、Gateway再起動、通話、artifact確認
2. `B_SLOW_PATIENT`へ設定、Gateway再起動、通話、artifact確認
3. `C_EMPATHETIC`へ設定、Gateway再起動、通話、artifact確認

各通話では[Realtime Conversation Evaluation v1](docs/evaluation/realtime-conversation-evaluation-v1.md)の5 Scenarioを同じ順序・同じ文言・同じ沈黙時間で実施します。

### 5. 安全なログ

一般Loggerが記録するのはopaqueな内部session ID、Preset、状態、所要時間、turn数、平均AI返答長、応答開始Latency、割り込み回数、終了理由です。電話番号、Twilio/OpenAI資格情報、生音声、会話全文、ProviderのCall/Stream SIDは記録しません。

ユーザー側・AI側のTranscriptは `call.completed.v1` へ追加せず、`conversation.transcript.ready.v1` として分離したRestricted callbackへ渡します。PoCでは永続化せず、岡野さん側の解析consumerを接続できるin-process contractまでです。

## Phase 1の構成

```text
Twilio Voice webhook
  -> signature verification
  -> inbound caller allowlist
  -> fixed AI disclosure
  -> <Connect><Stream>
  -> Twilio/OpenAI Media Bridge
       -> RealtimeProvider interface
       -> OpenAI Realtime WebSocket adapter
  -> call.completed.v1 (in-process callback only)
  -> conversation.transcript.ready.v1 (restricted in-process callback only)
```

TwilioのPCMU 8kHz Base64 payloadをOpenAIの`audio/pcmu`へそのまま渡します。AI音声も同形式でTwilioへ返し、発話割り込み時はOpenAIの生成をcancelしてTwilio bufferへ`clear`を送ります。音声payload自体は保存・ログ出力しません。

## Product Principle

目指す体験は「AIの問診」ではなく、親しみやすい話し相手との自然な雑談です。

1. AIであることと通話目的を最初に伝える
2. 質問攻めにせず、本人のペースと聞き取りやすさを優先する
3. 会話から食事、睡眠、外出、気分、転倒などの近況を候補として抽出する
4. 声や話し方は病気の推定に使わず、本人の過去の傾向との差だけを見る
5. 家族には結論ではなく、期間・変化・根拠・推奨アクションを伝える
6. 本人の同意、共有範囲、保存期間をAIの外側のルールで守る

## Repository Boundary

| 領域 | `tsunagu-voice-agent`（このリポジトリ） | `tsunagu-mimamori`（家族側） |
| --- | --- | --- |
| 固定電話 | 発着信、通話状態、音声ストリーム | 通話予定・結果の表示 |
| AI会話 | Realtime session、人格、割り込み、終了 | 家族が話題や話し方を設定 |
| 会話解析 | 構造化Observationの候補生成 | 家族に見せる文章・画面 |
| 音声特徴 | 発話時間、間、速度などの計測 | 変化の要点を表示 |
| Baseline | 本人内比較、Change Signal生成 | 期間別の推移を表示 |
| Privacy | 同意スナップショットの強制、データ最小化 | 同意・共有設定の編集UI |
| Safety | ルール評価、通知候補と根拠の生成 | 通知配信、家族の確認・対応・完了管理 |
| Family Memory | 承認済み情報の参照のみ | 候補の承認、編集、ON/OFF、削除 |

境界をまたぐデータは、バージョン付きの契約で受け渡します。このリポジトリが家族画面へ直接書き込んだり、通知UIを持ったりはしません。

## Target Architecture

```text
高齢者の固定電話
        │ PSTN
        ▼
  Twilio Voice
        │ bidirectional Media Stream
        ▼
┌──────────────────────────────┐
│ Tsunagu Voice Agent           │
│  Webhook / Media Bridge       │◀──── OpenAI Realtime
│  Conversation Orchestrator    │
│  Post-call Analysis           │
│  Baseline & Safety Rules      │
│  Privacy / Audit / Outbox     │
└──────────────┬───────────────┘
               │ versioned events
               ▼
       tsunagu-mimamori
       家族の確認・通知・表示
```

PoCでは [Twilio Bidirectional Media Streams](https://www.twilio.com/docs/voice/media-streams) と [OpenAI Realtime API](https://platform.openai.com/docs/api-reference/realtime) をサーバー側WebSocketで橋渡しします。モデル名、音声、保存方針は設定値とし、コードへ固定しません。

## Planned Data Flow

```text
Call Session
  → consent確認
  → realtime conversation
  → transcript segment（通話中の一時データ）
  → structured observations
  → voice feature set
  → personal baseline comparison
  → change signals
  → safety rule evaluation
  → notification candidate
  → family app outbox
```

生の通話音声はPoCの既定では永続保存しません。Baselineには必要最小限の集計値を使い、全文・病名推定・単一通話だけの断定を避けます。

## Planned Structure

```text
tsunagu-voice-agent/
├── apps/
│   └── voice-gateway/        # Twilio webhook / WebSocket / session lifecycle
├── packages/
│   ├── contracts/            # family appとのversioned schemas
│   ├── conversation/         # prompt、人格、turn-taking
│   ├── observations/         # 会話内容の構造化抽出
│   ├── voice-features/       # 非診断的な音声特徴
│   ├── baseline/             # 本人内比較
│   ├── safety/               # 決定論的ルールと通知候補
│   └── privacy/              # consent、retention、redaction、audit
├── docs/
├── devlog/
└── tests/
```

ディレクトリは実装Phaseで必要になった時点で追加します。空の構造だけを先に作りません。

## Safety Boundary

AIが行ってよいこと:

- 雑談、相づち、聞き返し
- 近況や会話特徴の候補抽出
- 本人の過去データとの比較
- 家族へ確認するための通知文の下書き

AIだけでは行わないこと:

- 医療診断、認知症や疾患の推定表示
- 救急・警察・医療機関への自動連絡
- 家族への無断共有
- 録音・全文・センシティブ情報の無期限保存
- 本人になりすます声、医療従事者を装う人格

急な息苦しさ、胸の痛み、呂律や会話成立の大きな変化など、安全に関わる表現があった場合も「病名」ではなく、確認を促す定型メッセージと根拠を生成します。実際の配信・対応フローは家族側と人の運用が担います。

## Development Rules

- 1 Phaseにつき1つの検証可能な成果を作る
- AIの出力は候補、権限・同意・通知判定は決定論的ルールで制御する
- 外部送信はallowlistと明示的なテストモードから始める
- API key、電話番号、通話本文をログやGitへ入れない
- 変更時は `docs/architecture.md`、`docs/roadmap.md`、`devlog/` を更新する
- 安全・Privacyの失敗ケースを正常系より先にテストへ追加する

## Next Step

RoadmapのPhase 1として、次の最小PoCを作ります。

管理された許可済み番号で、3つのPresetと[5つの会話Scenario](docs/evaluation/realtime-conversation-evaluation-v1.md)を実通話確認します。自動発信やPhase 2の解析へ進む前に、自然さ、質問攻め感、沈黙、遅延、費用、未再生音声のclear結果を記録します。会話UX確認後の次Phaseで、Tsunaguから高齢者へのOutbound Callを実装します。
